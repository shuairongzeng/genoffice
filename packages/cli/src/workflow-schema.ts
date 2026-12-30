import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DESKTOP_ARRANGE_MODES, type DesktopArrangeMode } from './control-protocol'

/**
 * Shared declarative workflow recipe schema, strict adversarial validator,
 * and built-in recipe definitions. Intentionally free of Electron imports so
 * both the standalone CLI (`genoffice workflow ...`) and the running shell's
 * workflow engine share a single validation contract.
 */

export const WORKFLOW_SCHEMA_VERSION = 1
export const WORKFLOW_MAX_JSON_BYTES = 256 * 1024
export const WORKFLOW_MAX_DEPTH = 16
export const WORKFLOW_MAX_STEPS = 32
export const WORKFLOW_DEFAULT_STEP_TIMEOUT_MS = 30_000
export const WORKFLOW_MIN_STEP_TIMEOUT_MS = 50
export const WORKFLOW_MAX_STEP_TIMEOUT_MS = 300_000

const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export const WORKFLOW_STEP_ACTIONS = [
  'batch_sanitize',
  'batch_convert',
  'window_layout',
  'gather_open_docs',
  'export_summary_report',
  'noop',
] as const

export type WorkflowStepAction = (typeof WORKFLOW_STEP_ACTIONS)[number]

export const WINDOW_LAYOUT_PRESET_IDS = [
  'default-grid',
  'split-left-right',
  'triple-column',
  'focus-home',
] as const

export type WindowLayoutPresetId = (typeof WINDOW_LAYOUT_PRESET_IDS)[number]

export interface WindowLayoutPreset {
  readonly id: WindowLayoutPresetId
  readonly label: string
  readonly description: string
  readonly sortMode: DesktopArrangeMode
  readonly columns: number
  readonly splitRatios: readonly number[]
}

export const WINDOW_LAYOUT_PRESETS: readonly WindowLayoutPreset[] = [
  {
    id: 'default-grid',
    label: 'Default Grid',
    description: 'Restore saved desktop drag layout without auto-reflow.',
    sortMode: 'custom',
    columns: 4,
    splitRatios: [1],
  },
  {
    id: 'split-left-right',
    label: 'Split Left / Right',
    description: 'Sort icons by name and arrange side-by-side workspace panes.',
    sortMode: 'name',
    columns: 2,
    splitRatios: [0.5, 0.5],
  },
  {
    id: 'triple-column',
    label: 'Triple Column',
    description: 'Group icons by kind for three-pane review workflows.',
    sortMode: 'kind',
    columns: 3,
    splitRatios: [0.34, 0.33, 0.33],
  },
  {
    id: 'focus-home',
    label: 'Focus Recent',
    description: 'Sort desktop icons by last modified time for quick focus.',
    sortMode: 'mtime',
    columns: 1,
    splitRatios: [1],
  },
]

export interface WorkflowStep {
  readonly id: string
  readonly name?: string
  readonly action: WorkflowStepAction
  readonly dependsOn?: readonly string[]
  readonly timeoutMs?: number
  readonly params: Record<string, unknown>
}

export interface WorkflowRecipe {
  readonly schemaVersion: 1
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly steps: readonly WorkflowStep[]
}

export interface WorkflowValidationIssue {
  readonly code:
    | 'json_too_large'
    | 'malformed_json'
    | 'invalid_type'
    | 'prototype_pollution'
    | 'max_depth_exceeded'
    | 'missing_field'
    | 'invalid_slug'
    | 'unsupported_version'
    | 'too_many_steps'
    | 'empty_steps'
    | 'duplicate_step_id'
    | 'unknown_action'
    | 'unknown_dependency'
    | 'cycle_detected'
    | 'invalid_timeout'
    | 'path_traversal'
    | 'invalid_param'
  readonly path: string
  readonly message: string
}

export interface WorkflowValidationResult {
  readonly ok: boolean
  readonly recipe?: WorkflowRecipe
  /** Deterministic topological execution order of step IDs when ok === true. */
  readonly order?: readonly string[]
  readonly issues: readonly WorkflowValidationIssue[]
}

export const BUILTIN_WORKFLOW_RECIPES: readonly WorkflowRecipe[] = [
  {
    schemaVersion: 1,
    id: 'batch-doc-sanitize',
    name: 'Batch Document Sanitize & Manifest',
    description:
      'Sanitizes CSV/MD/TXT/JSON inputs (strips BOM, normalizes line endings, neutralizes formula cells) and emits a deterministic manifest report.',
    steps: [
      {
        id: 'sanitize',
        name: 'Sanitize input files',
        action: 'batch_sanitize',
        timeoutMs: 30_000,
        params: {
          inputDir: 'inputs',
          outDir: 'sanitized',
          normalizeLineEndings: true,
          stripBom: true,
          neutralizeFormulas: true,
        },
      },
      {
        id: 'manifest',
        name: 'Write deterministic manifest',
        action: 'export_summary_report',
        dependsOn: ['sanitize'],
        timeoutMs: 15_000,
        params: {
          sourceStep: 'sanitize',
          outFile: 'sanitized/manifest.json',
          format: 'json',
        },
      },
    ],
  },
  {
    schemaVersion: 1,
    id: 'desktop-window-layout',
    name: 'Desktop Window Layout Preset',
    description:
      'Applies a validated Desktop OS window layout and icon arrangement preset (default-grid, split-left-right, triple-column, focus-home).',
    steps: [
      {
        id: 'apply-layout',
        name: 'Apply window layout preset',
        action: 'window_layout',
        timeoutMs: 15_000,
        params: {
          preset: 'split-left-right',
        },
      },
      {
        id: 'record-layout',
        name: 'Export applied layout snapshot',
        action: 'export_summary_report',
        dependsOn: ['apply-layout'],
        timeoutMs: 15_000,
        params: {
          sourceStep: 'apply-layout',
          outFile: 'layout-snapshot.json',
          format: 'json',
        },
      },
    ],
  },
  {
    schemaVersion: 1,
    id: 'open-docs-summary',
    name: 'Open Documents Summary Report',
    description:
      'Gathers open documents in deterministic order with secret-redacted metadata and exports a structured Markdown summary report.',
    steps: [
      {
        id: 'gather',
        name: 'Gather open documents',
        action: 'gather_open_docs',
        timeoutMs: 15_000,
        params: {
          includeUntitled: true,
        },
      },
      {
        id: 'export',
        name: 'Export summary report',
        action: 'export_summary_report',
        dependsOn: ['gather'],
        timeoutMs: 15_000,
        params: {
          sourceStep: 'gather',
          outFile: 'open-docs-summary.md',
          format: 'md',
        },
      },
    ],
  },
]

export function getBuiltinWorkflowRecipe(id: string): WorkflowRecipe | undefined {
  return BUILTIN_WORKFLOW_RECIPES.find((r) => r.id === id)
}

export function getWindowLayoutPreset(id: string): WindowLayoutPreset | undefined {
  return WINDOW_LAYOUT_PRESETS.find((p) => p.id === id)
}

/**
 * Parse a raw JSON string safely with byte-size and structural guards against
 * malformed input, prototype pollution keys, and excessive nesting depth.
 */
export function parseWorkflowRecipeJson(
  raw: string,
  options?: { readonly rootDir?: string },
): WorkflowValidationResult {
  if (typeof raw !== 'string') {
    return fail([{ code: 'invalid_type', path: '$', message: 'Recipe JSON must be a string.' }])
  }
  const byteLen = Buffer.byteLength(raw, 'utf8')
  if (byteLen > WORKFLOW_MAX_JSON_BYTES) {
    return fail([
      {
        code: 'json_too_large',
        path: '$',
        message: `Recipe JSON exceeds ${WORKFLOW_MAX_JSON_BYTES} bytes (${byteLen} bytes).`,
      },
    ])
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return fail([
      {
        code: 'malformed_json',
        path: '$',
        message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      },
    ])
  }
  return validateWorkflowRecipe(parsed, options)
}

/**
 * Validate an unknown parsed value as a WorkflowRecipe. Enforces strict depth,
 * forbidden-key (prototype pollution), DAG acyclicity, timeout bounds, action
 * allowlists, and optional workspace-root path confinement.
 */
export function validateWorkflowRecipe(
  input: unknown,
  options?: { readonly rootDir?: string },
): WorkflowValidationResult {
  const issues: WorkflowValidationIssue[] = []
  inspectStructure(input, '$', 0, issues)
  if (issues.length > 0) return fail(issues)

  if (!isPlainObject(input)) {
    return fail([{ code: 'invalid_type', path: '$', message: 'Recipe must be a JSON object.' }])
  }

  if (input.schemaVersion !== WORKFLOW_SCHEMA_VERSION) {
    issues.push({
      code: 'unsupported_version',
      path: '$.schemaVersion',
      message: `schemaVersion must be ${WORKFLOW_SCHEMA_VERSION}.`,
    })
  }

  const id = typeof input.id === 'string' ? input.id.trim() : ''
  if (!id || !SAFE_SLUG_RE.test(id)) {
    issues.push({
      code: 'invalid_slug',
      path: '$.id',
      message: 'id must match /^[a-z0-9][a-z0-9._-]{0,63}$/i.',
    })
  }

  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) {
    issues.push({
      code: 'missing_field',
      path: '$.name',
      message: 'name must be a non-empty string.',
    })
  } else if (name.length > 160) {
    issues.push({
      code: 'invalid_param',
      path: '$.name',
      message: 'name must be at most 160 characters.',
    })
  }

  const description =
    typeof input.description === 'string' ? input.description.trim().slice(0, 600) : undefined

  if (!Array.isArray(input.steps)) {
    issues.push({
      code: 'invalid_type',
      path: '$.steps',
      message: 'steps must be an array.',
    })
    return fail(issues)
  }
  if (input.steps.length === 0) {
    issues.push({
      code: 'empty_steps',
      path: '$.steps',
      message: 'steps must contain at least one step.',
    })
  }
  if (input.steps.length > WORKFLOW_MAX_STEPS) {
    issues.push({
      code: 'too_many_steps',
      path: '$.steps',
      message: `steps must not exceed ${WORKFLOW_MAX_STEPS} entries.`,
    })
  }

  const steps: WorkflowStep[] = []
  const seenIds = new Set<string>()
  for (let i = 0; i < input.steps.length; i += 1) {
    const rawStep = input.steps[i]
    const sp = `$.steps[${i}]`
    if (!isPlainObject(rawStep)) {
      issues.push({ code: 'invalid_type', path: sp, message: 'Step must be an object.' })
      continue
    }

    const stepId = typeof rawStep.id === 'string' ? rawStep.id.trim() : ''
    if (!stepId || !SAFE_SLUG_RE.test(stepId)) {
      issues.push({
        code: 'invalid_slug',
        path: `${sp}.id`,
        message: 'Step id must match /^[a-z0-9][a-z0-9._-]{0,63}$/i.',
      })
    } else if (seenIds.has(stepId)) {
      issues.push({
        code: 'duplicate_step_id',
        path: `${sp}.id`,
        message: `Duplicate step id "${stepId}".`,
      })
    } else {
      seenIds.add(stepId)
    }

    const action = typeof rawStep.action === 'string' ? rawStep.action.trim() : ''
    if (!(WORKFLOW_STEP_ACTIONS as readonly string[]).includes(action)) {
      issues.push({
        code: 'unknown_action',
        path: `${sp}.action`,
        message: `Unknown action "${action}". Allowed: ${WORKFLOW_STEP_ACTIONS.join(', ')}.`,
      })
    }

    let dependsOn: string[] | undefined
    if (rawStep.dependsOn !== undefined) {
      if (!Array.isArray(rawStep.dependsOn)) {
        issues.push({
          code: 'invalid_type',
          path: `${sp}.dependsOn`,
          message: 'dependsOn must be an array of step ids.',
        })
      } else {
        dependsOn = []
        for (let d = 0; d < rawStep.dependsOn.length; d += 1) {
          const dep = rawStep.dependsOn[d]
          if (typeof dep !== 'string' || !dep.trim()) {
            issues.push({
              code: 'invalid_type',
              path: `${sp}.dependsOn[${d}]`,
              message: 'Dependency id must be a non-empty string.',
            })
          } else {
            const depId = dep.trim()
            if (!dependsOn.includes(depId)) dependsOn.push(depId)
          }
        }
      }
    }

    let timeoutMs: number | undefined
    if (rawStep.timeoutMs !== undefined) {
      if (
        typeof rawStep.timeoutMs !== 'number' ||
        !Number.isFinite(rawStep.timeoutMs) ||
        !Number.isInteger(rawStep.timeoutMs) ||
        rawStep.timeoutMs < WORKFLOW_MIN_STEP_TIMEOUT_MS ||
        rawStep.timeoutMs > WORKFLOW_MAX_STEP_TIMEOUT_MS
      ) {
        issues.push({
          code: 'invalid_timeout',
          path: `${sp}.timeoutMs`,
          message: `timeoutMs must be an integer in [${WORKFLOW_MIN_STEP_TIMEOUT_MS}, ${WORKFLOW_MAX_STEP_TIMEOUT_MS}].`,
        })
      } else {
        timeoutMs = rawStep.timeoutMs
      }
    }

    const params = rawStep.params === undefined ? {} : rawStep.params
    if (!isPlainObject(params)) {
      issues.push({
        code: 'invalid_type',
        path: `${sp}.params`,
        message: 'params must be a JSON object.',
      })
      continue
    }

    validateStepParams(action, params, sp, options?.rootDir, issues)

    const stepName =
      typeof rawStep.name === 'string' && rawStep.name.trim()
        ? rawStep.name.trim().slice(0, 160)
        : undefined

    steps.push({
      id: stepId,
      ...(stepName ? { name: stepName } : {}),
      action: action as WorkflowStepAction,
      ...(dependsOn && dependsOn.length > 0 ? { dependsOn } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      params,
    })
  }

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]!
    for (const dep of step.dependsOn ?? []) {
      if (!seenIds.has(dep)) {
        issues.push({
          code: 'unknown_dependency',
          path: `$.steps[${i}].dependsOn`,
          message: `Step "${step.id}" depends on unknown step "${dep}".`,
        })
      }
    }
  }

  let order: string[] | undefined
  if (issues.length === 0) {
    const sorted = topoSortSteps(steps)
    if (!sorted.ok) {
      issues.push({
        code: 'cycle_detected',
        path: '$.steps',
        message: `Dependency cycle detected involving: ${sorted.cycleNodes.join(', ')}.`,
      })
    } else {
      order = sorted.order
    }
  }

  if (issues.length > 0) return fail(issues)

  return {
    ok: true,
    recipe: {
      schemaVersion: 1,
      id,
      name,
      ...(description ? { description } : {}),
      steps,
    },
    order: order ?? steps.map((s) => s.id),
    issues: [],
  }
}

/**
 * Validate a relative or absolute workflow path against traversal, null bytes,
 * UNC shares, and optional workspace-root confinement (including symlinks).
 */
export function validateSafeWorkflowPath(
  rawPath: string,
  rootDir?: string,
): { readonly ok: true; readonly resolved: string } | { readonly ok: false; readonly reason: string } {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    return { ok: false, reason: 'Path must be a non-empty string.' }
  }
  if (rawPath.includes('\0')) {
    return { ok: false, reason: 'Path must not contain null bytes.' }
  }
  const normalized = rawPath.trim()
  if (/^\\\\/.test(normalized) || /^\/\//.test(normalized)) {
    return { ok: false, reason: 'UNC or network paths are not permitted.' }
  }
  const segments = normalized.split(/[\\/]+/)
  if (!rootDir && segments.includes('..')) {
    return { ok: false, reason: 'Path traversal segment ".." is not permitted.' }
  }
  if (rootDir) {
    const realRoot = realizedPathSafe(resolve(rootDir))
    const candidate = isAbsolute(normalized) ? resolve(normalized) : resolve(realRoot, normalized)
    const realCandidate = realizedPathSafe(candidate)
    if (!isInsideDir(realRoot, realCandidate)) {
      return { ok: false, reason: `Path "${normalized}" escapes workspace root "${realRoot}".` }
    }
    return { ok: true, resolved: candidate }
  }
  return { ok: true, resolved: normalized }
}

function validateStepParams(
  action: string,
  params: Record<string, unknown>,
  sp: string,
  rootDir: string | undefined,
  issues: WorkflowValidationIssue[],
): void {
  const checkPath = (field: string, value: unknown): void => {
    if (value === undefined) return
    if (typeof value !== 'string') {
      issues.push({
        code: 'invalid_type',
        path: `${sp}.params.${field}`,
        message: `${field} must be a string path.`,
      })
      return
    }
    const res = validateSafeWorkflowPath(value, rootDir)
    if (!res.ok) {
      issues.push({
        code: 'path_traversal',
        path: `${sp}.params.${field}`,
        message: res.reason,
      })
    }
  }

  const checkPathArray = (field: string, value: unknown): void => {
    if (value === undefined) return
    if (!Array.isArray(value)) {
      issues.push({
        code: 'invalid_type',
        path: `${sp}.params.${field}`,
        message: `${field} must be an array of paths.`,
      })
      return
    }
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i]
      if (typeof item !== 'string') {
        issues.push({
          code: 'invalid_type',
          path: `${sp}.params.${field}[${i}]`,
          message: 'Each input entry must be a string path.',
        })
        continue
      }
      const res = validateSafeWorkflowPath(item, rootDir)
      if (!res.ok) {
        issues.push({
          code: 'path_traversal',
          path: `${sp}.params.${field}[${i}]`,
          message: res.reason,
        })
      }
    }
  }

  if (action === 'batch_sanitize' || action === 'batch_convert') {
    checkPath('inputDir', params.inputDir)
    checkPath('outDir', params.outDir)
    checkPathArray('inputs', params.inputs)
    if (action === 'batch_convert' && params.to !== undefined) {
      const allowed = new Set(['md', 'html', 'json', 'csv', 'txt', 'docx', 'xlsx', 'pptx', 'pdf'])
      if (typeof params.to !== 'string' || !allowed.has(params.to.trim().toLowerCase())) {
        issues.push({
          code: 'invalid_param',
          path: `${sp}.params.to`,
          message: `Unsupported conversion target "${String(params.to)}".`,
        })
      }
    }
  } else if (action === 'window_layout') {
    if (params.preset !== undefined) {
      if (
        typeof params.preset !== 'string' ||
        !(WINDOW_LAYOUT_PRESET_IDS as readonly string[]).includes(params.preset)
      ) {
        issues.push({
          code: 'invalid_param',
          path: `${sp}.params.preset`,
          message: `Unknown layout preset "${String(params.preset)}". Allowed: ${WINDOW_LAYOUT_PRESET_IDS.join(', ')}.`,
        })
      }
    }
    if (params.sortMode !== undefined) {
      if (
        typeof params.sortMode !== 'string' ||
        !(DESKTOP_ARRANGE_MODES as readonly string[]).includes(params.sortMode)
      ) {
        issues.push({
          code: 'invalid_param',
          path: `${sp}.params.sortMode`,
          message: `Unknown sortMode "${String(params.sortMode)}". Allowed: ${DESKTOP_ARRANGE_MODES.join(', ')}.`,
        })
      }
    }
  } else if (action === 'export_summary_report') {
    checkPath('outFile', params.outFile)
    if (params.format !== undefined && params.format !== 'md' && params.format !== 'json') {
      issues.push({
        code: 'invalid_param',
        path: `${sp}.params.format`,
        message: 'format must be "md" or "json".',
      })
    }
  }
}

function inspectStructure(
  value: unknown,
  path: string,
  depth: number,
  issues: WorkflowValidationIssue[],
): void {
  if (depth > WORKFLOW_MAX_DEPTH) {
    issues.push({
      code: 'max_depth_exceeded',
      path,
      message: `JSON nesting depth exceeds maximum (${WORKFLOW_MAX_DEPTH}).`,
    })
    return
  }
  if (issues.length >= 25) return
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      inspectStructure(value[i], `${path}[${i}]`, depth + 1, issues)
      if (issues.length >= 25) return
    }
    return
  }
  if (value !== null && typeof value === 'object') {
    const keys = Object.getOwnPropertyNames(value)
    for (const key of keys) {
      if (FORBIDDEN_KEYS.has(key)) {
        issues.push({
          code: 'prototype_pollution',
          path: `${path}.${key}`,
          message: `Forbidden key "${key}" is not allowed in workflow recipes.`,
        })
        continue
      }
      inspectStructure((value as Record<string, unknown>)[key], `${path}.${key}`, depth + 1, issues)
      if (issues.length >= 25) return
    }
  }
}

function topoSortSteps(
  steps: readonly WorkflowStep[],
): { readonly ok: true; readonly order: string[] } | { readonly ok: false; readonly cycleNodes: string[] } {
  const inDegree = new Map<string, number>()
  const dependents = new Map<string, string[]>()
  for (const step of steps) {
    inDegree.set(step.id, 0)
    dependents.set(step.id, [])
  }
  for (const step of steps) {
    for (const dep of step.dependsOn ?? []) {
      inDegree.set(step.id, (inDegree.get(step.id) ?? 0) + 1)
      dependents.get(dep)?.push(step.id)
    }
  }
  const queue: string[] = []
  for (const step of steps) {
    if ((inDegree.get(step.id) ?? 0) === 0) queue.push(step.id)
  }
  const order: string[] = []
  while (queue.length > 0) {
    const current = queue.shift()!
    order.push(current)
    for (const next of dependents.get(current) ?? []) {
      const deg = (inDegree.get(next) ?? 0) - 1
      inDegree.set(next, deg)
      if (deg === 0) queue.push(next)
    }
  }
  if (order.length !== steps.length) {
    const placed = new Set(order)
    const cycleNodes = steps.filter((s) => !placed.has(s.id)).map((s) => s.id)
    return { ok: false, cycleNodes }
  }
  return { ok: true, order }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function realizedPathSafe(abs: string): string {
  const tail: string[] = []
  let dir = abs
  while (!existsSync(dir)) {
    tail.unshift(basename(dir))
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  let real = dir
  try {
    if (existsSync(dir)) real = realpathSync(dir)
  } catch {
    real = dir
  }
  return tail.length > 0 ? join(real, ...tail) : real
}

function isInsideDir(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function fail(issues: readonly WorkflowValidationIssue[]): WorkflowValidationResult {
  return { ok: false, issues }
}
