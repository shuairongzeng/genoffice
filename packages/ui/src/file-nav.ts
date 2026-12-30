import type { MarkdownNav } from './Markdown'

/**
 * filenav links: the shared way for AI answers to cite source files as
 * [name](filenav:///abs/path). Any app's panel can render them by spreading
 * createFileNav() into its Markdown navs; clicking one opens the file in the
 * app that owns its extension (a new tab under the shell), whatever the
 * current app is.
 *
 * A cite may also carry a text fragment — [name](filenav:///abs/path#:~:text=…)
 * names the sentence the search actually matched (issue #56: a hit has an
 * address, not just a path) — or a PDF page fragment —
 * [name](filenav:///abs/path.pdf#page=3) (#3228). Hosts that forward the target
 * to their open channel land the reader on the match or page; hosts that take
 * only the path keep today's open-at-the-top behavior.
 */

export const FILE_NAV_SCHEME = 'filenav://'

/** W3C text-fragment marker, so the deep-link grammar reads like the web's */
const TEXT_FRAGMENT_PREFIX = '#:~:text='
/** Trailing 1-based positive integer PDF page fragment */
const PAGE_FRAGMENT_RE = /#page=([1-9]\d*)$/
/** Any trailing `#page=...` fragment (including malformed values like `0`, `-1`, `NaN`, `1.5`, overflow) */
const ANY_PAGE_FRAGMENT_RE = /#page=[^#]*$/

export interface FileNavTarget {
  path: string
  /** Optional 1-based PDF page number parsed from a `#page=N` fragment */
  page?: number
  /** Optional decoded text target parsed from a `#:~:text=` fragment */
  text?: string
}

/**
 * filenav href for an absolute path, readable as filenav:///abs/path (or
 * filenav:///abs/path.pdf#page=3 / filenav:///abs/path#:~:text=…).
 * encodeURIComponent encodes everything the inline-link href grammar rejects
 * (spaces, %, #, CJK); it leaves '(' and ')' raw, so those are encoded on top —
 * the parser only accepts one level of balanced parens in an href. Slashes
 * are restored last; safe because '%' from the path is itself encoded.
 * A non-empty `string` appends a text fragment (`#:~:text=`).
 * A positive safe integer `number` appends a page fragment (`#page=N`).
 * Empty/whitespace strings and invalid pages (`0`, negative, NaN, float) are dropped.
 */
export function fileNavHref(path: string, target?: string | number): string {
  const encoded = encodeURIComponent(path)
    .replace(/%2F/g, '/')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
  if (typeof target === 'number') {
    const fragment = Number.isSafeInteger(target) && target >= 1 ? `#page=${target}` : ''
    return FILE_NAV_SCHEME + encoded + fragment
  }
  const text = target?.trim()
  if (!text) return FILE_NAV_SCHEME + encoded
  return (
    FILE_NAV_SCHEME +
    encoded +
    TEXT_FRAGMENT_PREFIX +
    encodeURIComponent(text).replace(/\(/g, '%28').replace(/\)/g, '%29')
  )
}

/**
 * Split a scheme-matching href into encoded path plus optional text/page
 * fragments; null when the href carries no path. The split checks
 * `#:~:text=` first so `#page=` inside matched text never misparses, then
 * checks a trailing `#page=N` on the path half before percent-decoding so
 * filenames containing literal `#` (encoded as `%23` or raw in hand-written
 * links like `filenav:///tmp/a#1.pdf#page=3`) survive intact.
 */
function splitFileNavHref(href: string): {
  encodedPath: string
  textFragment: string
  page?: number
} | null {
  if (!href.startsWith(FILE_NAV_SCHEME)) return null
  const rest = href.slice(FILE_NAV_SCHEME.length)
  if (!rest) return null
  const marker = rest.indexOf(TEXT_FRAGMENT_PREFIX)
  let encodedPath = marker === -1 ? rest : rest.slice(0, marker)
  const textFragment = marker === -1 ? '' : rest.slice(marker + 1)
  let page: number | undefined
  const fragMatch = PAGE_FRAGMENT_RE.exec(encodedPath)
  if (fragMatch) {
    const parsedPage = Number.parseInt(fragMatch[1]!, 10)
    if (Number.isSafeInteger(parsedPage) && parsedPage >= 1) {
      page = parsedPage
    }
    encodedPath = encodedPath.slice(0, fragMatch.index)
  } else {
    const badFragMatch = ANY_PAGE_FRAGMENT_RE.exec(encodedPath)
    if (badFragMatch) encodedPath = encodedPath.slice(0, badFragMatch.index)
  }
  if (!encodedPath) return null
  return page !== undefined
    ? { encodedPath, textFragment, page }
    : { encodedPath, textFragment }
}

/** filenav:///abs/path → /abs/path (decoded); null when the href carries no path. */
export function parseFileNavHref(href: string): string | null {
  const parts = splitFileNavHref(href)
  if (parts === null) return null
  try {
    return decodeURIComponent(parts.encodedPath)
  } catch {
    // hand-written hrefs may carry raw (unencoded) text — pass it through
    return parts.encodedPath
  }
}

/** the href's text fragment decoded, or null when it carries none */
export function parseFileNavText(href: string): string | null {
  const parts = splitFileNavHref(href)
  if (parts === null || !parts.textFragment.startsWith(TEXT_FRAGMENT_PREFIX.slice(1))) return null
  const encoded = parts.textFragment.slice(TEXT_FRAGMENT_PREFIX.length - 1)
  try {
    return decodeURIComponent(encoded)
  } catch {
    // hand-written fragments may be raw text — pass it through
    return encoded
  }
}

/** the href's validated 1-based `#page=N` fragment, or null when absent/invalid */
export function parseFileNavPage(href: string): number | null {
  const parts = splitFileNavHref(href)
  if (parts === null || parts.page === undefined) return null
  return parts.page
}

/** parse path plus optional text/page fragments into one object; null when the href carries no path */
export function parseFileNavTarget(href: string): FileNavTarget | null {
  const parts = splitFileNavHref(href)
  if (parts === null) return null
  let path: string
  try {
    path = decodeURIComponent(parts.encodedPath)
  } catch {
    path = parts.encodedPath
  }
  const target: FileNavTarget = { path }
  if (parts.page !== undefined) target.page = parts.page
  if (parts.textFragment.startsWith(TEXT_FRAGMENT_PREFIX.slice(1))) {
    const encoded = parts.textFragment.slice(TEXT_FRAGMENT_PREFIX.length - 1)
    let text: string
    try {
      text = decodeURIComponent(encoded)
    } catch {
      text = encoded
    }
    if (text.length > 0) target.text = text
  }
  return target
}

/**
 * nav entry that opens cited files through the host app's open-channel;
 * forwards text fragments as the 2nd arg (preserving existing callers) and
 * PDF `#page=N` fragments as the 3rd arg (hosts may ignore extra args).
 */
export function createFileNav(
  openPath: (path: string, text?: string, page?: number) => void,
): MarkdownNav {
  return {
    scheme: FILE_NAV_SCHEME,
    onNavigate: (href) => {
      const target = parseFileNavTarget(href)
      if (target === null) return
      if (target.page !== undefined) openPath(target.path, target.text, target.page)
      else if (target.text !== undefined) openPath(target.path, target.text)
      else openPath(target.path)
    },
  }
}
