/**
 * Shared IPC contract for Cross-Document Live Linked Blocks.
 * Safe to import from main, preload, and renderer processes.
 */
export type {
  LiveLinkCellRange,
  LiveLinkEntry,
  LiveLinkErrorCode,
  LiveLinkHostKind,
  LiveLinkManifest,
  LiveLinkStatus,
  LiveLinkSummary,
  LiveLinkTargetType,
  LiveLinkValidationResult,
} from '@genoffice/electron-utils/live-link-manifest'

import type {
  LiveLinkEntry,
  LiveLinkErrorCode,
  LiveLinkHostKind,
  LiveLinkManifest,
  LiveLinkStatus,
  LiveLinkSummary,
  LiveLinkTargetType,
} from '@genoffice/electron-utils/live-link-manifest'

export const LIVE_LINK_CHANNELS = {
  list: 'live-links:list',
  register: 'live-links:register',
  remove: 'live-links:remove',
  pickSource: 'live-links:pick-source',
  checkAll: 'live-links:check-all',
  refreshOne: 'live-links:refresh-one',
  refreshAll: 'live-links:refresh-all',
  cancel: 'live-links:cancel',
  changed: 'live-links:changed',
} as const

export interface LiveLinkRegisterRequest {
  readonly documentKey: string
  readonly hostKind: LiveLinkHostKind
  readonly documentPath?: string
  readonly label?: string
  readonly sourcePath: string
  readonly sheetName: string
  readonly targetType: LiveLinkTargetType
  readonly range?: string
  readonly chartId?: string
}

export interface LiveLinkRegisterResult {
  readonly ok: boolean
  readonly entry?: LiveLinkEntry
  readonly manifest?: LiveLinkManifest
  readonly errorCode?: LiveLinkErrorCode
  readonly errorMessage?: string
}

export interface LiveLinkListResult {
  readonly documentKey: string
  readonly hostKind: LiveLinkHostKind
  readonly links: readonly LiveLinkEntry[]
  readonly summary: LiveLinkSummary
  readonly updatedAt: string
}

export interface LiveLinkCheckItem {
  readonly linkId: string
  readonly status: LiveLinkStatus
  readonly previousHash: string
  readonly nextHash?: string
  readonly changed: boolean
  readonly errorCode?: LiveLinkErrorCode
  readonly errorMessage?: string
  readonly formulaRiskCount?: number
  readonly checkedAt: string
}

export interface LiveLinkCheckAllResult {
  readonly documentKey: string
  readonly items: readonly LiveLinkCheckItem[]
  readonly summary: LiveLinkSummary
  readonly manifest: LiveLinkManifest
  readonly aborted: boolean
}

export interface LiveLinkRefreshItem {
  readonly linkId: string
  readonly ok: boolean
  readonly status: LiveLinkStatus
  readonly changed: boolean
  readonly preservedSnapshot: boolean
  readonly previousHash: string
  readonly nextHash: string
  readonly errorCode?: LiveLinkErrorCode
  readonly errorMessage?: string
  readonly formulaRiskCount: number
  readonly entry: LiveLinkEntry
}

export interface LiveLinkRefreshOneResult extends LiveLinkRefreshItem {
  readonly documentKey: string
  readonly writes: number
  readonly coalesced: boolean
  readonly manifest: LiveLinkManifest
}

export interface LiveLinkRefreshAllResult {
  readonly documentKey: string
  readonly items: readonly LiveLinkRefreshItem[]
  readonly updatedCount: number
  readonly unchangedCount: number
  readonly failedCount: number
  readonly aborted: boolean
  readonly writes: number
  readonly coalesced: boolean
  readonly summary: LiveLinkSummary
  readonly manifest: LiveLinkManifest
}

export interface LiveLinkChangedEvent {
  readonly documentKey: string
  readonly hostKind: LiveLinkHostKind
  readonly links: readonly LiveLinkEntry[]
  readonly summary: LiveLinkSummary
  readonly updatedAt: string
}
