/**
 * Shared runtime snapshot for the Knowledge Base real-time folder watcher and
 * offline local OCR pipeline. Kept free of Node/Electron imports so main,
 * preload, and renderer all consume the same contract.
 */
export interface KbWatchOcrStats {
  indexed: number
  skippedUnchanged: number
  removed: number
  ocrCompleted: number
  ocrFallbacks: number
  errors: number
  blockedEscapes: number
}

export interface KbWatchOcrStatus {
  watching: boolean
  rootCount: number
  pendingEvents: number
  ocrActive: number
  ocrQueued: number
  ocrAvailable: boolean
  lastSyncAt: number | null
  lastEventAt: number | null
  stats: KbWatchOcrStats
}

export function emptyKbWatchOcrStatus(): KbWatchOcrStatus {
  return {
    watching: false,
    rootCount: 0,
    pendingEvents: 0,
    ocrActive: 0,
    ocrQueued: 0,
    ocrAvailable: false,
    lastSyncAt: null,
    lastEventAt: null,
    stats: {
      indexed: 0,
      skippedUnchanged: 0,
      removed: 0,
      ocrCompleted: 0,
      ocrFallbacks: 0,
      errors: 0,
      blockedEscapes: 0,
    },
  }
}
