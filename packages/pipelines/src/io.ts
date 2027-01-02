/**
 * Shared I/O, safety, text-shaping, and cancellation utilities for cross-modal
 * document pipelines. Pure Node (no Electron dependency).
 */
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const RETRYABLE_RENAME = new Set(['EPERM', 'EACCES', 'EBUSY'])
const RENAME_RETRIES = 4
const RESERVED_WIN_NAMES = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i

// Control characters outside tab/LF/CR, XML noncharacters, and lone surrogates
// are invalid in XML 1.0 even when escaped.
const ILLEGAL_XML_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

const CJK_WIDE_RE =
  /[\u1100-\u115F\u2E80-\u303E\u3040-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/
const RTL_CHAR_RE = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u0780-\u07BF\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/

export class PipelineError extends Error {
  readonly code: string

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'PipelineError'
    this.code = code
  }
}

export function createAbortError(message = 'Pipeline execution aborted'): Error {
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const rec = err as { name?: unknown; code?: unknown }
  return rec.name === 'AbortError' || rec.code === 'ABORT_ERR'
}

export function assertNotAborted(signal?: AbortSignal, context?: string): void {
  if (signal?.aborted) {
    const reason = signal.reason
    const detail =
      reason instanceof Error
        ? reason.message
        : typeof reason === 'string' && reason.trim()
          ? reason.trim()
          : context
            ? `aborted during ${context}`
            : 'Pipeline execution aborted'
    throw createAbortError(detail)
  }
}

export function stripIllegalXml(text: string): string {
  return text.replace(ILLEGAL_XML_CHARS, '')
}

export function hasRtlText(text: string): boolean {
  return RTL_CHAR_RE.test(text)
}

export function normalizeTextKey(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase()
}

export function isWithinDirectory(baseDir: string, targetPath: string): boolean {
  const rel = relative(baseDir, targetPath)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

export function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.floor(value)))
}

/**
 * Validates and resolves an output file path. Rejects null bytes, Windows
 * reserved device names, and traversal attempts escaping `baseDir` when
 * supplied.
 */
export function sanitizeOutputPath(targetPath: string, baseDir?: string): string {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    throw new PipelineError('invalid_output_path', 'Output path must be a non-empty string')
  }
  if (targetPath.includes('\0')) {
    throw new PipelineError('path_traversal', 'Output path must not contain null bytes')
  }
  const resolvedBase = baseDir ? resolve(baseDir) : undefined
  const resolvedTarget = resolvedBase
    ? resolve(resolvedBase, targetPath)
    : resolve(targetPath)
  const leaf = basename(resolvedTarget)
  // Reject NTFS alternate data stream syntax (e.g. "report.pptx:stream").
  if (leaf.includes(':')) {
    throw new PipelineError(
      'invalid_output_path',
      `Output filename must not contain a colon or stream suffix: ${leaf}`,
    )
  }
  const stem = leaf.split('.')[0]?.replace(/[ .]+$/, '') ?? ''
  if (RESERVED_WIN_NAMES.test(stem)) {
    throw new PipelineError(
      'invalid_output_path',
      `Output filename uses a reserved system name: ${leaf}`,
    )
  }
  if (resolvedBase) {
    const cmpBase = process.platform === 'win32' ? resolvedBase.toLowerCase() : resolvedBase
    const cmpTarget = process.platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget
    if (!isWithinDirectory(cmpBase, cmpTarget)) {
      throw new PipelineError(
        'path_traversal',
        `Refusing to write outside base directory (${resolvedBase}): ${targetPath}`,
      )
    }
  }
  return resolvedTarget
}

/**
 * Writes `data` atomically using a sibling `.part` temporary file and rename.
 * If `signal` aborts before commit, the `.part` file is removed and any
 * pre-existing file at `outPath` stays intact.
 */
export function atomicWriteFile(
  outPath: string,
  data: Uint8Array | string,
  opts: { signal?: AbortSignal; baseDir?: string } = {},
): string {
  const target = sanitizeOutputPath(outPath, opts.baseDir)
  assertNotAborted(opts.signal, 'pre-write check')
  const dir = dirname(target)
  mkdirSync(dir, { recursive: true })
  const partPath = join(
    dir,
    `${basename(target)}.${process.pid}.${randomBytes(6).toString('hex')}.part`,
  )
  const existingMode = existsSync(target) ? statSync(target).mode & 0o7777 : undefined
  let cleaned = false
  const removePart = () => {
    if (cleaned) return
    cleaned = true
    try {
      rmSync(partPath, { force: true })
    } catch {
      // Best-effort cleanup of the temporary .part file.
    }
  }
  const onAbort = () => removePart()
  opts.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    assertNotAborted(opts.signal, 'opening .part file')
    writeFileSync(partPath, data, existingMode === undefined ? {} : { mode: existingMode })
    if (existingMode !== undefined) {
      try {
        chmodSync(partPath, existingMode)
      } catch {
        // Filesystems without POSIX mode bits can safely ignore chmod errors.
      }
    }
    assertNotAborted(opts.signal, 'before committing output file')
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(partPath, target)
        cleaned = true
        return target
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? ''
        if (!RETRYABLE_RENAME.has(code) || attempt >= RENAME_RETRIES) throw err
        assertNotAborted(opts.signal, 'retry rename')
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * 2 ** attempt)
      }
    }
  } catch (err) {
    removePart()
    throw err
  } finally {
    opts.signal?.removeEventListener('abort', onAbort)
  }
}

/**
 * Matches spreadsheet formula/DDE injection shapes. Mirrors
 * `packages/xlsx-gateway/src/domain/csv-formula-guard.ts` and additionally
 * guards leading `\r`/`\n`/Unicode whitespace/BOM, bare DDE (`cmd|...!...`),
 * and signed arithmetic/cell-reference formulas (`+1+1`, `-1+2`, `+A1+B1`).
 * Ordinary numeric values such as `-42.5`, `-$1,234.50`, `- item`, `@handle`,
 * and `+86 138 0013 8000` pass untouched.
 */
export function isFormulaInjectionRisk(field: string): boolean {
  if (!field) return false
  // Flag leading control whitespace (tab/CR/LF) even after ASCII spaces/NBSP/BOM.
  const withoutSpaces = field.replace(/^[ \u00A0\uFEFF]+/, '')
  if (!withoutSpaces) return false
  const firstRaw = withoutSpaces[0]
  if (firstRaw === '=' || firstRaw === '\t' || firstRaw === '\r' || firstRaw === '\n') return true

  const trimmed = field.replace(/^[\s\u00A0\uFEFF]+/, '')
  if (!trimmed) return false
  if (trimmed[0] === '=') return true
  // Bare DDE payload without a leading sign, e.g. `cmd|' /C calc'!A0`.
  if (/^[A-Za-z0-9_.-]+\|.*!/.test(trimmed)) return true

  const first = trimmed[0]
  if (first === '@' || first === '+' || first === '-') {
    const rest = trimmed.slice(1)
    if (/[A-Za-z_][A-Za-z0-9_.]*\(/.test(rest)) return true
    if (rest.includes('|') && rest.includes('!')) return true
    // Signed formula expressions such as `+1+1`, `-1+2`, `+A1+B1`, or `+(1+1)`.
    if (first === '+' || first === '-') {
      if (/^\s*(?:\d+(?:\.\d+)?|[A-Za-z]+\d+)\s*[+\-*/^&=]/.test(rest)) return true
      if (/^\s*\(/.test(rest)) return true
    }
    return false
  }
  return false
}

/**
 * Prefixes formula-like strings with a text-marker apostrophe so spreadsheet
 * apps display them literally instead of evaluating them as formulas or DDE.
 */
export function neutralizeFormulaCell(field: string): { value: string; neutralized: boolean } {
  if (!isFormulaInjectionRisk(field)) return { value: field, neutralized: false }
  return { value: `'${field}`, neutralized: true }
}

/**
 * Sanitizes an Excel worksheet name (max 31 UTF-16 code units, no forbidden
 * characters or leading/trailing apostrophes) and deduplicates it against
 * `used` in a deterministic case-insensitive manner.
 */
export function sanitizeSheetName(raw: string, used: Set<string>, fallback = 'Sheet'): string {
  const cleaned = stripIllegalXml(raw)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\\/?*[\]:]/g, '_')
    .replace(/^'+|'+$/g, '')
    .trim()
  const base = (cleaned || fallback).slice(0, 31).replace(/'+$/, '') || fallback
  let candidate = base
  let n = 2
  while (used.has(candidate.toLowerCase())) {
    const suffix = `_${n++}`
    const prefix = base.slice(0, Math.max(1, 31 - suffix.length)).replace(/'+$/, '')
    candidate = `${prefix}${suffix}`
  }
  used.add(candidate.toLowerCase())
  return candidate
}

/** Estimates monospace-equivalent column width where CJK glyphs count as 2. */
export function visualWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    width += CJK_WIDE_RE.test(ch) ? 2 : 1
  }
  return width
}

/** Truncates text by visual width without breaking surrogate pairs. */
export function truncateByVisualWidth(text: string, maxUnits: number): string {
  if (maxUnits <= 0) return ''
  let used = 0
  let out = ''
  for (const ch of text) {
    const w = CJK_WIDE_RE.test(ch) ? 2 : 1
    if (used + w > maxUnits) {
      return out.length > 0 ? `${out.trimEnd()}…` : '…'
    }
    out += ch
    used += w
  }
  return out
}

/**
 * Wraps a single line of text into lines fitting within `maxUnits` visual width.
 * Handles spaces for Latin text and character-level breaks for CJK or
 * over-long unbreakable tokens.
 */
export function wrapTextToVisualWidth(text: string, maxUnits: number): string[] {
  const limit = Math.max(4, maxUnits)
  const paragraphs = text.replace(/\r\n?/g, '\n').split('\n')
  const lines: string[] = []
  for (const para of paragraphs) {
    const trimmed = para.trim()
    if (!trimmed) continue
    let current = ''
    let currentW = 0
    const tokens = trimmed.match(/(\S+|\s+)/g) ?? [trimmed]
    for (const token of tokens) {
      if (/^\s+$/.test(token)) {
        if (current && currentW + 1 <= limit) {
          current += ' '
          currentW += 1
        }
        continue
      }
      const tokenW = visualWidth(token)
      if (tokenW <= limit) {
        if (currentW > 0 && currentW + tokenW > limit) {
          lines.push(current.trimEnd())
          current = token
          currentW = tokenW
        } else {
          current += token
          currentW += tokenW
        }
        continue
      }
      // Split long CJK runs or unbreakable tokens character by character.
      for (const ch of token) {
        const w = CJK_WIDE_RE.test(ch) ? 2 : 1
        if (currentW > 0 && currentW + w > limit) {
          lines.push(current.trimEnd())
          current = ch
          currentW = w
        } else {
          current += ch
          currentW += w
        }
      }
    }
    if (current.trim()) lines.push(current.trimEnd())
  }
  return lines
}

/**
 * Replaces words that stage-check flags as LLM template placeholders when
 * quoting raw external content? No — we keep user content intact and avoid
 * emitting those tokens in generated boilerplate text.
 */
export function sanitizeGeneratedTitle(raw: string, fallback: string): string {
  const cleaned = stripIllegalXml(raw).replace(/\s+/g, ' ').trim()
  return cleaned || fallback
}
