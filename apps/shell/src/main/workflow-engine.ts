import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import type { DesktopArrangeMode } from '@genoffice/cli/control-protocol'
import {
  BUILTIN_WORKFLOW_RECIPES,
  getBuiltinWorkflowRecipe,
  getWindowLayoutPreset,
  parseWorkflowRecipeJson,
  validateSafeWorkflowPath,
  validateWorkflowRecipe,
  WINDOW_LAYOUT_PRESETS,
  WORKFLOW_DEFAULT_STEP_TIMEOUT_MS,
  type WindowLayoutPreset,
  type WorkflowRecipe,
  type WorkflowStep,
  type WorkflowValidationIssue,
} from '@genoffice/cli/workflow-schema'
import { redactAuditValue } from './mcp/mcp-audit-log'

/**
 * Declarative multi-step workflow execution engine for the GenOffice shell.
 * Guarantees:
 * - Strict schema/DAG/path-traversal validation before any side effect.
 * - Dry-run mode emits the exact execution plan without touching disk or UI.
 * - Per-target single-flight locking released on success, error, timeout, or cancel.
 * - All file outputs write to `.part` temp files and clean up on AbortSignal/error.
 * - Deterministic sorting and content-hash manifests ensure idempotent re-runs.
 */

export interface OpenDocSummaryInput {
  readonly id?: string
  readonly kind: string
  readonly title: string
  readonly filePath?: string
  readonly dirty?: boolean
  readonly active?: boolean
  readonly detached?: boolean
}

export interface WorkflowEngineDeps {
  readonly rootDir: string
  readonly listOpenDocuments?: () => Promise<readonly OpenDocSummaryInput[]> | readonly OpenDocSummaryInput[]
  readonly applyDesktopArrange?: (mode: DesktopArrangeMode) => Promise<void> | void
  readonly applyWindowPreset?: (preset: WindowLayoutPreset) => Promise<void> | void
}

export interface WorkflowStepResult {
  readonly stepId: string
  readonly action: WorkflowStep['action']
  readonly status: 'ok' | 'skipped' | 'cancelled' | 'error' | 'timeout'
  readonly durationMs: number
  readonly output?: Record<string, unknown>
  readonly error?: string
}

export interface WorkflowRunOptions {
  readonly recipe: WorkflowRecipe | string
  readonly dryRun?: boolean
  readonly signal?: AbortSignal
  readonly rootDir?: string
  readonly overrides?: {
    readonly inputDir?: string
    readonly outDir?: string
    readonly outFile?: string
    readonly preset?: string
    readonly docs?: readonly OpenDocSummaryInput[]
  }
  readonly seedStepOutputs?: ReadonlyMap<string, Record<string, unknown>>
  readonly onStepStart?: (stepId: string, action: WorkflowStep['action']) => void
  readonly onStepFinish?: (result: WorkflowStepResult) => void
}

export interface WorkflowRunResult {
  readonly status: 'ok' | 'dry_run' | 'cancelled' | 'error'
  readonly recipeId: string
  readonly recipeName: string
  readonly order: readonly string[]
  readonly steps: readonly WorkflowStepResult[]
  readonly outputs: readonly string[]
  readonly cleanedTempFiles: readonly string[]
  readonly lockReleased: boolean
  readonly durationMs: number
  readonly issues?: readonly WorkflowValidationIssue[]
  readonly error?: string
}

const activeLocks = new Set<string>()
const SANITIZABLE_EXTS = new Set(['.csv', '.md', '.txt', '.json'])
const FORMULA_PREFIX_RE = /^\s*[=+\-@\t\r]/

export function listBuiltinRecipes(): readonly WorkflowRecipe[] {
  return BUILTIN_WORKFLOW_RECIPES
}

export function listLayoutPresets(): readonly WindowLayoutPreset[] {
  return WINDOW_LAYOUT_PRESETS
}

export async function runWorkflow(
  deps: WorkflowEngineDeps,
  options: WorkflowRunOptions,
): Promise<WorkflowRunResult> {
  const startedAt = Date.now()
  const rootDir = resolve(options.rootDir ?? deps.rootDir)
  const initialValidation = resolveRecipe(options.recipe, rootDir)

  if (!initialValidation.ok || !initialValidation.recipe || !initialValidation.order) {
    return {
      status: 'error',
      recipeId:
        typeof options.recipe === 'string' ? options.recipe : (options.recipe?.id ?? 'invalid'),
      recipeName:
        typeof options.recipe === 'string' ? options.recipe : (options.recipe?.name ?? 'Invalid'),
      order: [],
      steps: [],
      outputs: [],
      cleanedTempFiles: [],
      lockReleased: true,
      durationMs: Math.max(0, Date.now() - startedAt),
      issues: initialValidation.issues,
      error:
        initialValidation.issues.map((i) => `${i.path}: ${i.message}`).join('; ') ||
        'Invalid recipe',
    }
  }

  // Apply runtime overrides and re-validate BEFORE dry-run or execution so
  // invalid overrides (--out-dir ../escape, --preset bogus) always fail closed.
  const mergedRecipe: WorkflowRecipe = {
    ...initialValidation.recipe,
    steps: initialValidation.recipe.steps.map((step) => ({
      ...step,
      params: applyOverrides(step, options.overrides),
    })),
  }
  const validation = validateWorkflowRecipe(mergedRecipe, { rootDir })
  if (!validation.ok || !validation.recipe || !validation.order) {
    return {
      status: 'error',
      recipeId: initialValidation.recipe.id,
      recipeName: initialValidation.recipe.name,
      order: [],
      steps: [],
      outputs: [],
      cleanedTempFiles: [],
      lockReleased: true,
      durationMs: Math.max(0, Date.now() - startedAt),
      issues: validation.issues,
      error: validation.issues.map((i) => `${i.path}: ${i.message}`).join('; ') || 'Invalid recipe',
    }
  }

  const recipe = validation.recipe
  const order = validation.order
  const stepsById = new Map(recipe.steps.map((s) => [s.id, s]))

  if (options.dryRun) {
    const planSteps: WorkflowStepResult[] = order.map((stepId) => {
      const step = stepsById.get(stepId)!
      return {
        stepId: step.id,
        action: step.action,
        status: 'skipped',
        durationMs: 0,
        output: {
          dryRun: true,
          params: redactAuditValue(step.params),
        },
      }
    })
    return {
      status: 'dry_run',
      recipeId: recipe.id,
      recipeName: recipe.name,
      order,
      steps: planSteps,
      outputs: [],
      cleanedTempFiles: [],
      lockReleased: true,
      durationMs: Math.max(0, Date.now() - startedAt),
    }
  }

  if (options.signal?.aborted) {
    return {
      status: 'cancelled',
      recipeId: recipe.id,
      recipeName: recipe.name,
      order,
      steps: [],
      outputs: [],
      cleanedTempFiles: [],
      lockReleased: true,
      durationMs: Math.max(0, Date.now() - startedAt),
      error: 'Workflow cancelled before start.',
    }
  }

  const lockKey = `${rootDir}::${recipe.id}`
  const lockFile = join(rootDir, `.genoffice-workflow-${sanitizeSlug(recipe.id)}.lock`)
  let lockAcquired = false
  let diskLockAcquired = false
  const activeParts = new Set<string>()
  const outputs: string[] = []
  const cleanedTempFiles: string[] = []
  const stepResults: WorkflowStepResult[] = []
  const stepOutputs = new Map<string, Record<string, unknown>>()

  const cleanupParts = (): void => {
    for (const part of [...activeParts]) {
      activeParts.delete(part)
      try {
        if (existsSync(part)) {
          unlinkSync(part)
          cleanedTempFiles.push(part)
        }
      } catch {
        // best-effort temp cleanup
      }
    }
  }

  try {
    if (activeLocks.has(lockKey)) {
      return {
        status: 'error',
        recipeId: recipe.id,
        recipeName: recipe.name,
        order,
        steps: [],
        outputs: [],
        cleanedTempFiles: [],
        lockReleased: true,
        durationMs: Math.max(0, Date.now() - startedAt),
        error: `Workflow "${recipe.id}" is already running in this workspace.`,
      }
    }
    activeLocks.add(lockKey)
    lockAcquired = true

    mkdirSync(rootDir, { recursive: true, mode: 0o700 })
    try {
      const fd = openSync(lockFile, 'wx', 0o600)
      try {
        writeFileSync(
          fd,
          JSON.stringify({ pid: process.pid, recipeId: recipe.id, startedAt }),
          'utf8',
        )
      } finally {
        closeSync(fd)
      }
      diskLockAcquired = true
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
        return {
          status: 'error',
          recipeId: recipe.id,
          recipeName: recipe.name,
          order,
          steps: [],
          outputs: [],
          cleanedTempFiles: [],
          lockReleased: true,
          durationMs: Math.max(0, Date.now() - startedAt),
          error: `Workflow lock file already exists: ${lockFile}`,
        }
      }
      throw err
    }

    for (const stepId of order) {
      if (options.signal?.aborted) {
        cleanupParts()
        return {
          status: 'cancelled',
          recipeId: recipe.id,
          recipeName: recipe.name,
          order,
          steps: stepResults,
          outputs,
          cleanedTempFiles,
          lockReleased: true,
          durationMs: Math.max(0, Date.now() - startedAt),
          error: 'Workflow cancelled by AbortSignal.',
        }
      }

      if (options.seedStepOutputs?.has(stepId)) {
        const cached = options.seedStepOutputs.get(stepId)!
        stepOutputs.set(stepId, cached)
        stepResults.push({ stepId, action: stepsById.get(stepId)!.action, status: 'skipped', durationMs: 0, output: cached })
        continue
      }
      const step = stepsById.get(stepId)!
      const params = applyOverrides(step, options.overrides)
      const timeoutMs = step.timeoutMs ?? WORKFLOW_DEFAULT_STEP_TIMEOUT_MS
      const stepStarted = Date.now()
      options.onStepStart?.(step.id, step.action)
      const stepController = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        stepController.abort(new Error(`Step "${step.id}" timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()

      const onCallerAbort = () => {
        stepController.abort(options.signal?.reason ?? new Error('Workflow cancelled'))
      }
      options.signal?.addEventListener('abort', onCallerAbort, { once: true })

      try {
        const output = await executeStep({
          step,
          params,
          rootDir,
          deps,
          signal: stepController.signal,
          stepOutputs,
          overrides: options.overrides,
          trackPart: (partPath) => activeParts.add(partPath),
          commitPart: (partPath, destPath) => {
            renameSync(partPath, destPath)
            try {
              chmodSync(destPath, 0o600)
            } catch {
              // ignore on NTFS
            }
            activeParts.delete(partPath)
            if (!outputs.includes(destPath)) outputs.push(destPath)
          },
        })
        stepOutputs.set(step.id, output)
        const res: WorkflowStepResult = {
          stepId: step.id, action: step.action, status: 'ok',
          durationMs: Math.max(0, Date.now() - stepStarted), output,
        }
        stepResults.push(res)
        options.onStepFinish?.(res)
      } catch (err) {
        cleanupParts()
        const isCancelled = options.signal?.aborted === true
        const status = timedOut ? 'timeout' : isCancelled ? 'cancelled' : 'error'
        const message = err instanceof Error ? err.message : String(err)
        const failRes: WorkflowStepResult = {
          stepId: step.id, action: step.action, status,
          durationMs: Math.max(0, Date.now() - stepStarted), error: message,
        }
        stepResults.push(failRes)
        options.onStepFinish?.(failRes)
        return {
          status: isCancelled ? 'cancelled' : 'error',
          recipeId: recipe.id,
          recipeName: recipe.name,
          order,
          steps: stepResults,
          outputs,
          cleanedTempFiles,
          lockReleased: true,
          durationMs: Math.max(0, Date.now() - startedAt),
          error: message,
        }
      } finally {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onCallerAbort)
      }
    }

    return {
      status: 'ok',
      recipeId: recipe.id,
      recipeName: recipe.name,
      order,
      steps: stepResults,
      outputs,
      cleanedTempFiles,
      lockReleased: true,
      durationMs: Math.max(0, Date.now() - startedAt),
    }
  } finally {
    cleanupParts()
    if (diskLockAcquired) {
      try {
        if (existsSync(lockFile)) unlinkSync(lockFile)
      } catch {
        // best-effort lock cleanup
      }
    }
    if (lockAcquired) activeLocks.delete(lockKey)
  }
}

function resolveRecipe(recipe: WorkflowRecipe | string, rootDir: string) {
  if (typeof recipe === 'string') {
    const builtin = getBuiltinWorkflowRecipe(recipe.trim())
    if (builtin) return validateWorkflowRecipe(builtin, { rootDir })
    return parseWorkflowRecipeJson(recipe, { rootDir })
  }
  return validateWorkflowRecipe(recipe, { rootDir })
}

function applyOverrides(
  step: WorkflowStep,
  overrides: WorkflowRunOptions['overrides'],
): Record<string, unknown> {
  const params: Record<string, unknown> = { ...step.params }
  if (!overrides) return params
  if (step.action === 'batch_sanitize' || step.action === 'batch_convert') {
    if (overrides.inputDir) params.inputDir = overrides.inputDir
    if (overrides.outDir) params.outDir = overrides.outDir
  } else if (step.action === 'window_layout' && overrides.preset) {
    params.preset = overrides.preset
  } else if (step.action === 'export_summary_report' && overrides.outFile) {
    params.outFile = overrides.outFile
  }
  return params
}

async function executeStep(ctx: {
  readonly step: WorkflowStep
  readonly params: Record<string, unknown>
  readonly rootDir: string
  readonly deps: WorkflowEngineDeps
  readonly signal: AbortSignal
  readonly stepOutputs: ReadonlyMap<string, Record<string, unknown>>
  readonly overrides: WorkflowRunOptions['overrides']
  readonly trackPart: (partPath: string) => void
  readonly commitPart: (partPath: string, destPath: string) => void
}): Promise<Record<string, unknown>> {
  throwIfAborted(ctx.signal)

  switch (ctx.step.action) {
    case 'noop': {
      const delayMs =
        typeof ctx.params.delayMs === 'number' && Number.isFinite(ctx.params.delayMs)
          ? Math.min(30_000, Math.max(0, ctx.params.delayMs))
          : 0
      if (delayMs > 0) await abortableSleep(delayMs, ctx.signal)
      return { ok: true, stepId: ctx.step.id, message: String(ctx.params.message ?? 'noop') }
    }

    case 'batch_sanitize': {
      const inputDirRaw = String(ctx.params.inputDir ?? 'inputs')
      const outDirRaw = String(ctx.params.outDir ?? 'sanitized')
      const inputCheck = validateSafeWorkflowPath(inputDirRaw, ctx.rootDir)
      const outCheck = validateSafeWorkflowPath(outDirRaw, ctx.rootDir)
      if (!inputCheck.ok) throw new Error(inputCheck.reason)
      if (!outCheck.ok) throw new Error(outCheck.reason)
      const inputDir = inputCheck.resolved
      const outDir = outCheck.resolved
      mkdirSync(outDir, { recursive: true, mode: 0o700 })

      const stripBom = ctx.params.stripBom !== false
      const normalizeEol = ctx.params.normalizeLineEndings !== false
      const neutralizeFormulas = ctx.params.neutralizeFormulas !== false

      const files = existsSync(inputDir)
        ? readdirSync(inputDir)
            .filter((name) => SANITIZABLE_EXTS.has(extname(name).toLowerCase()))
            .sort((a, b) => a.localeCompare(b))
        : []

      const processed: { file: string; sha256: string; bytes: number; neutralizedCells: number }[] =
        []
      for (const name of files) {
        throwIfAborted(ctx.signal)
        const src = join(inputDir, name)
        const st = lstatSync(src)
        if (st.isSymbolicLink()) {
          throw new Error(`Refusing to follow symlink input "${name}" in batch_sanitize.`)
        }
        if (!st.isFile()) continue
        const srcCheck = validateSafeWorkflowPath(src, ctx.rootDir)
        if (!srcCheck.ok) throw new Error(srcCheck.reason)
        let content = readFileSync(srcCheck.resolved, 'utf8')
        if (stripBom && content.charCodeAt(0) === 0xfeff) content = content.slice(1)
        if (normalizeEol) content = content.replace(/\r\n?/g, '\n')
        let neutralizedCells = 0
        if (neutralizeFormulas && extname(name).toLowerCase() === '.csv') {
          const res = neutralizeCsvText(content)
          content = res.text
          neutralizedCells = res.count
        }
        const dest = join(outDir, name)
        const destCheck = validateSafeWorkflowPath(dest, ctx.rootDir)
        if (!destCheck.ok) throw new Error(destCheck.reason)
        if (existsSync(dest) && lstatSync(dest).isSymbolicLink()) {
          throw new Error(`Refusing to overwrite symlink destination "${name}".`)
        }
        const part = `${dest}.${randomBytes(4).toString('hex')}.part`
        ctx.trackPart(part)
        writeFileSync(part, content, { encoding: 'utf8', mode: 0o600 })
        throwIfAborted(ctx.signal)
        ctx.commitPart(part, dest)
        processed.push({
          file: name,
          sha256: sha256Hex(content),
          bytes: Buffer.byteLength(content, 'utf8'),
          neutralizedCells,
        })
      }
      return {
        inputDir: inputDirRaw,
        outDir: outDirRaw,
        fileCount: processed.length,
        files: processed,
      }
    }

    case 'batch_convert': {
      const inputDirRaw = String(ctx.params.inputDir ?? 'inputs')
      const outDirRaw = String(ctx.params.outDir ?? 'converted')
      const to = String(ctx.params.to ?? 'md').toLowerCase()
      const inputCheck = validateSafeWorkflowPath(inputDirRaw, ctx.rootDir)
      const outCheck = validateSafeWorkflowPath(outDirRaw, ctx.rootDir)
      if (!inputCheck.ok) throw new Error(inputCheck.reason)
      if (!outCheck.ok) throw new Error(outCheck.reason)
      mkdirSync(outCheck.resolved, { recursive: true, mode: 0o700 })

      const explicitInputs = Array.isArray(ctx.params.inputs)
        ? ctx.params.inputs.filter((p): p is string => typeof p === 'string')
        : null
      const sourcePaths: string[] = []
      if (explicitInputs) {
        for (const item of explicitInputs) {
          const check = validateSafeWorkflowPath(item, ctx.rootDir)
          if (!check.ok) throw new Error(check.reason)
          sourcePaths.push(check.resolved)
        }
      } else if (existsSync(inputCheck.resolved)) {
        for (const name of readdirSync(inputCheck.resolved).sort((a, b) => a.localeCompare(b))) {
          const full = join(inputCheck.resolved, name)
          const st = lstatSync(full)
          if (st.isSymbolicLink()) {
            throw new Error(`Refusing to follow symlink input "${name}" in batch_convert.`)
          }
          if (st.isFile()) sourcePaths.push(full)
        }
      }

      const converted: { source: string; output: string; sha256: string }[] = []
      for (const src of sourcePaths.sort((a, b) => a.localeCompare(b))) {
        throwIfAborted(ctx.signal)
        if (!existsSync(src)) continue
        const st = lstatSync(src)
        if (st.isSymbolicLink()) {
          throw new Error(`Refusing to follow symlink input "${basename(src)}" in batch_convert.`)
        }
        if (!st.isFile()) continue
        const srcCheck = validateSafeWorkflowPath(src, ctx.rootDir)
        if (!srcCheck.ok) throw new Error(srcCheck.reason)
        const raw = readFileSync(srcCheck.resolved, 'utf8').replace(/\r\n?/g, '\n')
        const stem = basename(src, extname(src))
        const destName = `${stem}.${to}`
        const dest = join(outCheck.resolved, destName)
        const destCheck = validateSafeWorkflowPath(dest, ctx.rootDir)
        if (!destCheck.ok) throw new Error(destCheck.reason)
        if (existsSync(dest) && lstatSync(dest).isSymbolicLink()) {
          throw new Error(`Refusing to overwrite symlink destination "${destName}".`)
        }
        const content =
          to === 'json'
            ? JSON.stringify({ source: basename(src), lines: raw.split('\n') }, null, 2) + '\n'
            : raw
        const part = `${dest}.${randomBytes(4).toString('hex')}.part`
        ctx.trackPart(part)
        writeFileSync(part, content, { encoding: 'utf8', mode: 0o600 })
        throwIfAborted(ctx.signal)
        ctx.commitPart(part, dest)
        converted.push({ source: basename(src), output: destName, sha256: sha256Hex(content) })
      }
      return { to, fileCount: converted.length, files: converted }
    }

    case 'window_layout': {
      const presetId = typeof ctx.params.preset === 'string' ? ctx.params.preset : 'split-left-right'
      const preset = getWindowLayoutPreset(presetId)
      if (!preset) throw new Error(`Unknown window layout preset: ${presetId}`)
      const sortMode =
        typeof ctx.params.sortMode === 'string'
          ? (ctx.params.sortMode as DesktopArrangeMode)
          : preset.sortMode
      await ctx.deps.applyWindowPreset?.(preset)
      await ctx.deps.applyDesktopArrange?.(sortMode)
      return {
        presetId: preset.id,
        label: preset.label,
        sortMode,
        columns: preset.columns,
        splitRatios: [...preset.splitRatios],
      }
    }

    case 'gather_open_docs': {
      const rawDocs =
        ctx.overrides?.docs ?? (ctx.deps.listOpenDocuments ? await ctx.deps.listOpenDocuments() : [])
      throwIfAborted(ctx.signal)
      const includeUntitled = ctx.params.includeUntitled !== false
      const docs = rawDocs
        .filter((d) => includeUntitled || Boolean(d.filePath))
        .map((d) => ({
          kind: String(d.kind || 'unknown'),
          title: String(redactAuditValue(d.title || 'Untitled')),
          ...(d.filePath ? { filePath: String(redactAuditValue(d.filePath)) } : {}),
          dirty: d.dirty === true,
          active: d.active === true,
          detached: d.detached === true,
        }))
        .sort(
          (a, b) =>
            a.kind.localeCompare(b.kind) ||
            a.title.localeCompare(b.title) ||
            (a.filePath ?? '').localeCompare(b.filePath ?? ''),
        )
      return {
        documentCount: docs.length,
        dirtyCount: docs.filter((d) => d.dirty).length,
        documents: docs,
      }
    }

    case 'export_summary_report': {
      const outFileRaw = String(ctx.params.outFile ?? 'workflow-summary.json')
      const outCheck = validateSafeWorkflowPath(outFileRaw, ctx.rootDir)
      if (!outCheck.ok) throw new Error(outCheck.reason)
      const format = ctx.params.format === 'md' ? 'md' : 'json'
      const sourceStep = typeof ctx.params.sourceStep === 'string' ? ctx.params.sourceStep : undefined
      const sourceData = sourceStep
        ? (ctx.stepOutputs.get(sourceStep) ?? {})
        : Object.fromEntries(ctx.stepOutputs.entries())
      const dest = outCheck.resolved
      mkdirSync(resolve(dest, '..'), { recursive: true, mode: 0o700 })

      const content =
        format === 'md'
          ? renderMarkdownSummary(sourceData)
          : JSON.stringify({ schemaVersion: 1, data: redactAuditValue(sourceData) }, null, 2) + '\n'
      const part = `${dest}.${randomBytes(4).toString('hex')}.part`
      ctx.trackPart(part)
      writeFileSync(part, content, { encoding: 'utf8', mode: 0o600 })
      throwIfAborted(ctx.signal)
      ctx.commitPart(part, dest)
      return {
        outFile: outFileRaw,
        format,
        sha256: sha256Hex(content),
        bytes: Buffer.byteLength(content, 'utf8'),
      }
    }
  }
}

function renderMarkdownSummary(data: Record<string, unknown>): string {
  const lines: string[] = ['# Workflow Summary Report', '']
  const docs = Array.isArray(data.documents)
    ? (data.documents as Array<Record<string, unknown>>)
    : null
  if (docs) {
    const dirtyCount = docs.filter((d) => d.dirty === true).length
    lines.push(`- Open documents: ${docs.length}`)
    lines.push(`- Unsaved documents: ${dirtyCount}`)
    lines.push('')
    lines.push('| Kind | Title | Dirty | Path |')
    lines.push('| --- | --- | --- | --- |')
    for (const d of docs) {
      lines.push(
        `| ${String(d.kind ?? '')} | ${String(d.title ?? '')} | ${d.dirty === true ? 'yes' : 'no'} | ${String(d.filePath ?? '')} |`,
      )
    }
    if (docs.length === 0) {
      lines.push('| - | (no open documents) | - | - |')
    }
  } else {
    lines.push('```json')
    lines.push(JSON.stringify(redactAuditValue(data), null, 2))
    lines.push('```')
  }
  lines.push('')
  return lines.join('\n')
}

function neutralizeCsvText(csv: string): { readonly text: string; readonly count: number } {
  let count = 0
  const lines = csv.split('\n').map((line) => {
    const cells = splitCsvLine(line)
    return cells
      .map((cell) => {
        const trimmed = cell.replace(/^"/, '')
        if (FORMULA_PREFIX_RE.test(trimmed)) {
          count += 1
          return cell.startsWith('"') ? `"'${cell.slice(1)}` : `'${cell}`
        }
        return cell
      })
      .join(',')
  })
  return { text: lines.join('\n'), count }
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (ch === '"') {
      current += ch
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i += 1
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  cells.push(current)
  return cells
}

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function sanitizeSlug(value: string): string {
  return value.replace(/[^a-z0-9._-]/gi, '_').slice(0, 48) || 'workflow'
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    const reason = signal.reason
    throw reason instanceof Error ? reason : new Error(String(reason ?? 'Workflow cancelled'))
  }
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason ?? new Error('Workflow cancelled'))
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason instanceof Error ? signal.reason : new Error('Workflow cancelled'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
