import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { flagBool, flagString } from '../args'
import { controlEndpoint, controlRequest } from '../control'
import type { CommandDef } from '../registry'
import { CliError, EXIT } from '../result'
import {
  BUILTIN_WORKFLOW_RECIPES,
  getBuiltinWorkflowRecipe,
  getWindowLayoutPreset,
  parseWorkflowRecipeJson,
  validateSafeWorkflowPath,
  validateWorkflowRecipe,
  WINDOW_LAYOUT_PRESETS,
  WORKFLOW_DEFAULT_STEP_TIMEOUT_MS,
  type WorkflowRecipe,
} from '../workflow-schema'

/**
 * The `workflow` command: validate, inspect, dry-run and execute declarative
 * multi-step desktop workflow recipes with strict path confinement, lock
 * release, `.part` temp cleanup and deterministic idempotent outputs.
 */

const SANITIZABLE_EXTS = new Set(['.csv', '.md', '.txt', '.json'])
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/

export const workflowCommand: CommandDef = {
  name: 'workflow',
  summary:
    'Validate, inspect, dry-run, and execute declarative multi-step desktop workflow recipes (batch sanitize, window layout presets, open-docs summary export).',
  usage:
    'workflow <list | presets | validate --file <recipe.json> | run <recipe-id> [--file <recipe.json>] [--root <dir>] [--input-dir <dir>] [--out-dir <dir>] [--out-file <path>] [--preset <id>] [--dry-run]> [--json]',
  options: [
    { name: 'file', value: 'path', description: 'path to a workflow recipe JSON file' },
    { name: 'root', value: 'dir', description: 'workspace root directory for path confinement' },
    { name: 'input-dir', value: 'dir', description: 'override input directory for batch steps' },
    { name: 'out-dir', value: 'dir', description: 'override output directory for batch steps' },
    { name: 'out-file', value: 'path', description: 'override output report file path' },
    { name: 'preset', value: 'id', description: 'override desktop window layout preset id' },
    { name: 'dry-run', description: 'validate and print execution plan without side effects' },
  ],
  async run(args, ctx) {
    const verb = (args.positionals[0] ?? '').toLowerCase()
    const rootDir = resolve(flagString(args, 'root') ?? ctx.cwd)
    const fileFlag = flagString(args, 'file')
    const dryRun = flagBool(args, 'dry-run')

    switch (verb) {
      case 'list':
        return {
          summary: BUILTIN_WORKFLOW_RECIPES.map((r) => `${r.id}\t${r.name}`).join('\n'),
          detail: {
            recipes: BUILTIN_WORKFLOW_RECIPES.map((r) => ({
              id: r.id,
              name: r.name,
              description: r.description,
              steps: r.steps.map((s) => ({ id: s.id, action: s.action, dependsOn: s.dependsOn })),
            })),
          },
        }

      case 'presets':
        return {
          summary: WINDOW_LAYOUT_PRESETS.map((p) => `${p.id}\t${p.sortMode}\t${p.label}`).join('\n'),
          detail: { presets: [...WINDOW_LAYOUT_PRESETS] },
        }

      case 'validate': {
        if (!fileFlag) {
          throw new CliError(EXIT.usage, 'workflow validate requires --file <recipe.json>', undefined, {
            reason: 'missing_argument',
            suggestion: 'pass --file <path-to-recipe.json>',
          })
        }
        const raw = readRecipeFile(fileFlag, rootDir)
        const result = parseWorkflowRecipeJson(raw, { rootDir })
        if (!result.ok) {
          throw new CliError(
            EXIT.usage,
            `workflow recipe invalid: ${result.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
            { issues: [...result.issues] },
            { reason: 'invalid_argument', suggestion: 'fix detail.issues and re-run validate' },
          )
        }
        return {
          summary: `valid recipe ${result.recipe!.id} (${result.order!.length} steps: ${result.order!.join(' -> ')})`,
          detail: {
            valid: true,
            recipeId: result.recipe!.id,
            name: result.recipe!.name,
            order: [...result.order!],
          },
        }
      }

      case 'run': {
        const recipeId = args.positionals[1]?.trim()
        let recipe: WorkflowRecipe
        let order: readonly string[]
        if (fileFlag) {
          const raw = readRecipeFile(fileFlag, rootDir)
          const parsed = parseWorkflowRecipeJson(raw, { rootDir })
          if (!parsed.ok || !parsed.recipe || !parsed.order) {
            throw new CliError(
              EXIT.usage,
              `workflow recipe invalid: ${parsed.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
              { issues: [...parsed.issues] },
              { reason: 'invalid_argument' },
            )
          }
          recipe = parsed.recipe
          order = parsed.order
        } else if (recipeId) {
          const builtin = getBuiltinWorkflowRecipe(recipeId)
          if (!builtin) {
            throw new CliError(EXIT.usage, `unknown workflow recipe: ${recipeId}`, {
              available: BUILTIN_WORKFLOW_RECIPES.map((r) => r.id),
            })
          }
          const checked = validateWorkflowRecipe(builtin, { rootDir })
          if (!checked.ok || !checked.recipe || !checked.order) {
            throw new CliError(EXIT.usage, 'built-in workflow recipe failed validation', {
              issues: [...checked.issues],
            })
          }
          recipe = checked.recipe
          order = checked.order
        } else {
          throw new CliError(EXIT.usage, 'workflow run needs <recipe-id> or --file <recipe.json>', {
            available: BUILTIN_WORKFLOW_RECIPES.map((r) => r.id),
          })
        }

        const overrides = {
          inputDir: flagString(args, 'input-dir'),
          outDir: flagString(args, 'out-dir'),
          outFile: flagString(args, 'out-file'),
          preset: flagString(args, 'preset'),
        }

        if (dryRun) {
          const plan = order.map((stepId) => {
            const step = recipe.steps.find((s) => s.id === stepId)!
            return {
              stepId: step.id,
              action: step.action,
              dependsOn: step.dependsOn ?? [],
              params: applyStepOverrides(step, overrides),
            }
          })
          return {
            summary: `dry-run ${recipe.id}: ${order.join(' -> ')}`,
            detail: { status: 'dry_run', recipeId: recipe.id, order: [...order], plan },
          }
        }

        const runResult = await runStandaloneRecipe(recipe, order, rootDir, overrides, ctx.env)
        return {
          summary: `workflow ${recipe.id} completed (${runResult.steps.length} steps, ${runResult.outputs.length} outputs)`,
          detail: runResult,
        }
      }

      default:
        throw new CliError(EXIT.usage, `unknown workflow action: ${verb || '(none)'}`, {
          actions: ['list', 'presets', 'validate', 'run'],
        })
    }
  },
}

function readRecipeFile(filePath: string, rootDir: string): string {
  const checked = validateSafeWorkflowPath(filePath, rootDir)
  if (!checked.ok) {
    throw new CliError(EXIT.file, checked.reason, undefined, { reason: 'invalid_argument' })
  }
  if (!existsSync(checked.resolved)) {
    throw new CliError(EXIT.file, `recipe file not found: ${checked.resolved}`)
  }
  return readFileSync(checked.resolved, 'utf8')
}

function applyStepOverrides(
  step: WorkflowRecipe['steps'][number],
  overrides: { inputDir?: string; outDir?: string; outFile?: string; preset?: string },
): Record<string, unknown> {
  const params: Record<string, unknown> = { ...step.params }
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

async function runStandaloneRecipe(
  recipe: WorkflowRecipe,
  order: readonly string[],
  rootDir: string,
  overrides: { inputDir?: string; outDir?: string; outFile?: string; preset?: string },
  env: NodeJS.ProcessEnv,
): Promise<{
  status: string
  recipeId: string
  order: string[]
  steps: Record<string, unknown>[]
  outputs: string[]
  lockReleased: boolean
}> {
  mkdirSync(rootDir, { recursive: true, mode: 0o700 })
  const lockFile = join(rootDir, `.genoffice-workflow-${recipe.id}.lock`)
  const activeParts = new Set<string>()
  const outputs: string[] = []
  const stepResults: Record<string, unknown>[] = []
  const stepData = new Map<string, Record<string, unknown>>()
  let lockOwned = false

  const cleanupParts = () => {
    for (const part of [...activeParts]) {
      activeParts.delete(part)
      try {
        if (existsSync(part)) unlinkSync(part)
      } catch {}
    }
  }

  try {
    const fd = openSync(lockFile, 'wx', 0o600)
    try {
      writeFileSync(fd, JSON.stringify({ pid: process.pid, recipeId: recipe.id }), 'utf8')
    } finally {
      closeSync(fd)
    }
    lockOwned = true

    for (const stepId of order) {
      const step = recipe.steps.find((s) => s.id === stepId)!
      const params = applyStepOverrides(step, overrides)
      const started = Date.now()
      const timeoutMs = step.timeoutMs ?? WORKFLOW_DEFAULT_STEP_TIMEOUT_MS
      if (timeoutMs <= 0) throw new Error(`Invalid timeout for step ${step.id}`)

      let out: Record<string, unknown> = {}
      if (step.action === 'noop') {
        out = { ok: true, stepId: step.id }
      } else if (step.action === 'batch_sanitize') {
        const inputCheck = validateSafeWorkflowPath(String(params.inputDir ?? 'inputs'), rootDir)
        const outCheck = validateSafeWorkflowPath(String(params.outDir ?? 'sanitized'), rootDir)
        if (!inputCheck.ok) throw new CliError(EXIT.usage, inputCheck.reason)
        if (!outCheck.ok) throw new CliError(EXIT.usage, outCheck.reason)
        mkdirSync(outCheck.resolved, { recursive: true, mode: 0o700 })
        const files = existsSync(inputCheck.resolved)
          ? readdirSync(inputCheck.resolved)
              .filter((f) => SANITIZABLE_EXTS.has(extname(f).toLowerCase()))
              .sort((a, b) => a.localeCompare(b))
          : []
        const processed: Record<string, unknown>[] = []
        for (const name of files) {
          const src = join(inputCheck.resolved, name)
          if (!statSync(src).isFile()) continue
          let text = readFileSync(src, 'utf8')
          if (params.stripBom !== false && text.charCodeAt(0) === 0xfeff) text = text.slice(1)
          if (params.normalizeLineEndings !== false) text = text.replace(/\r\n?/g, '\n')
          let neutralizedCells = 0
          if (params.neutralizeFormulas !== false && extname(name).toLowerCase() === '.csv') {
            const neutralized = neutralizeCsvText(text)
            text = neutralized.text
            neutralizedCells = neutralized.count
          }
          const dest = join(outCheck.resolved, name)
          const part = `${dest}.${randomBytes(4).toString('hex')}.part`
          activeParts.add(part)
          writeFileSync(part, text, { encoding: 'utf8', mode: 0o600 })
          renameSync(part, dest)
          try {
            chmodSync(dest, 0o600)
          } catch {}
          activeParts.delete(part)
          outputs.push(dest)
          processed.push({
            file: name,
            sha256: createHash('sha256').update(text, 'utf8').digest('hex'),
            bytes: Buffer.byteLength(text, 'utf8'),
            neutralizedCells,
          })
        }
        out = { fileCount: processed.length, files: processed }
      } else if (step.action === 'window_layout') {
        const presetId = String(params.preset ?? 'split-left-right')
        const preset = getWindowLayoutPreset(presetId)
        if (!preset) throw new CliError(EXIT.usage, `unknown layout preset: ${presetId}`)
        let appliedLive = false
        const endpoint = controlEndpoint(env)
        if (endpoint) {
          try {
            await controlRequest(endpoint, { cmd: 'desktop', action: 'arrange', mode: preset.sortMode })
            appliedLive = true
          } catch {
            appliedLive = false
          }
        }
        out = { presetId: preset.id, sortMode: preset.sortMode, columns: preset.columns, appliedLive }
      } else if (step.action === 'gather_open_docs') {
        let documents: Array<Record<string, unknown>> = []
        let source = 'empty'
        const endpoint = controlEndpoint(env)
        if (endpoint) {
          try {
            const reply = await controlRequest(endpoint, { cmd: 'desktop', action: 'windows-list' })
            const raw = Array.isArray(reply.windows) ? reply.windows : []
            documents = raw
              .filter((w): w is Record<string, unknown> => Boolean(w && typeof w === 'object'))
              .map((w) => ({
                kind: String(w.kind ?? 'unknown'),
                title: redactInlineSecrets(String(w.title ?? 'Untitled')),
                ...(typeof w.filePath === 'string'
                  ? { filePath: redactInlineSecrets(w.filePath) }
                  : {}),
                dirty: w.dirty === true,
                active: w.active === true,
              }))
              .sort(
                (a, b) =>
                  String(a.kind).localeCompare(String(b.kind)) ||
                  String(a.title).localeCompare(String(b.title)) ||
                  String(a.filePath ?? '').localeCompare(String(b.filePath ?? '')),
              )
            source = 'live-app'
          } catch {
            source = 'empty'
          }
        }
        out = {
          source,
          documentCount: documents.length,
          dirtyCount: documents.filter((d) => d.dirty === true).length,
          documents,
        }
      } else if (step.action === 'batch_convert') {
        const inputCheck = validateSafeWorkflowPath(String(params.inputDir ?? 'inputs'), rootDir)
        const outCheck = validateSafeWorkflowPath(String(params.outDir ?? 'converted'), rootDir)
        if (!inputCheck.ok) throw new CliError(EXIT.usage, inputCheck.reason)
        if (!outCheck.ok) throw new CliError(EXIT.usage, outCheck.reason)
        mkdirSync(outCheck.resolved, { recursive: true, mode: 0o700 })
        const to = String(params.to ?? 'md').toLowerCase()
        const files = existsSync(inputCheck.resolved)
          ? readdirSync(inputCheck.resolved).sort((a, b) => a.localeCompare(b))
          : []
        const converted: Record<string, unknown>[] = []
        for (const name of files) {
          const src = join(inputCheck.resolved, name)
          if (!statSync(src).isFile()) continue
          const raw = readFileSync(src, 'utf8').replace(/\r\n?/g, '\n')
          const destName = `${basename(name, extname(name))}.${to}`
          const dest = join(outCheck.resolved, destName)
          const content =
            to === 'json'
              ? JSON.stringify({ source: name, lines: raw.split('\n') }, null, 2) + '\n'
              : raw
          const part = `${dest}.${randomBytes(4).toString('hex')}.part`
          activeParts.add(part)
          writeFileSync(part, content, { encoding: 'utf8', mode: 0o600 })
          renameSync(part, dest)
          try {
            chmodSync(dest, 0o600)
          } catch {}
          activeParts.delete(part)
          outputs.push(dest)
          converted.push({ source: name, output: destName })
        }
        out = { to, fileCount: converted.length, files: converted }
      } else if (step.action === 'export_summary_report') {
        const outCheck = validateSafeWorkflowPath(
          String(params.outFile ?? 'workflow-summary.json'),
          rootDir,
        )
        if (!outCheck.ok) throw new CliError(EXIT.usage, outCheck.reason)
        const format = params.format === 'md' ? 'md' : 'json'
        const srcStep = typeof params.sourceStep === 'string' ? params.sourceStep : undefined
        const data = srcStep
          ? (stepData.get(srcStep) ?? {})
          : Object.fromEntries(stepData.entries())
        mkdirSync(resolve(outCheck.resolved, '..'), { recursive: true, mode: 0o700 })
        const content =
          format === 'md'
            ? `# Workflow Summary Report\n\n\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\`\n`
            : JSON.stringify({ schemaVersion: 1, data }, null, 2) + '\n'
        const part = `${outCheck.resolved}.${randomBytes(4).toString('hex')}.part`
        activeParts.add(part)
        writeFileSync(part, content, { encoding: 'utf8', mode: 0o600 })
        renameSync(part, outCheck.resolved)
        try {
          chmodSync(outCheck.resolved, 0o600)
        } catch {}
        activeParts.delete(outCheck.resolved)
        outputs.push(outCheck.resolved)
        out = {
          outFile: String(params.outFile ?? 'workflow-summary.json'),
          format,
          sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
        }
      }

      stepData.set(step.id, out)
      stepResults.push({
        stepId: step.id,
        action: step.action,
        status: 'ok',
        durationMs: Math.max(0, Date.now() - started),
        output: out,
      })
    }

    return {
      status: 'ok',
      recipeId: recipe.id,
      order: [...order],
      steps: stepResults,
      outputs,
      lockReleased: true,
    }
  } finally {
    cleanupParts()
    if (lockOwned) {
      try {
        if (existsSync(lockFile)) unlinkSync(lockFile)
      } catch {}
    }
  }
}

function redactInlineSecrets(value: string): string {
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}/g, '[REDACTED]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{16,}/g, '[REDACTED]')
    .replace(/\bAIza[A-Za-z0-9_-]{20,}/g, '[REDACTED]')
    .replace(
      /([?&](?:api[-_]?key|token|access[-_]?token|secret|password|key)=)([^&\s]+)/gi,
      '$1[REDACTED]',
    )
}

function neutralizeCsvText(csv: string): { text: string; count: number } {
  let count = 0
  const lines = csv.split('\n').map((line) =>
    splitCsvLine(line)
      .map((cell) => {
        const trimmed = cell.replace(/^"/, '')
        if (FORMULA_PREFIX_RE.test(trimmed)) {
          count += 1
          return cell.startsWith('"') ? `"'${cell.slice(1)}` : `'${cell}`
        }
        return cell
      })
      .join(','),
  )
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
