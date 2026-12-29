import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Every extension the suite opens; also the contract the packaged file
 *  associations must advertise (tests/file-associations.test.ts), so a file
 *  the app accepts is one the OS can send it. */
export const LAUNCHABLE_EXTS = [
  'docx',
  'doc',
  'dot',
  'odt',
  'ott',
  'hwpx',
  'hwp',
  'xlsx',
  'xlsm',
  'xls',
  'csv',
  'tsv',
  'ods',
  'ots',
  'pptx',
  'ppt',
  'odp',
  'otp',
  'pdf',
  'md',
  'markdown',
  'txt',
  'json',
  'log',
  'yaml',
  'yml',
  'xml',
  'ini',
  'toml',
  'py',
  'ts',
  'tsx',
  'js',
  'jsx',
  'css',
  'sql',
  'sh',
  'bat',
  'html',
  'htm',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'svg',
  'bmp',
  'ico',
  'avif',
  'mp3',
  'wav',
  'm4a',
  'aac',
  'ogg',
  'flac',
  'opus',
  'mp4',
  'webm',
  'mov',
  'm4v',
  'mkv',
] as const

const SUPPORTED_LAUNCH_RE = new RegExp(`\\.(${LAUNCHABLE_EXTS.join('|')})$`, 'i')
const UNSUPPORTED_LAUNCH_RE = /\.(rtf|pps|xlsb|pages|key|numbers)$/i

interface LaunchPayload {
  launchPaths?: unknown
  launchPath?: unknown
}

function payloadLaunchPaths(additionalData: unknown): string[] {
  if (!additionalData || typeof additionalData !== 'object') return []
  const data = additionalData as LaunchPayload
  const paths = Array.isArray(data.launchPaths)
    ? data.launchPaths.filter((path): path is string => typeof path === 'string' && path.length > 0)
    : []
  if (typeof data.launchPath === 'string' && data.launchPath.length > 0) paths.push(data.launchPath)
  return paths
}

/** A desktop entry with %U hands files over as file:// URLs instead of paths. */
function launchArgPath(arg: string): string {
  if (!/^file:\/\//i.test(arg)) return arg
  try {
    const converted = fileURLToPath(arg)
    // Reject decoded paths containing NUL bytes so malformed URLs cannot slip through.
    return converted.includes('\0') ? '' : converted
  } catch {
    return ''
  }
}

export function collectLaunchPaths(
  argv: readonly string[],
  additionalData?: unknown,
  exists: (path: string) => boolean = existsSync,
): string[] {
  const args = argv.map(launchArgPath).filter((path) => path.length > 0)
  const supported = args.filter((path) => SUPPORTED_LAUNCH_RE.test(path) && exists(path))
  const payload = payloadLaunchPaths(additionalData)
    .map(launchArgPath)
    .filter((path) => path.length > 0)
  const fallback =
    supported.length === 0 && payload.length === 0
      ? args.find((path) => UNSUPPORTED_LAUNCH_RE.test(path) && exists(path))
      : undefined
  return [...new Set([...supported, ...payload, ...(fallback ? [fallback] : [])])]
}
