import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Lang } from '@genoffice/i18n'
import type {
  LiveLinkChangedEvent,
  LiveLinkCheckAllResult,
  LiveLinkEntry,
  LiveLinkHostKind,
  LiveLinkListResult,
  LiveLinkRefreshAllResult,
  LiveLinkRefreshOneResult,
  LiveLinkRegisterRequest,
  LiveLinkRegisterResult,
  LiveLinkStatus,
  LiveLinkSummary,
} from '../../shared/live-link-api'
import { getLiveLinkStrings, type LiveLinkStrings } from './live-link-strings'
import { useI18n } from './locale'
import './live-link.css'

export interface LiveLinksBridge {
  list(documentKey: string, hostKind?: LiveLinkHostKind): Promise<LiveLinkListResult>
  register(req: LiveLinkRegisterRequest): Promise<LiveLinkRegisterResult>
  remove(documentKey: string, linkId: string): Promise<LiveLinkListResult>
  pickSource(): Promise<string | null>
  checkAll(documentKey: string): Promise<LiveLinkCheckAllResult>
  refreshOne(documentKey: string, linkId: string): Promise<LiveLinkRefreshOneResult>
  refreshAll(documentKey: string): Promise<LiveLinkRefreshAllResult>
  cancel(documentKey: string): Promise<{ cancelled: boolean }>
  onChanged(handler: (event: LiveLinkChangedEvent) => void): () => void
}

declare global {
  interface Window {
    aiOfficeLiveLinks?: LiveLinksBridge
  }
}

export function isLiveLinksView(search: string = location.search): boolean {
  return new URLSearchParams(search).get('view') === 'live-links'
}

const EMPTY_SUMMARY: LiveLinkSummary = {
  total: 0,
  fresh: 0,
  stale: 0,
  missing: 0,
  invalid: 0,
  error: 0,
  refreshing: 0,
  hasFormulaRisks: false,
  formulaRiskCount: 0,
}

function fileBaseName(rawPath: string): string {
  const parts = rawPath.split(/[\\/]/)
  return parts[parts.length - 1] || rawPath
}

function hostBadgeLabel(host: LiveLinkHostKind, s: LiveLinkStrings): string {
  if (host === 'slides') return s.hostSlides
  if (host === 'whiteboard') return s.hostWhiteboard
  return s.hostDocs
}

function statusLabel(status: LiveLinkStatus, s: LiveLinkStrings): string {
  if (status === 'fresh') return s.statusFresh
  if (status === 'stale') return s.statusStale
  if (status === 'missing') return s.statusMissing
  if (status === 'invalid') return s.statusInvalid
  if (status === 'refreshing') return s.statusRefreshing
  return s.statusError
}

function computeSummary(links: readonly LiveLinkEntry[]): LiveLinkSummary {
  let fresh = 0
  let stale = 0
  let missing = 0
  let invalid = 0
  let error = 0
  let refreshing = 0
  let formulaRiskCount = 0
  for (const item of links) {
    const st = item.status ?? 'fresh'
    if (st === 'fresh') fresh += 1
    else if (st === 'stale') stale += 1
    else if (st === 'missing') missing += 1
    else if (st === 'invalid') invalid += 1
    else if (st === 'refreshing') refreshing += 1
    else error += 1
    formulaRiskCount += item.formulaRiskCount ?? 0
  }
  return {
    total: links.length,
    fresh,
    stale,
    missing,
    invalid,
    error,
    refreshing,
    hasFormulaRisks: formulaRiskCount > 0,
    formulaRiskCount,
  }
}

export interface LiveLinkStatusBarProps {
  readonly documentKey: string
  readonly hostKind?: LiveLinkHostKind
  readonly lang: Lang
  readonly links: readonly LiveLinkEntry[]
  readonly summary?: LiveLinkSummary
  readonly busy?: boolean
  readonly refreshingId?: string | null
  readonly defaultExpanded?: boolean
  readonly notice?: string | null
  readonly onCheckAll?: () => void
  readonly onRefreshAll?: () => void
  readonly onRefreshOne?: (linkId: string) => void
  readonly onCancel?: () => void
  readonly onRemove?: (linkId: string) => void
}

/**
 * Thin-hook status bar & expandable snapshot preview for linked `.xlsx` blocks
 * across Docs, Slides, and Whiteboard. Press Escape while refreshing to abort
 * cleanly and preserve the previous valid cached snapshot.
 */
export function LiveLinkStatusBar({
  documentKey,
  lang,
  links,
  summary: providedSummary,
  busy = false,
  refreshingId = null,
  defaultExpanded = false,
  notice = null,
  onCheckAll,
  onRefreshAll,
  onRefreshOne,
  onCancel,
  onRemove,
}: LiveLinkStatusBarProps) {
  const s = getLiveLinkStrings(lang)
  const [expanded, setExpanded] = useState(defaultExpanded)
  const summary = useMemo(() => providedSummary ?? computeSummary(links), [links, providedSummary])

  useEffect(() => {
    if (!busy || !onCancel) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, onCancel])

  if (links.length === 0) return null

  const problemCount = summary.missing + summary.invalid + summary.error
  const toneClass = busy
    ? 'is-refreshing'
    : problemCount > 0
      ? 'is-missing'
      : summary.stale > 0
        ? 'is-stale'
        : 'is-fresh'

  const summaryText = busy
    ? s.refreshing
    : problemCount > 0
      ? s.missingSummary(problemCount)
      : summary.stale > 0
        ? s.staleSummary(summary.stale)
        : s.freshSummary(summary.fresh)

  return (
    <section
      className={`live-link-bar ${toneClass}`}
      data-testid="live-link-status-bar"
      data-document-key={documentKey}
      aria-label={s.bannerTitle}
    >
      <div className="live-link-bar-row">
        <div className="live-link-bar-lead">
          <span className={`live-link-dot ${toneClass}`} aria-hidden="true" />
          <span className="live-link-title">{s.bannerTitle}</span>
          <span className="live-link-summary" data-testid="live-link-summary-text">
            {summaryText}
          </span>
          {summary.hasFormulaRisks && (
            <span className="live-link-pill is-risk" data-testid="live-link-formula-risk-badge">
              {s.formulaRiskBadge(summary.formulaRiskCount)}
            </span>
          )}
        </div>
        <div className="live-link-actions">
          {busy && onCancel && (
            <button
              type="button"
              className="live-link-btn is-danger"
              data-testid="live-link-cancel-btn"
              onClick={onCancel}
            >
              {s.cancelEsc}
            </button>
          )}
          {onCheckAll && (
            <button
              type="button"
              className="live-link-btn"
              data-testid="live-link-check-btn"
              disabled={busy}
              onClick={onCheckAll}
            >
              {s.checkNow}
            </button>
          )}
          {onRefreshAll && (
            <button
              type="button"
              className="live-link-btn is-primary"
              data-testid="live-link-refresh-all-btn"
              disabled={busy}
              onClick={onRefreshAll}
            >
              {busy ? s.refreshing : s.refreshAll}
            </button>
          )}
          <button
            type="button"
            className="live-link-btn"
            data-testid="live-link-toggle-details-btn"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? s.collapse : s.expand}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="live-link-drawer" data-testid="live-link-details">
          {notice && (
            <div className="live-link-notice" data-testid="live-link-notice" role="status">
              {notice}
            </div>
          )}
          {links.map((entry) => {
            const st: LiveLinkStatus =
              refreshingId === entry.id ? 'refreshing' : (entry.status ?? 'fresh')
            const targetRef =
              entry.targetType === 'range' ? (entry.range ?? '') : (entry.chartId ?? '')
            const previewRows = entry.rows.slice(0, 8)
            return (
              <article
                key={entry.id}
                className="live-link-card"
                data-testid={`live-link-card-${entry.id}`}
                data-status={st}
              >
                <header className="live-link-card-head">
                  <div className="live-link-card-meta">
                    <div className="live-link-card-title">
                      <span>{entry.label || `${entry.sheetName}!${targetRef}`}</span>
                      <span className={`live-link-pill is-${st}`}>
                        {statusLabel(st, s)}
                      </span>
                      <span className="live-link-pill">{hostBadgeLabel(entry.hostKind, s)}</span>
                      {(entry.formulaRiskCount ?? 0) > 0 && (
                        <span className="live-link-pill is-risk">
                          {s.formulaRiskBadge(entry.formulaRiskCount ?? 0)}
                        </span>
                      )}
                    </div>
                    <div className="live-link-card-sub">
                      {s.sourceLabel}: {fileBaseName(entry.sourcePath)} · {s.sheetLabel}:{' '}
                      {entry.sheetName} · {targetRef} · {s.rowsCount(entry.rows.length)} ·{' '}
                      {s.lastUpdated}: {entry.updatedAt.slice(0, 19).replace('T', ' ')} · #
                      {entry.contentHash.slice(0, 8)}
                    </div>
                  </div>
                  <div className="live-link-actions">
                    {onRefreshOne && (
                      <button
                        type="button"
                        className="live-link-btn"
                        data-testid={`live-link-refresh-${entry.id}`}
                        disabled={busy}
                        onClick={() => onRefreshOne(entry.id)}
                      >
                        {refreshingId === entry.id ? s.refreshing : s.refreshOne}
                      </button>
                    )}
                    {onRemove && (
                      <button
                        type="button"
                        className="live-link-btn is-danger"
                        data-testid={`live-link-remove-${entry.id}`}
                        disabled={busy}
                        onClick={() => onRemove(entry.id)}
                      >
                        {s.removeLink}
                      </button>
                    )}
                  </div>
                </header>
                {entry.lastErrorMessage && (
                  <div className="live-link-card-error" data-testid={`live-link-error-${entry.id}`}>
                    <span>{entry.lastErrorMessage}</span>
                    <span>{s.snapshotPreserved}</span>
                  </div>
                )}
                {previewRows.length > 0 && (
                  <div className="live-link-table-wrap">
                    <table className="live-link-table">
                      <tbody>
                        {previewRows.map((row, rIdx) => (
                          <tr key={rIdx}>
                            {row.slice(0, 8).map((cell, cIdx) => (
                              <td key={cIdx} title={cell}>
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}

/**
 * Unified shell host slot mounted above the active document stage.
 * Automatically stays hidden unless the active tab (`docs`, `slides`, or
 * `whiteboard`) actually has linked `.xlsx` blocks registered.
 */
export function ActiveTabLiveLinkSlot({
  documentKey,
  hostKind,
  lang,
}: {
  readonly documentKey: string | null
  readonly hostKind: LiveLinkHostKind | null
  readonly lang: Lang
}) {
  const [links, setLinks] = useState<readonly LiveLinkEntry[]>([])
  const [summary, setSummary] = useState<LiveLinkSummary>(EMPTY_SUMMARY)
  const [busy, setBusy] = useState(false)
  const [refreshingId, setRefreshingId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const activeKeyRef = useRef<string | null>(documentKey)
  activeKeyRef.current = documentKey
  const s = getLiveLinkStrings(lang)

  useEffect(() => {
    const bridge = window.aiOfficeLiveLinks
    setNotice(null)
    setBusy(false)
    setRefreshingId(null)
    if (!bridge || !documentKey || !hostKind) {
      setLinks([])
      setSummary(EMPTY_SUMMARY)
      return
    }
    let alive = true
    void bridge
      .list(documentKey, hostKind)
      .then((res) => {
        if (!alive) return
        setLinks(res.links)
        setSummary(res.summary)
      })
      .catch(() => {
        if (alive) {
          setLinks([])
          setSummary(EMPTY_SUMMARY)
        }
      })
    const off = bridge.onChanged((evt) => {
      if (evt.documentKey !== documentKey) return
      setLinks(evt.links)
      setSummary(evt.summary)
    })
    return () => {
      alive = false
      off()
    }
  }, [documentKey, hostKind])

  const handleCheckAll = useCallback(async () => {
    const bridge = window.aiOfficeLiveLinks
    if (!bridge || !documentKey) return
    setBusy(true)
    setNotice(null)
    try {
      const res = await bridge.checkAll(documentKey)
      if (activeKeyRef.current !== documentKey) return
      setLinks(res.manifest.links)
      setSummary(res.summary)
      if (res.aborted) setNotice(s.actionCancelled)
      else if (res.summary.stale === 0 && res.summary.missing === 0 && res.summary.error === 0) {
        setNotice(s.actionUpToDate)
      }
    } catch {
      if (activeKeyRef.current === documentKey) setNotice(s.actionCancelled)
    } finally {
      if (activeKeyRef.current === documentKey) setBusy(false)
    }
  }, [documentKey, s])

  const handleRefreshAll = useCallback(async () => {
    const bridge = window.aiOfficeLiveLinks
    if (!bridge || !documentKey) return
    setBusy(true)
    setNotice(null)
    try {
      const res = await bridge.refreshAll(documentKey)
      if (activeKeyRef.current !== documentKey) return
      setLinks(res.manifest.links)
      setSummary(res.summary)
      if (res.aborted) setNotice(s.actionCancelled)
      else if (res.updatedCount === 0 && res.failedCount === 0) setNotice(s.actionUpToDate)
      else if (res.updatedCount > 0) setNotice(s.actionRefreshed(res.updatedCount))
    } catch {
      if (activeKeyRef.current === documentKey) setNotice(s.actionCancelled)
    } finally {
      if (activeKeyRef.current === documentKey) setBusy(false)
    }
  }, [documentKey, s])

  const handleRefreshOne = useCallback(
    async (linkId: string) => {
      const bridge = window.aiOfficeLiveLinks
      if (!bridge || !documentKey) return
      setBusy(true)
      setRefreshingId(linkId)
      setNotice(null)
      try {
        const res = await bridge.refreshOne(documentKey, linkId)
        if (activeKeyRef.current !== documentKey) return
        setLinks(res.manifest.links)
        setSummary(computeSummary(res.manifest.links))
        if (res.errorCode === 'ABORTED') setNotice(s.actionCancelled)
        else if (res.ok && !res.changed) setNotice(s.actionUpToDate)
        else if (res.ok && res.changed) setNotice(s.actionRefreshed(1))
      } catch {
        if (activeKeyRef.current === documentKey) setNotice(s.actionCancelled)
      } finally {
        if (activeKeyRef.current === documentKey) {
          setBusy(false)
          setRefreshingId(null)
        }
      }
    },
    [documentKey, s],
  )

  const handleCancel = useCallback(() => {
    if (!documentKey) return
    void window.aiOfficeLiveLinks?.cancel(documentKey)
  }, [documentKey])

  const handleRemove = useCallback(
    async (linkId: string) => {
      const bridge = window.aiOfficeLiveLinks
      if (!bridge || !documentKey) return
      const res = await bridge.remove(documentKey, linkId)
      setLinks(res.links)
      setSummary(res.summary)
    },
    [documentKey],
  )

  if (!documentKey || !hostKind || links.length === 0) return null

  return (
    <LiveLinkStatusBar
      documentKey={documentKey}
      hostKind={hostKind}
      lang={lang}
      links={links}
      summary={summary}
      busy={busy}
      refreshingId={refreshingId}
      notice={notice}
      onCheckAll={() => void handleCheckAll()}
      onRefreshAll={() => void handleRefreshAll()}
      onRefreshOne={(id) => void handleRefreshOne(id)}
      onCancel={handleCancel}
      onRemove={(id) => void handleRemove(id)}
    />
  )
}

/**
 * Standalone shell view (`?view=live-links`) for managing cross-document live
 * links and executing real Electron CDP end-to-end verification.
 */
export function LiveLinkView(): React.JSX.Element {
  const { lang } = useI18n()
  const s = getLiveLinkStrings(lang)
  const params = useMemo(() => new URLSearchParams(location.search), [])
  const documentKey = params.get('doc') || 'demo-doc'
  const initialHost = (params.get('host') as LiveLinkHostKind | null) ?? 'docs'

  const [links, setLinks] = useState<readonly LiveLinkEntry[]>([])
  const [summary, setSummary] = useState<LiveLinkSummary>(EMPTY_SUMMARY)
  const [busy, setBusy] = useState(false)
  const [refreshingId, setRefreshingId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [hostKind, setHostKind] = useState<LiveLinkHostKind>(
    initialHost === 'slides' || initialHost === 'whiteboard' ? initialHost : 'docs',
  )
  const [sourcePath, setSourcePath] = useState('')
  const [sheetName, setSheetName] = useState('Sheet1')
  const [range, setRange] = useState('A1:C5')
  const [label, setLabel] = useState('')

  const reload = useCallback(async () => {
    const bridge = window.aiOfficeLiveLinks
    if (!bridge) return
    const res = await bridge.list(documentKey, hostKind)
    setLinks(res.links)
    setSummary(res.summary)
  }, [documentKey, hostKind])

  useEffect(() => {
    void reload()
    const bridge = window.aiOfficeLiveLinks
    if (!bridge) return
    return bridge.onChanged((evt) => {
      if (evt.documentKey !== documentKey) return
      setLinks(evt.links)
      setSummary(evt.summary)
    })
  }, [documentKey, reload])

  const handlePick = async () => {
    const picked = await window.aiOfficeLiveLinks?.pickSource()
    if (picked) setSourcePath(picked)
  }

  const handleRegister = async () => {
    const bridge = window.aiOfficeLiveLinks
    if (!bridge) return
    setBusy(true)
    setNotice(null)
    try {
      const res = await bridge.register({
        documentKey,
        hostKind,
        label: label.trim() || undefined,
        sourcePath: sourcePath.trim(),
        sheetName: sheetName.trim(),
        targetType: 'range',
        range: range.trim(),
      })
      if (!res.ok) {
        setNotice(`${res.errorCode ?? 'ERROR'}: ${res.errorMessage ?? ''}`)
      } else if (res.manifest) {
        setLinks(res.manifest.links)
        setSummary(computeSummary(res.manifest.links))
        setNotice(s.actionRefreshed(1))
      }
    } finally {
      setBusy(false)
    }
  }

  const handleCheckAll = async () => {
    const bridge = window.aiOfficeLiveLinks
    if (!bridge) return
    setBusy(true)
    setNotice(null)
    try {
      const res = await bridge.checkAll(documentKey)
      setLinks(res.manifest.links)
      setSummary(res.summary)
      if (res.aborted) setNotice(s.actionCancelled)
      else if (res.summary.stale === 0 && res.summary.missing === 0 && res.summary.error === 0) {
        setNotice(s.actionUpToDate)
      }
    } finally {
      setBusy(false)
    }
  }

  const handleRefreshAll = async () => {
    const bridge = window.aiOfficeLiveLinks
    if (!bridge) return
    setBusy(true)
    setNotice(null)
    try {
      const res = await bridge.refreshAll(documentKey)
      setLinks(res.manifest.links)
      setSummary(res.summary)
      if (res.aborted) setNotice(s.actionCancelled)
      else if (res.updatedCount === 0 && res.failedCount === 0) setNotice(s.actionUpToDate)
      else if (res.updatedCount > 0) setNotice(s.actionRefreshed(res.updatedCount))
    } finally {
      setBusy(false)
    }
  }

  const handleRefreshOne = async (linkId: string) => {
    const bridge = window.aiOfficeLiveLinks
    if (!bridge) return
    setBusy(true)
    setRefreshingId(linkId)
    setNotice(null)
    try {
      const res = await bridge.refreshOne(documentKey, linkId)
      setLinks(res.manifest.links)
      setSummary(computeSummary(res.manifest.links))
      if (res.errorCode === 'ABORTED') setNotice(s.actionCancelled)
      else if (res.ok && !res.changed) setNotice(s.actionUpToDate)
      else if (res.ok && res.changed) setNotice(s.actionRefreshed(1))
      else if (res.errorMessage) setNotice(`${res.errorCode ?? 'ERROR'}: ${res.errorMessage}`)
    } finally {
      setBusy(false)
      setRefreshingId(null)
    }
  }

  const handleCancel = () => {
    void window.aiOfficeLiveLinks?.cancel(documentKey)
  }

  const handleRemove = async (linkId: string) => {
    const bridge = window.aiOfficeLiveLinks
    if (!bridge) return
    const res = await bridge.remove(documentKey, linkId)
    setLinks(res.links)
    setSummary(res.summary)
  }

  return (
    <main className="live-link-view" data-testid="live-link-view">
      <header className="live-link-view-header">
        <div>
          <h1>{s.harnessTitle}</h1>
          <p>{s.harnessSubtitle}</p>
        </div>
        <span className="live-link-pill">{documentKey}</span>
      </header>

      <div className="live-link-view-form">
        <select
          className="live-link-select"
          data-testid="live-link-host-select"
          value={hostKind}
          onChange={(e) => setHostKind(e.target.value as LiveLinkHostKind)}
        >
          <option value="docs">{s.hostDocs}</option>
          <option value="slides">{s.hostSlides}</option>
          <option value="whiteboard">{s.hostWhiteboard}</option>
        </select>
        <input
          className="live-link-input is-path"
          data-testid="live-link-source-input"
          value={sourcePath}
          placeholder="C:\\path\\to\\workbook.xlsx"
          onChange={(e) => setSourcePath(e.target.value)}
        />
        <button type="button" className="live-link-btn" onClick={() => void handlePick()}>
          {s.pickWorkbook}
        </button>
        <input
          className="live-link-input"
          data-testid="live-link-sheet-input"
          value={sheetName}
          placeholder={s.sheetLabel}
          onChange={(e) => setSheetName(e.target.value)}
        />
        <input
          className="live-link-input"
          data-testid="live-link-range-input"
          value={range}
          placeholder={s.rangePlaceholder}
          onChange={(e) => setRange(e.target.value)}
        />
        <input
          className="live-link-input"
          data-testid="live-link-label-input"
          value={label}
          placeholder={s.addLinkTitle}
          onChange={(e) => setLabel(e.target.value)}
        />
        <button
          type="button"
          className="live-link-btn is-primary"
          data-testid="live-link-register-btn"
          disabled={busy}
          onClick={() => void handleRegister()}
        >
          {s.registerAction}
        </button>
      </div>

      {links.length > 0 ? (
        <LiveLinkStatusBar
          documentKey={documentKey}
          hostKind={hostKind}
          lang={lang}
          links={links}
          summary={summary}
          busy={busy}
          refreshingId={refreshingId}
          defaultExpanded
          notice={notice}
          onCheckAll={() => void handleCheckAll()}
          onRefreshAll={() => void handleRefreshAll()}
          onRefreshOne={(id) => void handleRefreshOne(id)}
          onCancel={handleCancel}
          onRemove={(id) => void handleRemove(id)}
        />
      ) : (
        <div className="live-link-view-body">
          {notice && (
            <div className="live-link-notice" data-testid="live-link-notice" role="status">
              {notice}
            </div>
          )}
          <div className="live-link-empty">{s.noLinks}</div>
        </div>
      )}
    </main>
  )
}
