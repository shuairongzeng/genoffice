import { useCallback, type ReactElement } from 'react'
import type { Lang } from '@genoffice/i18n'
import type { CompareOpenOptions, HomeApi, HomeTabEntry, SplitState } from '../../shared/home-api'
import type { TabSummary, TabsApi } from '../../shared/tabs-api'
import { desktopStrings } from './desktop-strings'
import { useI18n } from './locale'

declare global {
  interface Window {
    aiOfficeTabs: TabsApi
  }
}

/**
 * The workbench's embedded tab strip: the open document tabs along the top of
 * the content column. The data is the main process's to own — Home relays
 * clicks back through the workbench contract (`tabsActivate` / `tabsClose`)
 * and never edits the list itself — while the fixed leftmost item is the
 * desktop, this renderer's own surface. One of them is always "the active
 * tab": a document when one is active, the desktop otherwise.
 *
 * A tab carries its title, a dirty dot while it has unsaved changes, and a
 * close ×; a detached tab (its document lives in its own window now) stays
 * listed but dimmed, so the reader can find it and click back to it.
 */

/** a generic document glyph for a kind the icon table does not know */
function FallbackDocIcon(): ReactElement {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4 2.2h5l3.2 3.2v8.4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M8.8 2.4v3.2H12" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  )
}

function AppMenuGlyph(): ReactElement {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 4h11M2.5 8h11M2.5 12h11"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  )
}

function DesktopGlyph(): ReactElement {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="1.8"
        y="1.8"
        width="5.4"
        height="5.4"
        rx="1.4"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <rect
        x="8.8"
        y="1.8"
        width="5.4"
        height="5.4"
        rx="1.4"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <rect
        x="1.8"
        y="8.8"
        width="5.4"
        height="5.4"
        rx="1.4"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <rect
        x="8.8"
        y="8.8"
        width="5.4"
        height="5.4"
        rx="1.4"
        stroke="currentColor"
        strokeWidth="1.3"
      />
    </svg>
  )
}

// ── the per-kind tab glyphs ──────────────────────────────
// Kind badges are document identity, not chrome: each app's tile color is its
// brand the same way FileBadge colors rows, so they stay raw hex on purpose
// (CLAUDE.md's document-data carve-out) rather than theme tokens.

function DocIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 240 240" fill="none" aria-hidden="true">
      <rect width="240" height="240" rx="48" fill="#3276CD" />
      <path
        d="M183.373 72H172.927C168.749 72 165.267 74.4 164.57 78C149.946 136.8 150.642 135 149.946 139.8C149.946 139.2 149.946 138.6 149.249 137.4C148.553 134.4 149.946 137.4 133.232 78C131.839 74.4 129.053 72 124.875 72H115.822C111.643 72 108.161 76.8 107.465 78C90.7509 137.4 90.7509 135.6 90.0544 139.8V137.4C89.358 134.4 80.3047 93.6 76.8227 78C75.4299 74.4 72.6442 72 68.4658 72H56.6268C51.0556 72 46.8771 76.8 48.2699 81C53.8412 100.8 67.073 147 71.2514 162.6C72.6442 166.2 76.1263 168 79.6083 168H97.0185C101.197 168 104.679 166.2 105.375 162.6L117.911 120L120 114L122.089 120C122.089 120 130.446 150 134.625 162.6C135.321 165.6 138.803 168 142.285 168H159.695C163.177 168 166.659 166.2 168.052 162.6C181.98 113.4 188.944 91.2 191.73 81C193.123 76.8 188.944 72 183.373 72Z"
        fill="#fff"
      />
    </svg>
  )
}

function SheetIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 240 240" fill="none" aria-hidden="true">
      <rect width="240" height="240" rx="48" fill="#4FA16B" />
      <path
        d="M96.3863 61.8047C98.5543 61.8052 100.377 63.1591 101.332 65.1562L101.367 65.2148C114.487 90.1591 110.279 82.597 118.664 100.758L120.445 104.637L121.98 100.641C125.532 91.3552 127.882 85.7897 138.621 65.2031L137.031 64.373L138.632 65.2031L138.656 65.1562C139.61 63.1599 141.434 61.8064 143.601 61.8047H160.933C164.595 61.8047 167.33 65.8991 165.75 69.5977L165.375 70.3242L165.339 70.3828C160.568 79.1142 153.7 91.1365 148.019 101.062C145.182 106.02 142.633 110.459 140.8 113.695C139.885 115.311 139.148 116.643 138.632 117.586C138.378 118.052 138.169 118.436 138.023 118.723C137.951 118.864 137.877 119.002 137.824 119.121C137.799 119.178 137.772 119.259 137.742 119.344C137.727 119.386 137.704 119.452 137.683 119.531C137.669 119.588 137.625 119.77 137.625 120V120.469L137.859 120.879L165.351 169.629L165.375 169.676C167.682 173.542 164.837 178.195 160.933 178.195H143.601C141.455 178.194 139.917 177.443 139.007 176.086L138.656 175.477L138.621 175.418L131.425 161.473C126.778 152.195 128.26 153.91 121.945 139.289L120.316 135.504L118.652 139.277C115.953 145.392 114.95 148.635 109.089 160.395L101.367 175.406L101.332 175.477C100.498 177.217 98.8376 178.195 96.3863 178.195H79.6519C75.0237 178.195 72.3782 173.434 74.6246 169.676L74.6363 169.629L102.14 120.879L102.632 120L102.14 119.121L74.6832 70.4648C73.747 68.4964 73.8839 66.2974 74.8003 64.6172C75.6999 62.9712 77.3618 61.8048 79.6519 61.8047H96.3863Z"
        fill="#fff"
      />
    </svg>
  )
}

function PdfIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 240 240" fill="none" aria-hidden="true">
      <rect width="240" height="240" rx="48" fill="#EF4444" />
      <path
        d="M102.719 63.0153C105.738 52.1477 126.265 50.9398 128.68 66.6374C131.699 75.6938 127.472 90.7878 125.661 100.448C130.491 113.127 137.133 122.183 147.397 128.22C158.264 127.013 179.395 125.202 186.641 132.447C192.678 138.485 191.471 155.389 175.774 155.389C166.717 155.389 153.434 151.767 141.963 145.126C129.284 147.541 114.19 152.974 100.907 157.804C70.7196 209.727 53.2104 186.181 55.0216 176.521C57.4366 164.446 73.7385 154.786 85.8136 148.749C91.8511 137.277 100.907 117.957 106.944 103.466C102.718 86.5617 100.304 72.6754 102.719 63.0153ZM85.2149 158.437C81.5921 161.456 70.1214 171.117 67.1026 179.569C67.1026 179.569 73.7436 176.55 85.2149 158.437ZM116.605 113.718C112.378 124.586 107.548 136.662 101.511 146.925C111.171 142.699 122.039 137.869 134.718 134.85C127.473 130.02 121.435 122.775 116.605 113.718ZM180.613 143.932C183.028 142.121 179.406 137.291 158.275 139.102C177.595 147.555 180.613 143.932 180.613 143.932ZM116.013 64.2419C114.805 64.2436 114.806 80.5436 117.221 88.9958C120.239 83.5616 120.843 64.2421 116.013 64.2419Z"
        fill="#fff"
      />
    </svg>
  )
}

function HelpIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 240 240" fill="none" aria-hidden="true">
      <rect width="240" height="240" rx="48" fill="#7C5CE0" />
      <path
        d="M120 176c-6.6 0-12-5.2-12-11.6 0-6.5 5.4-11.7 12-11.7s12 5.2 12 11.7c0 6.4-5.4 11.6-12 11.6zm-9.6-34.9c0-16.2 19.2-19.1 19.2-30.4 0-5.6-4.4-9.3-10.6-9.3-6.5 0-11 3.4-13.3 8.7-1.5 3.5-5.1 5.4-8.9 4.6l-8.7-1.8c-4.7-1-7.6-5.7-6.2-10.2C86.5 88.7 99.6 79 119.6 79c20.7 0 34.3 12.3 34.3 29.6 0 23.7-24.4 26.6-24.4 39.4 0 2.5-2.1 4.4-4.7 4.4h-10.1c-2.6 0-4.7-1.9-4.7-4.4z"
        fill="#fff"
      />
    </svg>
  )
}

function HomeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M9.06163 4.82633L3.23911 9.92134C2.7398 10.3583 3.07458 11.1343 3.76238 11.1343C4.18259 11.1343 4.52324 11.4489 4.52324 11.8371V15.0806C4.52324 17.871 4.52324 19.2662 5.46176 20.1331C6.40029 21 7.91082 21 10.9319 21H13.0681C16.0892 21 17.5997 21 18.5382 20.1331C19.4768 19.2662 19.4768 17.871 19.4768 15.0806V11.8371C19.4768 11.4489 20.2376 11.1343 20.2376 11.1343C20.9254 11.1343 21.2602 10.3583 20.7609 9.92134L14.9383 4.82633C13.5469 3.60878 12.8512 3 12 3C11.1488 3 10.4531 3.60878 9.06163 4.82633Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M12 16.0011H12.0105"
        stroke="currentColor"
        strokeWidth="2.57143"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function SlideIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 240 240" fill="none" aria-hidden="true">
      <rect width="240" height="240" rx="48" fill="#D33922" />
      <path
        d="M130.5 72C152.5 72 167 87.75 167 109.898C167 154.195 122.5 147.797 111 147.797V175.852C111 179.297 108.5 181.758 105 181.758H90C86.5 181.758 84 179.297 84 175.852V77.9062C84 74.4609 86.5 72 90 72H130.5ZM111 124.664H124.5C129 124.664 132.5 123.188 135 120.727C140 114.82 140 104.484 135.5 99.0703C133 96.1172 129.5 95.1328 125 95.1328H111V124.664Z"
        fill="#fff"
      />
    </svg>
  )
}

/* same artwork as the home screen's file-md.svg asset */
function MarkdownIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 240 240" fill="none" aria-hidden="true">
      <rect width="240" height="240" rx="48" fill="#8B5CF6" />
      <path
        d="M36.4103 164L44.1723 164C47.2768 164 49.8641 161.8 50.382 158.5C61.2484 104.6 60.7313 106.25 61.2484 101.85C61.2484 102.4 62 98.9167 63.5 101.85C64.5 105.792 61.2484 92.1333 73.6679 146.583C74.7029 149.883 76.7731 152.083 79.8776 152.083L86.6045 152.083C89.7097 152.083 92.297 149.883 92.8142 146.583C103.693 98.8889 103.329 99.9343 104.415 100.62C104.569 100.717 104.752 100.807 105 100.75L105.752 104.05C106.269 106.8 112.996 144.2 115.583 158.5C116.618 161.8 118.688 164 121.793 164L130.59 164C134.729 164 137.834 159.6 136.799 155.75C132.66 137.6 122.828 95.25 119.723 80.95C118.688 77.65 116.101 76 113.513 76L100.576 76C97.4717 76 94.8843 77.65 94.3672 80.95L85.0522 120L83.5 125.5L81.9477 120C81.9477 120 75.738 92.5 72.6328 80.95C72.1156 78.2 69.5283 76 66.941 76L54.0044 76C51.7411 76 49.478 77.65 48.4429 80.95C38.1015 126.05 32.9269 146.4 30.8567 155.75C29.8215 159.6 32.9269 164 36.4103 164Z"
        fill="#fff"
      />
      <path
        d="M168 82C168 78.6863 170.686 76 174 76H184C187.314 76 190 78.6863 190 82V142H168V82Z"
        fill="#fff"
      />
      <path
        d="M175.248 162.741C177.239 165.001 180.761 165.001 182.752 162.741L208.684 133.305C211.528 130.076 209.236 125 204.932 125H153.068C148.765 125 146.472 130.076 149.316 133.305L175.248 162.741Z"
        fill="#fff"
      />
    </svg>
  )
}

function WhiteboardIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 240 240" fill="none" aria-hidden="true">
      <rect width="240" height="240" rx="48" fill="#238CFD" />
      <rect x="48" y="56" width="144" height="108" rx="16" stroke="#fff" strokeWidth="14" />
      <path
        d="M90 192l15-28m45 28-15-28M82 92h34v34H82zm58 46 28-36"
        stroke="#fff"
        strokeWidth="13"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function HtmlIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 240 240" fill="none" aria-hidden="true">
      <rect width="240" height="240" rx="48" fill="#0FA3A3" />
      <path
        d="M92 72L44 120L92 168M148 72L196 120L148 168"
        stroke="#fff"
        strokeWidth="20"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function BrowserIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 240 240" fill="none" aria-hidden="true">
      <rect width="240" height="240" rx="48" fill="#0284C7" />
      <circle cx="120" cy="120" r="62" stroke="#fff" strokeWidth="14" />
      <ellipse cx="120" cy="120" rx="26" ry="62" stroke="#fff" strokeWidth="14" />
      <path d="M58 96h124M58 144h124" stroke="#fff" strokeWidth="14" />
    </svg>
  )
}

function MediaIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 240 240" fill="none" aria-hidden="true">
      <rect width="240" height="240" rx="48" fill="#059669" />
      <rect x="46" y="58" width="148" height="124" rx="18" stroke="#fff" strokeWidth="14" />
      <circle cx="88" cy="100" r="14" fill="#fff" />
      <path
        d="M62 162l38-40 26 26 20-20 34 34"
        stroke="#fff"
        strokeWidth="14"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function CompareIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 240 240" fill="none" aria-hidden="true">
      <rect width="240" height="240" rx="48" fill="#4F46E5" />
      <rect x="42" y="56" width="66" height="128" rx="12" stroke="#fff" strokeWidth="13" />
      <rect x="132" y="56" width="66" height="128" rx="12" stroke="#fff" strokeWidth="13" />
      <path
        d="M60 98h30M60 124h24M60 150h30M150 98h30M150 124h30M165 109v30"
        stroke="#fff"
        strokeWidth="12"
        strokeLinecap="round"
      />
    </svg>
  )
}

function TerminalTabIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 240 240" fill="none" aria-hidden="true">
      <rect width="240" height="240" rx="48" fill="#0F766E" />
      <path
        d="M66 86L108 120L66 154M122 154H174"
        stroke="#fff"
        strokeWidth="20"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function SplitActionGlyph(): ReactElement {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="1.75"
        y="2.5"
        width="12.5"
        height="11"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <path d="M8 2.5v11" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9.3" y="4" width="3.4" height="8" rx="0.8" fill="currentColor" fillOpacity="0.22" />
    </svg>
  )
}

function SyncScrollGlyph(): ReactElement {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M5 3.2v9.6M5 3.2 3.3 5M5 3.2 6.7 5M5 12.8 3.3 11M5 12.8 6.7 11"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M11 3.2v9.6M11 3.2 9.3 5M11 3.2 12.7 5M11 12.8 9.3 11M11 12.8 12.7 11"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function SwapPanesGlyph(): ReactElement {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 5.5h11m0 0L11 3m2.5 2.5L11 8M13.5 10.5h-11m0 0L5 8m-2.5 2.5L5 13"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function CompareActionGlyph(): ReactElement {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="1.8"
        y="2.6"
        width="5.2"
        height="10.8"
        rx="1.2"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <rect
        x="9"
        y="2.6"
        width="5.2"
        height="10.8"
        rx="1.2"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d="M3.4 6.5h2M10.6 6.5h2M11.6 5.5v2M3.4 9.5h2M10.6 9.5h2"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  )
}

function TerminalActionGlyph(): ReactElement {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="1.75"
        y="2.5"
        width="12.5"
        height="11"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <path
        d="M4.6 6.2 7 8.2 4.6 10.2M8.4 10.2h3"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function readUiScale(): number {
  const rawScale = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue('--ui-scale'),
  )
  return Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1
}

/**
 * Derive initial left/right document refs when launching Compare from the
 * tab strip or topbar overlay.
 */
export function buildCompareOpenOptions(
  tabs: readonly HomeTabEntry[],
  activeId: string | null,
  split: SplitState | null,
): CompareOpenOptions {
  if (split && !split.suspended) {
    return {
      left: { kind: 'tab', tabId: split.leftTabId },
      right: { kind: 'tab', tabId: split.rightTabId },
    }
  }
  const eligible = tabs.filter(
    (tab) =>
      tab.kind !== 'home' &&
      tab.kind !== 'compare' &&
      tab.kind !== 'help' &&
      tab.kind !== 'terminal' &&
      !tab.detached,
  )
  if (eligible.length < 2) return {}
  const activeTab = eligible.find((tab) => tab.id === activeId || tab.active) ?? eligible[0]!
  const otherTab = eligible.find((tab) => tab.id !== activeTab.id)
  if (!otherTab) return {}
  return {
    left: { kind: 'tab', tabId: activeTab.id },
    right: { kind: 'tab', tabId: otherTab.id },
  }
}

/**
 * Shared split-view and document-compare action handlers for both Home and
 * the auto-hide floating topbar view.
 */
export function useSplitCompareActions(
  tabs: readonly HomeTabEntry[],
  activeId: string | null,
  split: SplitState | null,
) {
  const splitActive = Boolean(split && !split.suspended)
  const syncScroll = Boolean(split?.syncScroll)

  const onSplitToggle = useCallback(() => {
    const api = window.aiOffice as Partial<HomeApi> | undefined
    if (splitActive) {
      void api?.splitClose?.().catch(() => undefined)
    } else {
      void api?.splitOpen?.().catch(() => undefined)
    }
  }, [splitActive])

  const onSplitSwap = useCallback(() => {
    const api = window.aiOffice as Partial<HomeApi> | undefined
    void api?.splitSwap?.().catch(() => undefined)
  }, [])

  const onSplitSyncToggle = useCallback(() => {
    const api = window.aiOffice as Partial<HomeApi> | undefined
    void api?.splitSetSyncScroll?.(!syncScroll).catch(() => undefined)
  }, [syncScroll])

  const onOpenCompare = useCallback(() => {
    const api = window.aiOffice as Partial<HomeApi> | undefined
    const opts = buildCompareOpenOptions(tabs, activeId, split)
    void api?.compareOpen?.(opts).catch(() => undefined)
  }, [tabs, activeId, split])

  return {
    onSplitToggle,
    onSplitSwap,
    onSplitSyncToggle,
    onOpenCompare,
  }
}

/** the per-kind tab glyph, keyed the way the strip's entries are */
export const KIND_ICON: Record<TabSummary['kind'], ReactElement> = {
  home: <HomeIcon />,
  docs: <DocIcon />,
  sheets: <SheetIcon />,
  slides: <SlideIcon />,
  pdf: <PdfIcon />,
  markdown: <MarkdownIcon />,
  html: <HtmlIcon />,
  whiteboard: <WhiteboardIcon />,
  media: <MediaIcon />,
  browser: <BrowserIcon />,
  help: <HelpIcon />,
  compare: <CompareIcon />,
  terminal: <TerminalTabIcon />,
}

export interface HomeTabsProps {
  lang: Lang
  /** the open document tabs, straight from the workbench contract */
  tabs: readonly HomeTabEntry[]
  /** true while no document tab is active — the desktop item's active state */
  desktopActive: boolean
  /** the desktop item: switch Home to the desktop and raise the home tab */
  onShowDesktop: () => void
  onActivate: (id: string) => void
  onClose: (id: string) => void
  split?: SplitState | null
  onSplitToggle?: () => void
  onSplitSwap?: () => void
  onSplitSyncToggle?: () => void
  onOpenCompare?: () => void
  terminalOpen?: boolean
  onToggleTerminal?: () => void
  onPointerEnter?: () => void
  onPointerLeave?: () => void
}

export function HomeTabs({
  lang,
  tabs,
  desktopActive,
  onShowDesktop,
  onActivate,
  onClose,
  split,
  onSplitToggle,
  onSplitSwap,
  onSplitSyncToggle,
  onOpenCompare,
  terminalOpen,
  onToggleTerminal,
  onPointerEnter,
  onPointerLeave,
}: HomeTabsProps): ReactElement {
  const { t } = useI18n()
  const showAppMenu =
    typeof navigator !== 'undefined' && !navigator.platform.toLowerCase().includes('mac')
  const splitActive = Boolean(split && !split.suspended)
  const splittableCount = tabs.filter((tab) => tab.kind !== 'home' && !tab.detached).length
  const canToggleSplit = splitActive || splittableCount >= 2
  const splitTooltip = !canToggleSplit
    ? t('splitNeedTwoTabs')
    : splitActive
      ? t('splitClose')
      : t('splitOpen')
  const hasTabsOrSplit = tabs.length > 0 || splitActive
  const showActions =
    (hasTabsOrSplit || Boolean(onToggleTerminal)) &&
    (Boolean(onSplitToggle) || splitActive || Boolean(onOpenCompare) || Boolean(onToggleTerminal))

  return (
    <div
      className="work-tabs"
      role="tablist"
      aria-label={t('workTabsAria')}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {showAppMenu && (
        <button
          type="button"
          className="work-tabs-menu-btn"
          aria-label={t('appMenu')}
          title={t('appMenu')}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            const scale = readUiScale()
            void window.aiOfficeTabs?.showAppMenu?.(
              Math.round(rect.left * scale),
              Math.round(rect.bottom * scale),
            )
          }}
        >
          <AppMenuGlyph />
        </button>
      )}
      <div
        className="work-tabs-scroll"
        onWheel={(e) => {
          if (e.deltaY !== 0 && e.currentTarget.scrollWidth > e.currentTarget.clientWidth) {
            e.currentTarget.scrollLeft += e.deltaY
          }
        }}
      >
        <div className={`work-tab work-tab-desktop${desktopActive ? ' active' : ''}`}>
          <button
            type="button"
            className="work-tab-main"
            role="tab"
            aria-selected={desktopActive}
            title={desktopStrings(lang).navDesktop}
            onClick={onShowDesktop}
          >
            <span className="work-tab-icon" aria-hidden="true">
              <DesktopGlyph />
            </span>
            <span className="work-tab-title">{desktopStrings(lang).navDesktop}</span>
          </button>
        </div>
        {tabs.map((tab) => {
          const splitSide =
            split && !split.suspended
              ? tab.id === split.leftTabId
                ? 'left'
                : tab.id === split.rightTabId
                  ? 'right'
                  : null
              : null
          return (
            <div
              key={tab.id}
              className={`work-tab${tab.active ? ' active' : ''}${tab.detached ? ' detached' : ''}${splitSide ? ' in-split' : ''}`}
              data-split-pane={splitSide ?? undefined}
              onContextMenu={(e) => {
                e.preventDefault()
                const scale = readUiScale()
                void window.aiOfficeTabs?.showTabMenu?.(
                  tab.id,
                  Math.round(e.clientX * scale),
                  Math.round(e.clientY * scale),
                )
              }}
            >
              <button
                type="button"
                className="work-tab-main"
                role="tab"
                aria-selected={tab.active}
                title={tab.detached ? `${tab.title} (${t('workTabDetached')})` : tab.title}
                onClick={() => onActivate(tab.id)}
              >
                <span className="work-tab-icon" aria-hidden="true">
                  {/* a browser tab shows the live page favicon once the page has one */}
                  {tab.faviconUrl ? (
                    <img className="work-tab-favicon" src={tab.faviconUrl} alt="" />
                  ) : (
                    (KIND_ICON[tab.kind] ?? <FallbackDocIcon />)
                  )}
                </span>
                <span className="work-tab-title">{tab.title}</span>
                {splitSide && (
                  <span className="work-tab-pane-badge">
                    {t(splitSide === 'left' ? 'splitPaneLeft' : 'splitPaneRight')}
                  </span>
                )}
                {tab.dirty && (
                  <span className="work-tab-dirty" title={t('workTabDirty')} aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                className="work-tab-close"
                aria-label={t('closeTab')}
                title={t('closeTab')}
                onClick={() => onClose(tab.id)}
              >
                ×
              </button>
            </div>
          )
        })}
      </div>
      {showActions && (
        <div className="work-tabs-actions">
          {hasTabsOrSplit && onSplitToggle && (
            <button
              type="button"
              className={`work-tabs-action-btn${splitActive ? ' is-active' : ''}`}
              data-testid="split-toggle-btn"
              disabled={!canToggleSplit}
              aria-pressed={splitActive}
              aria-label={splitTooltip}
              title={splitTooltip}
              onClick={onSplitToggle}
            >
              <SplitActionGlyph />
            </button>
          )}
          {splitActive && (
            <>
              <button
                type="button"
                className={`work-tabs-action-btn${split?.syncScroll ? ' is-active' : ''}`}
                data-testid="split-sync-btn"
                aria-pressed={Boolean(split?.syncScroll)}
                aria-label={t('splitSyncScroll')}
                title={split?.syncScroll ? t('splitSyncScrollOn') : t('splitSyncScrollOff')}
                onClick={() => onSplitSyncToggle?.()}
              >
                <SyncScrollGlyph />
              </button>
              <button
                type="button"
                className="work-tabs-action-btn"
                data-testid="split-swap-btn"
                aria-label={t('splitSwap')}
                title={t('splitSwap')}
                onClick={() => onSplitSwap?.()}
              >
                <SwapPanesGlyph />
              </button>
            </>
          )}
          {hasTabsOrSplit && onOpenCompare && (
            <button
              type="button"
              className="work-tabs-action-btn"
              data-testid="compare-open-btn"
              aria-label={t('compareOpen')}
              title={t('compareOpen')}
              onClick={onOpenCompare}
            >
              <CompareActionGlyph />
            </button>
          )}
          {onToggleTerminal && (
            <button
              type="button"
              className={`work-tabs-action-btn${terminalOpen ? ' is-active' : ''}`}
              data-testid="terminal-drawer-toggle-btn"
              aria-pressed={Boolean(terminalOpen)}
              aria-label={t('termToggleDrawer')}
              title={t('termToggleDrawer')}
              onClick={onToggleTerminal}
            >
              <TerminalActionGlyph />
            </button>
          )}
        </div>
      )}
    </div>
  )
}
