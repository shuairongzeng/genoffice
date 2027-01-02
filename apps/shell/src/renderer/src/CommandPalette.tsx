import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import type { Lang } from '@genoffice/i18n'
import type { HomeApi, RecentEntry, TodoItem, UserSkillEntry } from '../../shared/home-api'
import type { InstalledPlugin } from '../../shared/found-skill'
import { FileBadge } from './file-badge'
import type { SettingsTarget } from './SettingsModal'
import { COMMAND_PALETTE_STRINGS, type CommandPaletteStrings } from './command-palette-strings'
import { highlightSegments, parsePaletteQuery } from './command-palette-ranker'
import {
  defaultPaletteProviders,
  mergePaletteRows,
  RECENT_LOAD_LIMIT,
  STARRED_LOAD_LIMIT,
  type GroupId,
  type PaletteContext,
  type PaletteProvider,
  type PaletteRow,
} from './palette-providers'
import './command-palette.css'

// Re-export helpers so existing imports and tests keep working against this module.
export { folderOf, scoreMatch } from './palette-providers'

const noopAskAi = (_query: string): void => {}
const noopSettings = (_target: SettingsTarget): void => {}

/**
 * The Ctrl/Cmd+K Spotlight launcher across GenOffice Shell.
 *
 * Features:
 * - Pure fuzzy + prefix + recency + typo-tolerance + Pinyin-safe/CJK ranking
 * - `> ` prefix routes directly to AI Butler
 * - Unified sources: Suite apps (incl. Whiteboard & Terminal), open tabs,
 *   starred & recent files, desktop todos, file index, KB quick search,
 *   built-in workflows, skills, editor commands, settings, help, plugins,
 *   and Ask AI Butler fallback
 * - Accessibility & safety guards: smooth focus trap, focus restoration on close,
 *   listbox/combobox ARIA roles, live announcement, IME composition guard,
 *   `defaultPrevented` respect, double-Enter launch idempotency, stale async drop
 */
export function CommandPalette({
  lang,
  onClose,
  onAskAi = noopAskAi,
  onAskButler,
  onOpenSettings = noopSettings,
  onOpenTerminal,
  onOpenWorkflow,
  providers,
  scope,
}: {
  readonly lang: Lang
  readonly onClose: () => void
  /** fallback Ask AI handler (Home routes it into the Ask panel) */
  readonly onAskAi?: (query: string) => void
  /** direct AI Butler handler (used by `> ` prefix and Ask AI Butler fallback) */
  readonly onAskButler?: (query: string) => void
  /** settings rows open the host's settings modal on their section */
  readonly onOpenSettings?: (target: SettingsTarget) => void
  /** open/toggle the terminal drawer from the palette */
  readonly onOpenTerminal?: () => void
  /** launch/open a built-in workflow recipe */
  readonly onOpenWorkflow?: (workflowId: string) => void
  /** test seam: custom provider registry */
  readonly providers?: readonly PaletteProvider[]
  /** 'files': quick-open scope (Ctrl/Cmd+P) */
  readonly scope?: 'files'
}) {
  const strings = COMMAND_PALETTE_STRINGS[lang]
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [recentsList, setRecentsList] = useState<readonly RecentEntry[] | null>(null)
  const [starredList, setStarredList] = useState<readonly RecentEntry[] | null>(null)
  const [todosList, setTodosList] = useState<readonly TodoItem[] | null>(null)
  const [skills, setSkills] = useState<readonly UserSkillEntry[] | null>(null)
  const [plugins, setPlugins] = useState<readonly InstalledPlugin[] | null>(null)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const composingRef = useRef(false)
  const launchedRef = useRef(false)
  const closingRef = useRef(false)

  const parsedQuery = useMemo(() => parsePaletteQuery(query), [query])
  const isButlerMode = parsedQuery.mode === 'butler'

  const closeOnce = useCallback(() => {
    if (closingRef.current) return
    closingRef.current = true
    onClose()
  }, [onClose])

  // Capture prior focus on mount, focus search input, and restore focus on close.
  useEffect(() => {
    const activeEl = document.activeElement
    if (activeEl instanceof HTMLElement && activeEl !== document.body) {
      previousFocusRef.current = activeEl
    }
    inputRef.current?.focus()

    let alive = true
    const load = <T,>(request: Promise<T> | undefined, fallback: T, set: (value: T) => void) => {
      if (!request) {
        set(fallback)
        return
      }
      request.then(
        (value) => {
          if (alive) set(value)
        },
        () => {
          if (alive) set(fallback)
        },
      )
    }
    const api: HomeApi | undefined = window.aiOffice
    // Skip redundant setState when an older preload omits optional list APIs so
    // mount never triggers an extra async provider pass.
    if (api?.recents) {
      load(api.recents({ limit: RECENT_LOAD_LIMIT }).then((page) => page.entries), [], setRecentsList)
    }
    if (api?.starred) {
      load(api.starred({ limit: STARRED_LOAD_LIMIT }).then((page) => page.entries), [], setStarredList)
    }
    if (api?.todosList) {
      load(api.todosList(), [], setTodosList)
    }
    if (api?.skillsList) {
      load(api.skillsList(), [], setSkills)
    }
    if (api?.pluginsList) {
      load(api.pluginsList(), [], setPlugins)
    }

    return () => {
      alive = false
      const prev = previousFocusRef.current
      if (prev && prev.isConnected && typeof prev.focus === 'function') {
        const current = document.activeElement
        // Restore only if focus is still inside the unmounting dialog or fell back to body.
        if (!current || current === document.body || dialogRef.current?.contains(current)) {
          try {
            prev.focus({ preventScroll: true })
          } catch {
            prev.focus()
          }
        }
      }
    }
  }, [])

  const toggleTodo = useCallback(
    (todoId: string) => {
      const current = todosList ?? []
      const next = current.map((item) =>
        item.id === todoId ? { ...item, done: !item.done } : item,
      )
      setTodosList(next)
      void (window.aiOffice as Partial<HomeApi> | undefined)
        ?.todosSave?.(next)
        ?.catch(() => undefined)
    },
    [todosList],
  )

  const providerList = useMemo(
    () =>
      (providers ?? defaultPaletteProviders()).filter((p) =>
        scope ? p.fileQuickOpen === true : true,
      ),
    [providers, scope],
  )
  const [rows, setRows] = useState<PaletteRow[]>([])
  const [providerTick, setProviderTick] = useState(0)
  const querySeqRef = useRef(0)
  const asyncLandedRef = useRef(new Map<string, { query: string; rows: PaletteRow[] }>())

  useEffect(() => {
    const offs = providerList.map((p) => p.subscribe?.(() => setProviderTick((n) => n + 1)))
    return () => {
      for (const off of offs) off?.()
      for (const p of providerList) p.dispose?.()
    }
  }, [providerList])

  useEffect(() => {
    let alive = true
    const seq = ++querySeqRef.current
    const ctx: PaletteContext = {
      strings,
      lang,
      recents: recentsList,
      starred: starredList,
      todos: todosList,
      skills,
      plugins,
      queryMode: parsedQuery.mode,
      onAskAi,
      onAskButler,
      onToggleTodo: toggleTodo,
      onOpenWorkflow,
      onOpenTerminal,
      openSettings: onOpenSettings,
    }
    const parts: { priority: number; rows: PaletteRow[] }[] = []
    const publish = () => {
      if (alive && querySeqRef.current === seq) setRows(mergePaletteRows(parts))
    }
    const cacheKey = `${parsedQuery.mode}:${parsedQuery.text}`
    // In AI Butler mode (`> ` prefix), hide unrelated file/settings/tab providers
    // so the user gets a focused direct-delegation surface.
    const activeProviders =
      parsedQuery.mode === 'butler'
        ? providerList.filter((p) => p.id === 'butler')
        : providerList
    for (const provider of activeProviders) {
      let out: PaletteRow[] | Promise<PaletteRow[]>
      try {
        out = provider.getRows(query, ctx)
      } catch {
        continue
      }
      if (Array.isArray(out)) {
        parts.push({ priority: provider.priority, rows: out })
        continue
      }
      const landed = asyncLandedRef.current.get(provider.id)
      const part = {
        priority: provider.priority,
        rows: landed?.query === cacheKey ? landed.rows : [],
      }
      parts.push(part)
      void Promise.resolve(out).then(
        (resolved) => {
          if (querySeqRef.current === seq) {
            asyncLandedRef.current.set(provider.id, { query: cacheKey, rows: resolved })
          }
          part.rows = resolved
          publish()
        },
        () => undefined,
      )
    }
    publish()
    return () => {
      alive = false
    }
  }, [
    providerList,
    strings,
    lang,
    query,
    parsedQuery.mode,
    parsedQuery.text,
    recentsList,
    starredList,
    todosList,
    skills,
    plugins,
    onAskAi,
    onAskButler,
    onOpenWorkflow,
    onOpenTerminal,
    onOpenSettings,
    toggleTodo,
    providerTick,
  ])

  useEffect(() => {
    setActive(0)
  }, [rows])

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-idx='${active}']`)
    if (el instanceof HTMLElement && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' })
    }
  }, [active])

  const runRow = (row: PaletteRow) => {
    // Idempotency guard: prevent double-Enter or click+Enter from launching twice.
    if (launchedRef.current || closingRef.current) return
    launchedRef.current = true
    try {
      row.run()
    } finally {
      closeOnce()
    }
  }

  const isImeComposing = (event: ReactKeyboardEvent<HTMLElement>): boolean => {
    const native = event.nativeEvent as KeyboardEvent | undefined
    return Boolean(
      composingRef.current ||
        native?.isComposing ||
        native?.keyCode === 229,
    )
  }

  const trapFocus = (event: ReactKeyboardEvent<HTMLElement>) => {
    const root = dialogRef.current
    if (!root) return
    const focusables = [...root.querySelectorAll<HTMLElement>('input, button:not([disabled])')].filter(
      (el) => el.tabIndex !== -1,
    )
    if (focusables.length === 0) return
    const first = focusables[0]!
    const last = focusables[focusables.length - 1]!
    const current = document.activeElement
    event.preventDefault()
    if (event.shiftKey) {
      if (current === first || !root.contains(current)) last.focus()
      else {
        const idx = focusables.indexOf(current as HTMLElement)
        focusables[idx > 0 ? idx - 1 : focusables.length - 1]!.focus()
      }
    } else {
      if (current === last || !root.contains(current)) first.focus()
      else {
        const idx = focusables.indexOf(current as HTMLElement)
        focusables[(idx + 1) % focusables.length]!.focus()
      }
    }
  }

  const onDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || isImeComposing(event)) return
    if (event.key === 'Tab') {
      trapFocus(event)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeOnce()
      return
    }
    // Allow arrow navigation when focus moved to a row option via Tab.
    if (event.target !== inputRef.current && rows.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const delta = event.key === 'ArrowDown' ? 1 : -1
        const next = (active + delta + rows.length) % rows.length
        setActive(next)
        const nextEl = listRef.current?.querySelector<HTMLElement>(`[data-idx='${next}']`)
        nextEl?.focus()
      }
    }
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.defaultPrevented || isImeComposing(event)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeOnce()
      return
    }
    if (rows.length === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive((current) => (current + 1) % rows.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((current) => (current - 1 + rows.length) % rows.length)
    } else if (event.key === 'Home' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      setActive(0)
    } else if (event.key === 'End' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      setActive(rows.length - 1)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const row = rows[active]
      if (row) runRow(row)
    }
  }

  const onBackdropDown = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) closeOnce()
  }

  const groups = useMemo(() => {
    const out: { id: GroupId; label: string; offset: number; rows: PaletteRow[] }[] = []
    for (const row of rows) {
      const current = out[out.length - 1]
      if (current && current.id === row.group) current.rows.push(row)
      else
        out.push({
          id: row.group,
          label: groupLabel(strings, row.group),
          offset: 0,
          rows: [row],
        })
    }
    let offset = 0
    for (const group of out) {
      group.offset = offset
      offset += group.rows.length
    }
    return out
  }, [rows, strings])

  const liveAnnouncement = isButlerMode
    ? strings.butlerModeHint
    : `${rows.length} ${strings.resultsLabel}`

  return (
    <div className="cmd-overlay" onMouseDown={onBackdropDown}>
      <div
        ref={dialogRef}
        className={`cmd-palette${isButlerMode ? ' butler-mode' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={strings.inputLabel}
        onKeyDown={onDialogKeyDown}
      >
        <div className="cmd-input-row">
          <span className="cmd-search-icon" aria-hidden="true">
            {isButlerMode ? <SparkleIcon /> : <SearchIcon />}
          </span>
          {isButlerMode && (
            <span className="cmd-butler-badge" aria-hidden="true">
              {strings.groupButler}
            </span>
          )}
          <input
            ref={inputRef}
            className="cmd-input"
            value={query}
            dir="auto"
            placeholder={scope === 'files' ? strings.placeholderFiles : strings.placeholder}
            aria-label={strings.inputLabel}
            role="combobox"
            aria-expanded="true"
            aria-controls="cmd-list"
            aria-autocomplete="list"
            aria-activedescendant={rows.length > 0 ? `cmd-opt-${active}` : undefined}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setQuery(event.target.value)}
            onCompositionStart={() => {
              composingRef.current = true
            }}
            onCompositionEnd={() => {
              composingRef.current = false
            }}
            onKeyDown={onKeyDown}
          />
          <kbd className="cmd-esc" aria-hidden="true">
            Esc
          </kbd>
        </div>
        {isButlerMode && <div className="cmd-mode-banner">{strings.butlerModeHint}</div>}
        <div className="cmd-divider" />
        <div className="cmd-sr-only" role="status" aria-live="polite" aria-atomic="true">
          {liveAnnouncement}
        </div>
        {rows.length === 0 ? (
          <div className="cmd-empty">{strings.empty}</div>
        ) : (
          <div
            id="cmd-list"
            ref={listRef}
            className="cmd-list"
            role="listbox"
            aria-label={strings.resultsLabel}
          >
            {groups.map((group) => (
              <div key={group.id} role="group" aria-label={group.label}>
                <div className="cmd-group-title" aria-hidden="true">
                  <span>{group.label}</span>
                </div>
                {group.rows.map((row, index) => {
                  const flat = group.offset + index
                  const segments = row.matchRanges
                    ? highlightSegments(row.title, row.matchRanges)
                    : null
                  return (
                    <button
                      key={row.id}
                      type="button"
                      id={`cmd-opt-${flat}`}
                      data-idx={flat}
                      role="option"
                      aria-selected={flat === active}
                      className={`cmd-row${flat === active ? ' active' : ''}${row.missing ? ' missing' : ''}${row.done ? ' todo-done' : ''}`}
                      onMouseEnter={() => setActive(flat)}
                      onClick={() => runRow(row)}
                    >
                      <span className="cmd-row-icon" aria-hidden="true">
                        <RowIcon icon={row.icon} />
                      </span>
                      <span className="cmd-row-text">
                        <span className="cmd-row-title" dir="auto">
                          {segments
                            ? segments.map((seg, i) =>
                                seg.match ? (
                                  <mark key={i} className="cmd-match">
                                    {seg.text}
                                  </mark>
                                ) : (
                                  seg.text
                                ),
                              )
                            : row.title}
                        </span>
                        {row.detail && (
                          <span className="cmd-row-detail" dir="auto">
                            {row.detail}
                          </span>
                        )}
                      </span>
                      {(row.chip || row.shortcut) && (
                        <span className="cmd-row-meta">
                          {row.chip && <span className="cmd-chip">{row.chip}</span>}
                          {row.shortcut && <kbd className="cmd-kbd">{row.shortcut}</kbd>}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        )}
        <div className="cmd-footer" aria-hidden="true">
          <span className="cmd-footer-hint">{strings.kbdHint}</span>
          <span className="cmd-footer-mode">&gt; {strings.groupButler}</span>
        </div>
      </div>
    </div>
  )
}

function groupLabel(strings: CommandPaletteStrings, group: GroupId): string {
  switch (group) {
    case 'butler':
      return strings.groupButler
    case 'create':
      return strings.groupCreate
    case 'tabs':
      return strings.groupTabs
    case 'starred':
      return strings.groupStarred
    case 'recent':
      return strings.groupRecent
    case 'todos':
      return strings.groupTodos
    case 'files':
      return strings.groupFiles
    case 'kb':
      return strings.groupKb
    case 'workflows':
      return strings.groupWorkflows
    case 'skills':
      return strings.groupSkills
    case 'commands':
      return strings.groupCommands
    case 'settings':
      return strings.groupSettings
    case 'help':
      return strings.groupHelp
    case 'plugins':
      return strings.groupPlugins
    case 'ask':
      return strings.groupAsk
  }
}

// ── icons ──

function RowIcon({ icon }: { icon: PaletteRow['icon'] }) {
  if (icon.kind === 'file') return <FileBadge ext={icon.ext} size={20} />
  if (icon.kind === 'folder') return <FolderIcon />
  if (icon.kind === 'pen') return <PenIcon />
  if (icon.kind === 'gear') return <GearIcon />
  if (icon.kind === 'sparkle') return <SparkleIcon />
  if (icon.kind === 'globe') return <GlobeIcon />
  if (icon.kind === 'book') return <BookIcon />
  if (icon.kind === 'command') return <CommandIcon />
  if (icon.kind === 'star') return <StarIcon />
  if (icon.kind === 'check') return <CheckIcon />
  if (icon.kind === 'workflow') return <WorkflowIcon />
  if (icon.kind === 'terminal') return <TerminalIcon />
  return <PlugIcon />
}

function StarIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 1.8l1.9 3.85 4.25.62-3.07 3 .72 4.23L8 11.5l-3.8 2 .72-4.23-3.07-3 4.25-.62L8 1.8z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2.5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M5 8.1l2 2 4-4.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function WorkflowIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2.5" width="4.5" height="4" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9.5" y="9.5" width="4.5" height="4" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6.5 4.5h3v5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function TerminalIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.8" y="2.6" width="12.4" height="10.8" rx="2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M4.6 6.1L6.9 8l-2.3 1.9M8.3 10h3.1" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function GlobeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.3" />
      <ellipse cx="8" cy="8" rx="2.6" ry="6.2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M1.8 8h12.4M2.6 5h10.8M2.6 11h10.8" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  )
}

function SearchIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.8 10.8L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

function PenIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 20h9"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function GearIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="2" />
      <path
        d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5-1z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function PlugIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-6 6 6 6 0 0 1-6-6V8zM12 18v4"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function SparkleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 1.8l1.55 4.65L14.2 8l-4.65 1.55L8 14.2 6.45 9.55 1.8 8l4.65-1.55z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function BookIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 4.2C7 3.1 5.4 2.6 2.6 2.6c-.4 0-.7.3-.7.7v8.9c0 .4.3.7.7.7 2.7 0 4.4.5 5.4 1.6.1.1.3.1.4 0 1-1.1 2.7-1.6 5.4-1.6.4 0 .7-.3.7-.7V3.3c0-.4-.3-.7-.7-.7-2.8 0-4.4.5-5.4 1.6z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path d="M8 4.4v9.3" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  )
}

function CommandIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M5 3.5a1.5 1.5 0 1 0-1.5 1.5H12.5A1.5 1.5 0 1 0 11 3.5v9a1.5 1.5 0 1 0 1.5-1.5H3.5A1.5 1.5 0 1 0 5 12.5z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function FolderIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M3 7a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  )
}
