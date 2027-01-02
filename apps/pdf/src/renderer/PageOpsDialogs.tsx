import type { RefObject } from 'react'
import { Dropdown } from '@genoffice/ui'
import { ColorPickerPopover } from './ColorPicker'
import { useModalDialog } from './modal-dialog'
import { PAPER_SIZES } from './view-config'
import type { StringKey, TFunc } from './i18n/locale'

export interface StaticTextDialogProps {
  t: TFunc
  titleKey: StringKey
  text: string
  size: number
  color: string
  colorOpen: boolean
  align: 'left' | 'center' | 'right'
  colorFieldRef: RefObject<HTMLDivElement | null>
  onTextChange: (value: string) => void
  onSizeChange: (value: number) => void
  onColorToggle: () => void
  onColorPick: (color: string) => void
  onColorClose: () => void
  onAlignPick: (align: 'left' | 'center' | 'right') => void
  onCancel: () => void
  onConfirm: () => void
}

export function StaticTextDialog({
  t,
  titleKey,
  text,
  size,
  color,
  colorOpen,
  align,
  colorFieldRef,
  onTextChange,
  onSizeChange,
  onColorToggle,
  onColorPick,
  onColorClose,
  onAlignPick,
  onCancel,
  onConfirm,
}: StaticTextDialogProps) {
  const dialogRef = useModalDialog(onCancel, { escape: !colorOpen })
  return (
    <div className="pdf-modal-mask" onClick={onCancel}>
      <div ref={dialogRef} className="pdf-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pdf-modal-title">{t(titleKey)}</div>
        <textarea
          className="pdf-modal-textarea"
          value={text}
          placeholder={t('formAddTextPlaceholder')}
          autoFocus
          onChange={(e) => onTextChange(e.target.value)}
        />
        <label className="pdf-field">
          <span>{t('formTextSize')}</span>
          <input
            className="pdf-modal-input"
            type="number"
            min={6}
            max={72}
            value={size}
            onChange={(e) => onSizeChange(Math.min(72, Math.max(6, Number(e.target.value) || 14)))}
          />
        </label>
        <div className="pdf-field-grid">
          <div ref={colorFieldRef} className="pdf-field pdf-color-field">
            <span>{t('formTextColor')}</span>
            <button
              type="button"
              className="pdf-color-trigger"
              aria-expanded={colorOpen}
              onClick={onColorToggle}
            >
              <span className="pdf-color-trigger-swatch" style={{ background: color }} />
              <span>{color.toUpperCase()}</span>
            </button>
            {colorOpen && (
              <ColorPickerPopover value={color} onPick={onColorPick} onClose={onColorClose} />
            )}
          </div>
          <label className="pdf-field">
            <span>{t('formTextAlign')}</span>
            <Dropdown
              className="pdf-modal-dd"
              ariaLabel={t('formTextAlign')}
              value={align}
              options={[
                { value: 'left', label: t('formAlignLeft') },
                { value: 'center', label: t('formAlignCenter') },
                { value: 'right', label: t('formAlignRight') },
              ]}
              onPick={onAlignPick}
            />
          </label>
        </div>
        <div className="pdf-modal-actions">
          <button className="pdf-modal-btn" onClick={onCancel}>
            {t('cancel')}
          </button>
          <button className="pdf-modal-btn primary" disabled={!text.trim()} onClick={onConfirm}>
            {t('ok')}
          </button>
        </div>
      </div>
    </div>
  )
}

export interface PageRangeDialogProps {
  t: TFunc
  titleKey: StringKey
  hintKey: StringKey
  pageCount: number
  value: string
  invalid: boolean
  onChange: (value: string) => void
  onCancel: () => void
  onConfirm: () => void
}

/** Shared modal for Extract / Split / Replace page range prompts */
export function PageRangeDialog({
  t,
  titleKey,
  hintKey,
  pageCount,
  value,
  invalid,
  onChange,
  onCancel,
  onConfirm,
}: PageRangeDialogProps) {
  const dialogRef = useModalDialog(onCancel)
  return (
    <div className="pdf-modal-mask" onClick={onCancel}>
      <div ref={dialogRef} className="pdf-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pdf-modal-title">{t(titleKey)}</div>
        <input
          className={`pdf-modal-input${invalid ? ' invalid' : ''}`}
          value={value}
          placeholder={t(hintKey, { total: pageCount })}
          autoFocus
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onConfirm()
            else if (e.key === 'Escape') onCancel()
          }}
        />
        <div className="pdf-modal-actions">
          <button className="pdf-modal-btn" onClick={onCancel}>
            {t('cancel')}
          </button>
          <button className="pdf-modal-btn primary" onClick={onConfirm}>
            {t('ok')}
          </button>
        </div>
      </div>
    </div>
  )
}

export interface MergePagesDialogProps {
  t: TFunc
  pageCount: number
  count: string
  countInvalid: boolean
  direction: 'horizontal' | 'vertical'
  separator: boolean
  onCountChange: (value: string) => void
  onDirectionChange: (direction: 'horizontal' | 'vertical') => void
  onSeparatorChange: (checked: boolean) => void
  onCancel: () => void
  onConfirm: () => void
}

export function MergePagesDialog({
  t,
  pageCount,
  count,
  countInvalid,
  direction,
  separator,
  onCountChange,
  onDirectionChange,
  onSeparatorChange,
  onCancel,
  onConfirm,
}: MergePagesDialogProps) {
  const dialogRef = useModalDialog(onCancel)
  return (
    <div className="pdf-modal-mask" onClick={onCancel}>
      <div ref={dialogRef} className="pdf-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pdf-modal-title">{t('mergePages')}</div>
        <div className="pdf-modal-hint">{t('mergePagesHint', { total: pageCount })}</div>
        <label className="pdf-modal-row">
          <span>{t('mergePagesCount')}</span>
          <input
            className={`pdf-modal-input${countInvalid ? ' invalid' : ''}`}
            value={count}
            autoFocus
            onChange={(e) => onCountChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onConfirm()
              else if (e.key === 'Escape') onCancel()
            }}
          />
        </label>
        <div className="pdf-modal-row">
          <span>{t('mergePagesSeq')}</span>
          <label className="pdf-modal-check">
            <input
              type="radio"
              name="merge-seq"
              checked={direction === 'horizontal'}
              onChange={() => onDirectionChange('horizontal')}
            />
            {t('seqHorizontal')}
          </label>
          <label className="pdf-modal-check">
            <input
              type="radio"
              name="merge-seq"
              checked={direction === 'vertical'}
              onChange={() => onDirectionChange('vertical')}
            />
            {t('seqVertical')}
          </label>
        </div>
        <label className="pdf-modal-check">
          <input
            type="checkbox"
            checked={separator}
            onChange={(e) => onSeparatorChange(e.target.checked)}
          />
          {t('mergePagesSeparator')}
        </label>
        <div className="pdf-modal-actions">
          <button className="pdf-modal-btn" onClick={onCancel}>
            {t('cancel')}
          </button>
          <button className="pdf-modal-btn primary" onClick={onConfirm}>
            {t('ok')}
          </button>
        </div>
      </div>
    </div>
  )
}

export interface PageSizeDialogProps {
  t: TFunc
  pageCount: number
  onApply: (w: number, h: number) => void
  onCancel: () => void
}

export function PageSizeDialog({ t, pageCount, onApply, onCancel }: PageSizeDialogProps) {
  const dialogRef = useModalDialog(onCancel)
  return (
    <div className="pdf-modal-mask" onClick={onCancel}>
      <div ref={dialogRef} className="pdf-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pdf-modal-title">{t('pageSize')}</div>
        <div className="pdf-modal-hint">{t('pageSizeHint', { total: pageCount })}</div>
        <div className="pdf-modal-actions merge-pages-options">
          {PAPER_SIZES.slice(0, 3).map((p) => (
            <button key={p.label} className="pdf-modal-btn" onClick={() => onApply(p.w, p.h)}>
              {p.label}
            </button>
          ))}
        </div>
        <div className="pdf-modal-actions merge-pages-options">
          {PAPER_SIZES.slice(3).map((p) => (
            <button key={p.label} className="pdf-modal-btn" onClick={() => onApply(p.w, p.h)}>
              {p.label}
            </button>
          ))}
        </div>
        <div className="pdf-modal-actions">
          <button className="pdf-modal-btn" onClick={onCancel}>
            {t('cancel')}
          </button>
        </div>
      </div>
    </div>
  )
}

export interface SplitGridPagesDialogProps {
  t: TFunc
  pageCount: number
  onSelect: (n: 2 | 4 | 9) => void
  onCancel: () => void
}

export function SplitGridPagesDialog({
  t,
  pageCount,
  onSelect,
  onCancel,
}: SplitGridPagesDialogProps) {
  const dialogRef = useModalDialog(onCancel)
  return (
    <div className="pdf-modal-mask" onClick={onCancel}>
      <div ref={dialogRef} className="pdf-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pdf-modal-title">{t('splitPages')}</div>
        <div className="pdf-modal-hint">{t('splitPagesHint', { total: pageCount })}</div>
        <div className="pdf-modal-actions merge-pages-options">
          {([2, 4, 9] as const).map((n) => (
            <button key={n} className="pdf-modal-btn" onClick={() => onSelect(n)}>
              {t('splitNLabel', { n })}
            </button>
          ))}
        </div>
        <div className="pdf-modal-actions">
          <button className="pdf-modal-btn" onClick={onCancel}>
            {t('cancel')}
          </button>
        </div>
      </div>
    </div>
  )
}
