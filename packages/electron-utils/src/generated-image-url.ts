/// Pure URL helpers shared between the main-process generated-image store,
/// the renderer protocol handler, and renderer previews. Kept free of Node and
/// Electron imports so renderers can bundle it directly.

/** UUID-shaped filenames emitted by storeGeneratedImage. */
export const GENERATED_IMAGE_FILE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|gif|webp)$/

/** Same-origin prefix served from GENERATED_IMAGE_DIR under genoffice-app://. */
export const GENERATED_IMAGE_URL_PREFIX = '/generated-images/'

/**
 * Rewrite a file:// URL pointing into the generated-image store to the
 * renderer's own origin; unrelated URLs are returned unchanged.
 */
export function generatedImageDisplayUrl(url: string): string {
  if (!url.startsWith('file:')) return url
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return url
  }
  const marker = '/genoffice-ai-images/'
  const pathname = parsed.pathname.replace(/\\/g, '/')
  const at = pathname.lastIndexOf(marker)
  if (at < 0) return url
  const name = pathname.slice(at + marker.length)
  return GENERATED_IMAGE_FILE_RE.test(name) ? `${GENERATED_IMAGE_URL_PREFIX}${name}` : url
}
