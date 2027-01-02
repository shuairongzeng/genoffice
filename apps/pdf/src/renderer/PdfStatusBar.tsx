import { MIN_SCALE, MAX_SCALE } from './view-config'
import { AUTO_OCR_PAGE_CAP, type AutoOcrStop } from './ocr-layer'
import { overallSignatureStatus } from './SignaturesDialog'
import { IconSignatures } from './icons'
import type { PdfSignatureInfo } from '../shared/ipc'
import type { TFunc } from './i18n/locale'

export interface PdfStatusBarProps {
  t: TFunc
  currentPage: number
  pageCount: number
  scale: number
  onZoomOut: () => void
  onZoomIn: () => void
  onScaleChange: (scale: number) => void
}

export function PdfStatusBar({
  t,
  currentPage,
  pageCount,
  scale,
  onZoomOut,
  onZoomIn,
  onScaleChange,
}: PdfStatusBarProps) {
  return (
    <footer className="status-bar">
      <div className="status-left">
        <span className="status-item">
          {t('appPageOf', { current: currentPage, total: pageCount })}
        </span>
      </div>
      <div className="status-right">
        <button className="zoom-btn" data-tip={t('zoomOut')} aria-label={t('zoomOut')} onClick={onZoomOut}>
          −
        </button>
        <input
          className="zoom-slider"
          type="range"
          min={MIN_SCALE * 100}
          max={MAX_SCALE * 100}
          step={5}
          value={Math.round(scale * 100)}
          onChange={(e) => onScaleChange(Number(e.target.value) / 100)}
        />
        <button className="zoom-btn" data-tip={t('zoomIn')} aria-label={t('zoomIn')} onClick={onZoomIn}>
          +
        </button>
        <span className="zoom-value">{Math.round(scale * 100)}%</span>
      </div>
    </footer>
  )
}

export interface PdfOcrToastProps {
  t: TFunc
  done: number
  total: number
  stop: AutoOcrStop | null
  hasPending: boolean
  onAbort: () => void
  onContinue: () => void
  onDismiss: () => void
}

export function PdfOcrToast({
  t,
  done,
  total,
  stop,
  hasPending,
  onAbort,
  onContinue,
  onDismiss,
}: PdfOcrToastProps) {
  return (
    <div className="pdf-toast pdf-toast-notice" role="status">
      <span>
        {stop === null
          ? t('ocrRunning', { done, total })
          : stop === 'cap'
            ? t('ocrPageCap', { done, total, limit: AUTO_OCR_PAGE_CAP })
            : t('ocrStopped', { done, total })}
      </span>
      {stop === null ? (
        <button type="button" onClick={onAbort}>
          {t('cancel')}
        </button>
      ) : (
        <>
          {hasPending && (
            <button type="button" onClick={onContinue}>
              {t('ocrContinue')}
            </button>
          )}
          <button type="button" onClick={onDismiss}>
            {t('ok')}
          </button>
        </>
      )}
    </div>
  )
}

export interface PdfSignatureBannerProps {
  t: TFunc
  signatures: PdfSignatureInfo[]
  onView: () => void
}

export function PdfSignatureBanner({ t, signatures, onView }: PdfSignatureBannerProps) {
  const status = overallSignatureStatus(signatures)
  const key = {
    valid: 'sigBannerValid',
    untrusted: 'sigBannerUntrusted',
    warning: 'sigBannerWarning',
    invalid: 'sigBannerInvalid',
  }[status] as 'sigBannerValid'
  return (
    <div className={`pdf-sig-banner ${status}`}>
      <IconSignatures />
      <span>{t(key)}</span>
      <button className="pdf-modal-btn" onClick={onView}>
        {t('sigBannerView')}
      </button>
    </div>
  )
}
