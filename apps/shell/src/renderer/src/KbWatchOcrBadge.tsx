import type { Lang } from '@genoffice/i18n'
import type { KbWatchOcrStatus } from '../../shared/kb-watch-ocr'
import { KB_WATCH_OCR_STRINGS } from './kb-watch-ocr-strings'
import './kb-watch-ocr.css'

/**
 * Compact status indicator showing real-time folder watcher state and offline
 * local OCR readiness inside Knowledge Base Center.
 */
export function KbWatchOcrBadge({
  lang,
  status,
}: {
  lang: Lang
  status?: KbWatchOcrStatus | null
}): React.JSX.Element | null {
  if (!status) return null
  const s = KB_WATCH_OCR_STRINGS[lang] ?? KB_WATCH_OCR_STRINGS.en
  const watchLabel = status.watching
    ? s.watching.replace('{n}', String(status.rootCount))
    : s.paused
  const ocrLabel =
    status.ocrActive > 0
      ? s.ocrActive.replace('{n}', String(status.ocrActive))
      : status.ocrAvailable
        ? s.ocrReady
        : s.ocrFallback
  const summary = s.tooltipSummary
    .replace('{i}', String(status.stats.indexed))
    .replace('{s}', String(status.stats.skippedUnchanged))
    .replace('{r}', String(status.stats.removed))
    .replace('{o}', String(status.stats.ocrCompleted))
    .replace('{b}', String(status.stats.blockedEscapes))

  return (
    <div className="kb-watch-ocr-bar" role="status" title={summary}>
      <span className={`kb-watch-ocr-pill ${status.watching ? 'is-active' : 'is-fallback'}`}>
        <span className="kb-watch-ocr-dot" aria-hidden="true" />
        {watchLabel}
      </span>
      {status.pendingEvents > 0 && (
        <span className="kb-watch-ocr-pill is-active">
          {s.pending.replace('{n}', String(status.pendingEvents))}
        </span>
      )}
      <span
        className={`kb-watch-ocr-pill ${
          status.ocrActive > 0 || status.ocrAvailable ? 'is-active' : 'is-fallback'
        }`}
      >
        {ocrLabel}
      </span>
    </div>
  )
}
