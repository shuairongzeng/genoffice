import { existsSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import {
  atomicWriteFile,
  convertMarkdownToSlides,
  convertPdfTablesToXlsx,
  convertWhiteboardToDocx,
  convertWhiteboardToSlides,
  isAbortError,
  PipelineError,
  sanitizeOutputPath,
} from '@genoffice/pipelines'
import { flagBool, flagString, type ParsedArgs } from '../args'
import { loadPdfium } from '../formats/pdf'
import { assertAllowed, extension, readInput, resolveInput } from '../fs'
import type { CommandContext, CommandDef } from '../registry'
import { CliError, EXIT, type ErrorReason } from '../result'

type SourceKind = 'whiteboard' | 'markdown' | 'pdf'
type TargetFormat = 'slides' | 'pptx' | 'docx' | 'xlsx' | 'outline' | 'json' | 'md'

const TARGETS_BY_SOURCE: Record<SourceKind, readonly TargetFormat[]> = {
  whiteboard: ['slides', 'pptx', 'docx', 'outline', 'json', 'md'],
  markdown: ['slides', 'pptx', 'outline', 'json'],
  pdf: ['xlsx', 'json'],
}

const EXT_BY_FORMAT: Record<TargetFormat, string> = {
  slides: 'pptx',
  pptx: 'pptx',
  docx: 'docx',
  xlsx: 'xlsx',
  outline: 'json',
  json: 'json',
  md: 'md',
}

function detectSource(ext: string, explicit?: string): SourceKind {
  if (explicit) {
    const low = explicit.toLowerCase()
    if (low === 'whiteboard' || low === 'board') return 'whiteboard'
    if (low === 'markdown' || low === 'md') return 'markdown'
    if (low === 'pdf') return 'pdf'
    throw new CliError(
      EXIT.usage,
      `unsupported --from source kind: ${explicit}`,
      { supported: ['whiteboard', 'markdown', 'pdf'] },
      { reason: 'invalid_argument', suggestion: 'use whiteboard, markdown, or pdf' },
    )
  }
  if (ext === 'board' || ext === 'whiteboard' || ext === 'json') return 'whiteboard'
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  if (ext === 'pdf') return 'pdf'
  throw new CliError(
    EXIT.usage,
    `cannot infer pipeline source kind from extension .${ext || '(none)'}`,
    { supported: ['whiteboard (.board/.whiteboard/.json)', 'markdown (.md/.markdown)', 'pdf (.pdf)'] },
    { reason: 'unsupported', suggestion: 'pass --from whiteboard|markdown|pdf explicitly' },
  )
}

function parseIntOpt(raw: string | undefined, name: string, min: number, max: number): number | undefined {
  if (raw === undefined) return undefined
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new CliError(
      EXIT.usage,
      `--${name} must be an integer between ${min} and ${max} (got "${raw}")`,
      undefined,
      { reason: 'invalid_argument' },
    )
  }
  return n
}

function mapPipelineError(err: unknown): CliError {
  if (err instanceof CliError) return err
  if (isAbortError(err)) {
    return new CliError(EXIT.conversion, `aborted: ${err instanceof Error ? err.message : String(err)}`, {
      aborted: true,
    })
  }
  if (err instanceof PipelineError) {
    let code: (typeof EXIT)[keyof typeof EXIT] = EXIT.conversion
    let reason: ErrorReason = 'conversion_failed'
    if (err.code === 'path_traversal' || err.code === 'invalid_output_path') {
      code = EXIT.file
      reason = 'outside_allowed_roots'
    } else if (err.code === 'password_required') {
      code = EXIT.file
      reason = 'conversion_failed'
    } else if (err.code === 'invalid_json') {
      code = EXIT.usage
      reason = 'invalid_json'
    } else if (err.code === 'invalid_schema' || err.code === 'empty_input') {
      code = EXIT.usage
      reason = 'invalid_argument'
    } else if (err.code === 'input_too_large') {
      code = EXIT.file
      reason = 'resource_limit'
    }
    return new CliError(code, err.message, { pipeline_code: err.code }, { reason })
  }
  return new CliError(EXIT.conversion, err instanceof Error ? err.message : String(err))
}

function resolvePipelineOutput(
  spec: string | undefined,
  fallback: string,
  baseDir: string | undefined,
  force: boolean,
  ctx: CommandContext,
): string {
  if (spec === '') {
    throw new CliError(EXIT.usage, 'missing --out <path>', undefined, { reason: 'missing_argument' })
  }
  const raw = spec ?? fallback
  let target: string
  try {
    target = sanitizeOutputPath(raw, baseDir ?? ctx.cwd)
  } catch (err) {
    // Allow explicit paths outside cwd when no --base-dir was supplied;
    // still enforce null-byte, reserved name, and GENOFFICE_ALLOWED_ROOTS guards.
    if (!baseDir && err instanceof PipelineError && err.code === 'path_traversal') {
      target = sanitizeOutputPath(raw.startsWith('..') ? join(ctx.cwd, raw) : raw)
    } else {
      throw mapPipelineError(err)
    }
  }
  assertAllowed(target, ctx.env, 'write')
  if (!force) {
    if (existsSync(target)) {
      throw new CliError(EXIT.file, `output exists: ${target} (use --force to overwrite)`, undefined, {
        reason: 'output_exists',
        suggestion: 'pass --force to overwrite, or choose another --out',
      })
    }
  }
  return target
}

export const convertPipelineCommand: CommandDef = {
  name: 'convert-pipeline',
  summary:
    'Run cross-modal document pipelines (whiteboard→slides/docx, markdown→slides, pdf tables→xlsx) with dry-run, atomic writes, and formula neutralization.',
  usage:
    'convert-pipeline <file> --format <slides|pptx|docx|xlsx|outline|json|md> [--from <whiteboard|markdown|pdf>] [--out <path>] [--dry-run] [--force] [--title <text>] [--password <pw>] [--split-level <n>] [--max-slides <n>] [--no-neutralize-formulas] [--base-dir <dir>]',
  options: [
    {
      name: 'format',
      value: 'fmt',
      description: 'target output format: slides, pptx, docx, xlsx, outline, json, or md',
    },
    {
      name: 'from',
      value: 'kind',
      description: 'override source kind inference: whiteboard, markdown, or pdf',
    },
    { name: 'out', value: 'path', description: 'output file path (written atomically via .part temp file)' },
    { name: 'dry-run', description: 'analyze and audit without writing any output file' },
    { name: 'force', description: 'overwrite an existing output file' },
    { name: 'title', value: 'text', description: 'override generated deck or report title' },
    { name: 'password', value: 'pw', description: 'password for an encrypted PDF' },
    { name: 'split-level', value: 'n', description: 'markdown→slides: heading level split threshold (1–6, default 2)' },
    { name: 'max-slides', value: 'n', description: 'maximum slide count including cover and closing (2–60)' },
    {
      name: 'no-neutralize-formulas',
      description: 'pdf→xlsx: disable formula-injection prefix neutralization (enabled by default)',
    },
    {
      name: 'base-dir',
      value: 'dir',
      description: 'confine output path within this directory (rejects path traversal)',
    },
  ],
  async run(args: ParsedArgs, ctx: CommandContext) {
    const input = resolveInput(args.positionals[0], ctx)
    const source = detectSource(extension(input), flagString(args, 'from'))
    const rawFmt = flagString(args, 'format')?.toLowerCase()
    if (!rawFmt) {
      throw new CliError(EXIT.usage, 'missing --format <fmt>', { supported: TARGETS_BY_SOURCE[source] }, {
        reason: 'missing_argument',
        suggestion: `pass --format with one of: ${TARGETS_BY_SOURCE[source].join(', ')}`,
      })
    }
    const format = rawFmt as TargetFormat
    if (!TARGETS_BY_SOURCE[source].includes(format)) {
      throw new CliError(
        EXIT.usage,
        `unsupported pipeline route: ${source} → ${format}`,
        { supported: TARGETS_BY_SOURCE[source] },
        { reason: 'unsupported', suggestion: `pick one of: ${TARGETS_BY_SOURCE[source].join(', ')}` },
      )
    }

    const dryRun = flagBool(args, 'dry-run')
    const force = flagBool(args, 'force')
    const title = flagString(args, 'title')
    const password = flagString(args, 'password')
    const splitLevel = parseIntOpt(flagString(args, 'split-level'), 'split-level', 1, 6)
    const maxSlides = parseIntOpt(flagString(args, 'max-slides'), 'max-slides', 2, 60)
    const neutralizeFormulas = !flagBool(args, 'no-neutralize-formulas')
    const baseDir = flagString(args, 'base-dir')

    const fallbackOut = join(
      dirname(input),
      `${basename(input, extname(input))}.${EXT_BY_FORMAT[format]}`,
    )
    const output = dryRun
      ? undefined
      : resolvePipelineOutput(flagString(args, 'out'), fallbackOut, baseDir, force, ctx)

    const controller = new AbortController()
    const onSignal = () => controller.abort('received termination signal')
    process.once('SIGINT', onSignal)
    process.once('SIGTERM', onSignal)

    try {
      const bytes = readInput(input)
      let payload: Uint8Array | string | undefined
      let detail: Record<string, unknown> = { source, format, dry_run: dryRun }
      let warningTexts: string[] = []

      if (source === 'whiteboard' && (format === 'docx' || format === 'md')) {
        const res = await convertWhiteboardToDocx(Buffer.from(bytes).toString('utf8'), {
          title,
          buildDocx: !dryRun && format === 'docx',
          signal: controller.signal,
        })
        warningTexts = res.warnings
        detail = { ...detail, stats: res.stats, sections: res.outline.sections.length }
        if (!dryRun) {
          payload = format === 'md' ? res.markdown : res.docx
        }
      } else if (source === 'whiteboard') {
        const res = await convertWhiteboardToSlides(Buffer.from(bytes).toString('utf8'), {
          title,
          maxSlides,
          buildPptx: !dryRun && (format === 'slides' || format === 'pptx'),
          audit: !dryRun && (format === 'slides' || format === 'pptx'),
          signal: controller.signal,
        })
        warningTexts = res.warnings
        detail = {
          ...detail,
          stats: res.stats,
          outline_issues: res.outlineIssues,
          stage_check_issues: res.stageCheckIssues,
          audit_pages: res.audit?.length ?? 0,
        }
        if (!dryRun) {
          payload =
            format === 'outline' || format === 'json'
              ? JSON.stringify({ outline: res.outline, deckSpec: res.deckSpec, stats: res.stats, warnings: res.warnings }, null, 2) + '\n'
              : res.pptx
        }
      } else if (source === 'markdown') {
        const res = await convertMarkdownToSlides(Buffer.from(bytes).toString('utf8'), {
          title,
          splitLevel,
          maxSlides,
          buildPptx: !dryRun && (format === 'slides' || format === 'pptx'),
          audit: !dryRun && (format === 'slides' || format === 'pptx'),
          signal: controller.signal,
        })
        warningTexts = res.warnings
        detail = {
          ...detail,
          stats: res.stats,
          outline_issues: res.outlineIssues,
          stage_check_issues: res.stageCheckIssues,
          audit_issues: res.stats.auditIssuesCount,
        }
        if (!dryRun) {
          payload =
            format === 'outline' || format === 'json'
              ? JSON.stringify({ outline: res.outline, deckSpec: res.deckSpec, stats: res.stats, warnings: res.warnings }, null, 2) + '\n'
              : res.pptx
        }
      } else {
        const pdfium = await loadPdfium()
        const res = await convertPdfTablesToXlsx(bytes, {
          pdfium,
          password,
          sourceName: basename(input),
          neutralizeFormulas,
          buildXlsx: !dryRun && format === 'xlsx',
          onProgress: (page, total) => ctx.log(`page ${page}/${total}`),
          signal: controller.signal,
        })
        warningTexts = res.warnings
        detail = {
          ...detail,
          stats: res.stats,
          tables: res.tables,
        }
        if (!dryRun) {
          payload =
            format === 'json'
              ? JSON.stringify({ tables: res.tables, stats: res.stats, warnings: res.warnings }, null, 2) + '\n'
              : res.xlsx
        }
      }

      for (const message of warningTexts) {
        ctx.warn({ code: 'pipeline_warning', message })
      }

      if (dryRun || !output || payload === undefined) {
        return {
          summary: `dry-run ${source}→${format} completed for ${basename(input)}`,
          detail,
        }
      }

      atomicWriteFile(output, payload, { signal: controller.signal, baseDir })
      return {
        summary: `converted ${basename(input)} (${source}) → ${basename(output)} (${format})`,
        outputPath: output,
        detail,
      }
    } catch (err) {
      throw mapPipelineError(err)
    } finally {
      process.removeListener('SIGINT', onSignal)
      process.removeListener('SIGTERM', onSignal)
    }
  },
}
