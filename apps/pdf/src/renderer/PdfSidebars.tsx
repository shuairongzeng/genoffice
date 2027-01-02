import { OutlinePanel, type OutlineNode, type PendingBookmarkNode } from './OutlinePanel'
import { CommentsPanel, type CommentEntry } from './CommentsPanel'
import { ComparePanel } from './ComparePanel'
import { AttachmentsPanel, type AttachmentRow } from './AttachmentsPanel'
import type { CompareResult } from './compare-text'
import type { TFunc } from './i18n/locale'

function CollapseChevron() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m14 6-6 6 6 6" />
    </svg>
  )
}

export interface OutlineSidebarPaneProps {
  t: TFunc
  width: number
  outline: OutlineNode[]
  outlineGenerated: boolean
  canEdit: boolean
  pending: PendingBookmarkNode[] | null
  editing: boolean
  onToggleEdit: () => void
  onClose: () => void
  onGoToDest: (dest: unknown) => void
  onGoToPage: (pageIndex: number) => void
  onAdd: () => void
  onRename: (path: string, title: string) => void
  onDelete: (path: string) => void
}

export function OutlineSidebarPane({
  t,
  width,
  outline,
  outlineGenerated,
  canEdit,
  pending,
  editing,
  onToggleEdit,
  onClose,
  onGoToDest,
  onGoToPage,
  onAdd,
  onRename,
  onDelete,
}: OutlineSidebarPaneProps) {
  return (
    <div className="pdf-thumbs pdf-outline-pane" style={{ width }}>
      <div className="pdf-outline-header">
        <span>{t('outline')}</span>
        {!outlineGenerated && (
          <button
            type="button"
            className="rb-icon"
            aria-label={t('outlineEdit')}
            data-tip={t('outlineEdit')}
            disabled={!canEdit}
            onClick={onToggleEdit}
          >
            <span style={{ fontSize: 12, fontWeight: 600 }} aria-hidden="true">
              {editing ? '✓' : '✎'}
            </span>
          </button>
        )}
        <button
          type="button"
          className="rb-icon"
          aria-label={t('aiCollapsePanel')}
          data-tip={t('aiCollapsePanel')}
          onClick={onClose}
        >
          <CollapseChevron />
        </button>
      </div>
      <OutlinePanel
        outline={outline}
        note={outlineGenerated ? t('outlineGenerated') : undefined}
        label={t('outline')}
        emptyLabel={t('searchNoResults')}
        onGoToDest={onGoToDest}
        pending={pending}
        editing={editing}
        labels={{
          add: t('outlineAdd'),
          rename: t('outlineRename'),
          delete: t('outlineDelete'),
        }}
        onGoToPage={onGoToPage}
        onAdd={onAdd}
        onRename={onRename}
        onDelete={onDelete}
      />
    </div>
  )
}

export interface CommentsSidebarPaneProps {
  t: TFunc
  width: number
  entries: CommentEntry[]
  loading: boolean
  onClose: () => void
  onOpen: (entry: CommentEntry) => void
}

export function CommentsSidebarPane({
  t,
  width,
  entries,
  loading,
  onClose,
  onOpen,
}: CommentsSidebarPaneProps) {
  return (
    <div className="pdf-thumbs pdf-outline-pane" style={{ width }}>
      <div className="pdf-outline-header">
        <span>{t('commentsPanel')}</span>
        <button
          type="button"
          className="rb-icon"
          aria-label={t('aiCollapsePanel')}
          data-tip={t('aiCollapsePanel')}
          onClick={onClose}
        >
          <CollapseChevron />
        </button>
      </div>
      <CommentsPanel t={t} entries={entries} loading={loading} onOpen={onOpen} />
    </div>
  )
}

export interface CompareSidebarPaneProps {
  t: TFunc
  width: number
  result: CompareResult | null
  otherName: string | null
  busy: boolean
  onClose: () => void
  onPick: () => void
  onSwap: () => void
  onGoToPage: (pageNo: number) => void
}

export function CompareSidebarPane({
  t,
  width,
  result,
  otherName,
  busy,
  onClose,
  onPick,
  onSwap,
  onGoToPage,
}: CompareSidebarPaneProps) {
  return (
    <div className="pdf-thumbs" style={{ width }}>
      <div className="pdf-outline-header">
        <span>{t('compare')}</span>
        <button
          type="button"
          className="rb-icon"
          aria-label={t('aiCollapsePanel')}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <ComparePanel
        t={t}
        result={result}
        otherName={otherName}
        busy={busy}
        onPick={onPick}
        onSwap={onSwap}
        onGoToPage={onGoToPage}
      />
    </div>
  )
}

export interface AttachmentsSidebarPaneProps {
  t: TFunc
  width: number
  rows: AttachmentRow[]
  onClose: () => void
  onAdd: () => void
  onExport: (row: AttachmentRow) => void
  onToggleRemove: (row: AttachmentRow) => void
}

export function AttachmentsSidebarPane({
  t,
  width,
  rows,
  onClose,
  onAdd,
  onExport,
  onToggleRemove,
}: AttachmentsSidebarPaneProps) {
  return (
    <div className="pdf-thumbs" style={{ width }}>
      <div className="pdf-outline-header">
        <span>{t('attachments')}</span>
        <button
          type="button"
          className="rb-icon"
          aria-label={t('aiCollapsePanel')}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <AttachmentsPanel
        t={t}
        rows={rows}
        onAdd={onAdd}
        onExport={onExport}
        onToggleRemove={onToggleRemove}
      />
    </div>
  )
}
