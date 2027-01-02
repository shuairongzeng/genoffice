import type { DesktopStrings } from './desktop-strings'

/** Shipped wallpaper catalog matching tools/gen-wallpapers.mjs output manifest. */
export const BUILTIN_WALLPAPERS = [
  { id: 'brand-aurora', nameKey: 'wpNameAurora' },
  { id: 'starfield-night', nameKey: 'wpNameStarfield' },
  { id: 'warm-dusk', nameKey: 'wpNameDusk' },
  { id: 'dot-grid-dark', nameKey: 'wpNameDots' },
  { id: 'minimal-light', nameKey: 'wpNameMinimal' },
  { id: 'teal-deep', nameKey: 'wpNameTeal' },
] as const satisfies ReadonlyArray<{ id: string; nameKey: keyof DesktopStrings }>

/** Animated wallpapers: the live CSS aurora and the starfield PNG. */
export const ANIMATED_WALLPAPERS = ['default', 'builtin:starfield-night'] as const

/** Static builtin wallpapers cycled by the carousel and displayed in the gallery. */
export const STATIC_WALLPAPERS = BUILTIN_WALLPAPERS.filter(
  ({ id }) => id !== 'starfield-night',
).map(({ id }) => `builtin:${id}`)
