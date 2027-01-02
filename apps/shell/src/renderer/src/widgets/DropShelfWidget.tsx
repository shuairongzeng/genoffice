/**
 * Desktop Drop Shelf widget: drag/paste staging shelf for text snippets, safe
 * HTTP/HTTPS links, and local file paths with copy, open, send-to-Butler, and
 * remove actions. All content renders strictly as plain React text nodes.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent, ReactElement } from 'react'
import type { Lang } from '@genoffice/i18n'
import type {
  DropShelfAddInput,
  DropShelfErrorCode,
  DropShelfItem,
} from '../../../shared/desktop-widgets-api'
import type { HomeApi } from '../../../shared/home-api'
import { formatShelfBytes } from './desktop-widgets-state'
import { desktopWidgetStrings, type DesktopWidgetStrings } from './desktop-widgets-strings'

export interface DropShelfWidgetProps {
  readonly lang: Lang
  readonly onSendToButler?: (prompt: string) => void
}

function errorTextForCode(s: DesktopWidgetStrings, code?: DropShelfErrorCode, fallback?: string): string {
  switch (code) {
    case 'empty':
      return s.shelfErrEmpty
    case 'too_large':
      return s.shelfErrTooLarge
    case 'unsafe_url':
      return s.shelfErrUnsafeUrl
    case 'unsafe_path':
      return s.shelfErrUnsafePath
    case 'missing_path':
      return s.shelfErrMissingPath
    case 'cap_reached':
      return s.shelfErrCapReached
    default:
      return fallback || s.shelfErrInvalid
  }
}

function kindLabel(s: DesktopWidgetStrings, kind: DropShelfItem['kind']): string {
  if (kind === 'url') return s.shelfKindUrl
  if (kind === 'file') return s.shelfKindFile
  return s.shelfKindText
}

export function DropShelfWidget({ lang, onSendToButler }: DropShelfWidgetProps): ReactElement {
  const s = desktopWidgetStrings(lang)
  const [items, setItems] = useState<readonly DropShelfItem[]>([])
  const [draft, setDraft] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const [banner, setBanner] = useState<{ text: string; tone: 'info' | 'ok' | 'error' } | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const dragDepthRef = useRef(0)
  const bannerTimerRef = useRef(0)
  const submittingRef = useRef(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const showBanner = useCallback((text: string, tone: 'info' | 'ok' | 'error') => {
    setBanner({ text, tone })
    window.clearTimeout(bannerTimerRef.current)
    bannerTimerRef.current = window.setTimeout(() => setBanner(null), 3500)
  }, [])

  useEffect(() => () => window.clearTimeout(bannerTimerRef.current), [])

  useEffect(() => {
    let alive = true
    const api = window.aiOffice as Partial<HomeApi>
    api.dropShelfList?.().then(
      (stored) => {
        if (alive && Array.isArray(stored)) setItems(stored)
      },
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [])

  // Escape cancels drag-over highlight, closes any open item menu, or clears draft focus.
  useEffect(() => {
    if (!dragOver && openMenuId === null) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      if (openMenuId !== null) {
        setOpenMenuId(null)
      }
      if (dragOver) {
        dragDepthRef.current = 0
        setDragOver(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [dragOver, openMenuId])

  const submitItem = useCallback(
    async (input: DropShelfAddInput): Promise<boolean> => {
      const api = window.aiOffice as Partial<HomeApi>
      if (!api.dropShelfAdd) {
        showBanner(s.shelfErrInvalid, 'error')
        return false
      }
      try {
        const res = await api.dropShelfAdd(input)
        if (Array.isArray(res?.items)) setItems(res.items)
        if (!res?.ok) {
          showBanner(errorTextForCode(s, res?.code, res?.error), 'error')
          return false
        }
        if (res.deduped) showBanner(s.shelfDeduped, 'info')
        return true
      } catch {
        showBanner(s.shelfErrInvalid, 'error')
        return false
      }
    },
    [s, showBanner],
  )

  const handleAddDraft = useCallback(async () => {
    if (submittingRef.current) return
    submittingRef.current = true
    try {
      const ok = await submitItem({ content: draft })
      if (ok) setDraft('')
    } finally {
      submittingRef.current = false
    }
  }, [draft, submitItem])

  const handleDragEnter = (event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current += 1
    setDragOver(true)
  }

  const handleDragOver = (event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  }

  const handleDragLeave = (event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragOver(false)
  }

  const handleDrop = async (event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current = 0
    setDragOver(false)

    const api = window.aiOffice as Partial<HomeApi>
    const dt = event.dataTransfer
    if (!dt) return

    const files = Array.from(dt.files ?? [])
    if (files.length > 0 && api.pathForFile) {
      for (const file of files) {
        let resolved = ''
        try {
          resolved = api.pathForFile(file)?.trim() ?? ''
        } catch {
          resolved = ''
        }
        if (resolved) {
          await submitItem({ kind: 'file', content: resolved, label: file.name })
        }
      }
      return
    }

    const uri = dt.getData('text/uri-list')?.split(/\r?\n/).find((line) => line && !line.startsWith('#'))
    if (uri) {
      await submitItem({ kind: 'url', content: uri })
      return
    }

    const text = dt.getData('text/plain')
    if (text) {
      await submitItem({ content: text })
    }
  }

  const handleRemove = useCallback(async (id: string) => {
    setOpenMenuId(null)
    const api = window.aiOffice as Partial<HomeApi>
    try {
      const res = await api.dropShelfRemove?.(id)
      if (Array.isArray(res?.items)) setItems(res.items)
    } catch {
      // Keep current list on transient failure.
    }
  }, [])

  const handleClear = useCallback(async () => {
    setOpenMenuId(null)
    const api = window.aiOffice as Partial<HomeApi>
    try {
      const res = await api.dropShelfClear?.()
      if (Array.isArray(res?.items)) setItems(res.items)
    } catch {
      // Keep current list on transient failure.
    }
  }, [])

  const handleCopy = useCallback(async (item: DropShelfItem) => {
    try {
      await navigator.clipboard.writeText(item.content)
      setCopiedId(item.id)
      window.setTimeout(() => setCopiedId((curr) => (curr === item.id ? null : curr)), 1500)
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }, [])

  const handleOpen = useCallback(
    async (item: DropShelfItem) => {
      const api = window.aiOffice as Partial<HomeApi>
      const res = await api.dropShelfOpen?.(item.id)
      if (res && !res.ok) {
        showBanner(res.error || s.shelfErrMissingPath, 'error')
      }
    },
    [s.shelfErrMissingPath, showBanner],
  )

  const handleSendToButler = useCallback(
    async (item: DropShelfItem) => {
      setOpenMenuId(null)
      const prompt =
        item.kind === 'file'
          ? `Review this staged file: ${item.content}`
          : item.kind === 'url'
            ? `Check this staged link: ${item.content}`
            : `Review this staged snippet:\n${item.content}`
      if (onSendToButler) {
        onSendToButler(prompt)
        showBanner(s.shelfSentButler, 'ok')
        return
      }
      const api = window.aiOffice as Partial<HomeApi>
      if (api.butlerDelegate) {
        await api.butlerDelegate(prompt).catch(() => undefined)
      }
      await api.butlerOpenDesk?.({}).catch(() => undefined)
      showBanner(s.shelfSentButler, 'ok')
    },
    [onSendToButler, s.shelfSentButler, showBanner],
  )

  return (
    <section
      className={`dw-card${dragOver ? ' drag-over' : ''}`}
      data-testid="desktop-widget-shelf"
      aria-label={s.shelfTitle}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(event) => void handleDrop(event)}
    >
      <div className="dw-card-head">
        <span className="dw-card-title">{s.shelfTitle}</span>
        <span className="dw-badge" data-testid="shelf-count">
          {items.length}
        </span>
        {items.length > 0 && (
          <div className="dw-head-actions">
            <button
              type="button"
              className="dw-btn dw-btn-danger"
              data-testid="shelf-clear-btn"
              onClick={() => void handleClear()}
            >
              {s.shelfClear}
            </button>
          </div>
        )}
      </div>

      <form
        className="dw-shelf-form"
        onSubmit={(event) => {
          event.preventDefault()
          void handleAddDraft()
        }}
      >
        <input
          ref={inputRef}
          className="dw-shelf-input"
          data-testid="shelf-input"
          value={draft}
          placeholder={s.shelfPlaceholder}
          aria-label={s.shelfPlaceholder}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) {
              // Prevent Enter from firing the surrounding form submit mid-composition.
              if (event.key === 'Enter') event.preventDefault()
              return
            }
            if (event.key === 'Escape' && !event.defaultPrevented) {
              event.preventDefault()
              event.stopPropagation()
              setDraft('')
              inputRef.current?.blur()
            }
          }}
        />
        <button type="submit" className="dw-btn dw-btn-primary" data-testid="shelf-add-btn">
          {s.shelfAdd}
        </button>
      </form>

      {banner && (
        <div
          className={`dw-shelf-banner${banner.tone === 'error' ? ' is-error' : banner.tone === 'ok' ? ' is-ok' : ''}`}
          role="status"
          data-testid="shelf-banner"
        >
          {banner.text}
        </div>
      )}

      {dragOver && <div className="dw-shelf-dropzone">{s.shelfDropHint}</div>}

      {items.length === 0 ? (
        <div className="dw-shelf-dropzone">{s.shelfEmpty}</div>
      ) : (
        <ul className="dw-shelf-list" data-testid="shelf-list">
          {items.map((item) => (
            <li key={item.id} className="dw-shelf-row" data-testid="shelf-item">
              <div className="dw-shelf-row-top">
                <span className="dw-badge">{kindLabel(s, item.kind)}</span>
                <span className="dw-shelf-label" title={item.content}>
                  {item.label}
                </span>
                {item.missing && (
                  <span className="dw-badge dw-badge-warn" data-testid="shelf-item-missing">
                    {s.shelfMissing}
                  </span>
                )}
                <span className="dw-shelf-meta">{formatShelfBytes(item.bytes)}</span>
                <button
                  type="button"
                  className="dw-btn dw-btn-icon"
                  aria-label={s.shelfRemove}
                  aria-expanded={openMenuId === item.id}
                  onClick={() => setOpenMenuId((curr) => (curr === item.id ? null : item.id))}
                >
                  ⋯
                </button>
              </div>
              <div className="dw-shelf-actions">
                <button type="button" className="dw-btn" onClick={() => void handleCopy(item)}>
                  {copiedId === item.id ? s.shelfCopied : s.shelfCopy}
                </button>
                {item.kind !== 'text' && (
                  <button
                    type="button"
                    className="dw-btn"
                    disabled={item.missing === true}
                    onClick={() => void handleOpen(item)}
                  >
                    {s.shelfOpen}
                  </button>
                )}
                <button type="button" className="dw-btn" onClick={() => void handleSendToButler(item)}>
                  {s.shelfSendButler}
                </button>
              </div>
              {openMenuId === item.id && (
                <div className="dw-shelf-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="dw-btn dw-btn-danger"
                    onClick={() => void handleRemove(item.id)}
                  >
                    {s.shelfRemove}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
