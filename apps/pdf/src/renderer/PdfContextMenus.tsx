import type { RefObject } from 'react'
import type { Arrange } from './app-helpers'
import type { TFunc } from './i18n/locale'

export interface ThumbContextMenuProps {
  t: TFunc
  menuRef: RefObject<HTMLDivElement | null>
  x: number
  y: number
  inGap: boolean
  pageCount: number
  onRotateLeft: () => void
  onRotateRight: () => void
  onDelete: () => void
  onExtract: () => void
  onInsertPdf: () => void
  onInsertBlank: () => void
}

export function ThumbContextMenu({
  t,
  menuRef,
  x,
  y,
  inGap,
  pageCount,
  onRotateLeft,
  onRotateRight,
  onDelete,
  onExtract,
  onInsertPdf,
  onInsertBlank,
}: ThumbContextMenuProps) {
  return (
    <div ref={menuRef} className="thumb-menu file-menu" style={{ left: x, top: y }}>
      {!inGap && (
        <>
          <button onClick={onRotateLeft}>{t('rotateLeft')}</button>
          <button onClick={onRotateRight}>{t('rotateRight')}</button>
          <button disabled={pageCount <= 1} onClick={onDelete}>
            {t('deletePage')}
          </button>
          <button onClick={onExtract}>{t('extractPage')}</button>
        </>
      )}
      <button onClick={onInsertPdf}>{t('insertPdf')}</button>
      <button onClick={onInsertBlank}>{t('insertBlankPage')}</button>
    </div>
  )
}

export interface FormContextMenuProps {
  t: TFunc
  menuRef: RefObject<HTMLDivElement | null>
  x: number
  y: number
  hasField: boolean
  selectedCount: number
  hasClipboard: boolean
  arrangeItems: readonly [Arrange, string, number][]
  onProperties: () => void
  onCopy: () => void
  onDuplicate: () => void
  onPaste: () => void
  onArrange: (how: Arrange) => void
  onDelete: () => void
}

export function FormContextMenu({
  t,
  menuRef,
  x,
  y,
  hasField,
  selectedCount,
  hasClipboard,
  arrangeItems,
  onProperties,
  onCopy,
  onDuplicate,
  onPaste,
  onArrange,
  onDelete,
}: FormContextMenuProps) {
  return (
    <div ref={menuRef} className="thumb-menu file-menu" style={{ left: x, top: y }}>
      {hasField && (
        <>
          <button disabled={selectedCount !== 1} onClick={onProperties}>
            {t('formDesignProperties')}
          </button>
          <button onClick={onCopy}>{t('formDesignCopy')}</button>
          <button onClick={onDuplicate}>{t('formDesignDuplicate')}</button>
        </>
      )}
      <button disabled={!hasClipboard} onClick={onPaste}>
        {t('formDesignPaste')}
      </button>
      {hasField && (
        <>
          <div className="thumb-menu-sep" />
          {arrangeItems.map(([how, label, min]) => (
            <button key={how} disabled={selectedCount < min} onClick={() => onArrange(how)}>
              {label}
            </button>
          ))}
          <div className="thumb-menu-sep" />
          <button onClick={onDelete}>{t('formDesignDelete')}</button>
        </>
      )}
    </div>
  )
}
