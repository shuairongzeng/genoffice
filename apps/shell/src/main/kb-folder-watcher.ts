/**
 * Real-time incremental Knowledge Base folder watcher.
 *
 * Combines debounced recursive fs.watch (with PerFolderWatch fallback where
 * native recursive watch is unavailable) and a periodic fallback poll guard to
 * catch missed events on network shares or burst renames.
 *
 * Efficiency and safety guarantees:
 * - Fast stat gate (mtimeMs + sizeBytes) skips unchanged files without I/O.
 * - Streaming SHA-256 content fingerprinting skips reindex/OCR when a file is
 *   re-saved with byte-identical contents.
 * - Rejects symlinks and any path escaping watched roots (reusing
 *   kbAgentPathAllows when a caller provides scope sources).
 * - Coalesces burst rename/delete events and guarantees deletion idempotency.
 * - dispose() cancels timers, aborts in-flight hashing/OCR, and closes every
 *   FSWatcher/PerFolderWatch handle with zero leaks.
 */
import { createHash } from 'node:crypto'
import { createReadStream, realpathSync, watch, type FSWatcher } from 'node:fs'
import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { isHiddenEntry, isSupportedTreeFile } from './folder-tree'
import { isUnderAnyRoot, kbAgentPathAllows } from './knowledge-base'
import { PerFolderWatch } from './per-folder-watch'
import {
  isOcrImagePath,
  isPdfPath,
  KbLocalOcrService,
  splitPdfPageTexts,
} from './kb-local-ocr'
import { parseFileToText } from '@genoffice/file-parse'
import { MAX_BODY_CHARS } from './file-index/extract'
import type { IndexStatus } from './file-index/store'
import type { KbWatchOcrStatus } from '../shared/kb-watch-ocr'

export const KB_WATCH_DEFAULT_DEBOUNCE_MS = 350
export const KB_WATCH_DEFAULT_POLL_MS = 30_000
export const KB_WATCH_MAX_DEPTH = 16
export const KB_WATCH_MAX_FILES_PER_ROOT = 10_000

export interface KbFileFingerprint {
  mtimeMs: number
  sizeBytes: number
  sha256: string
}

export interface KbSyncSummary {
  indexed: number
  skippedUnchanged: number
  removed: number
  ocrCompleted: number
  ocrFallbacks: number
  errors: number
  blockedEscapes: number
  aborted: boolean
}

export interface KbFolderWatcherOptions {
  /** Initial watched root directories. */
  roots: readonly string[]
  /** Debounce interval in ms for coalescing bursts of fs.watch events. */
  debounceMs?: number
  /** Periodic fallback poll interval in ms (0 disables polling). */
  pollIntervalMs?: number
  /** Max directory recursion depth during scan/poll. */
  maxDepth?: number
  /** Optional local OCR service for images and textless PDF pages. */
  ocr?: KbLocalOcrService
  /** Optional text extractor for non-image files (e.g. parseFileToText). */
  extractText?: (filePath: string, signal: AbortSignal) => Promise<string | null>
  /**
   * Optional path-scope guard overriding the default symlink + root-prefix
   * guard. Callers may wire kbAgentPathAllows directly here.
   */
  pathAllows?: (filePath: string, watchedRoots: readonly string[]) => Promise<boolean>
  /** Persist one added/updated file into the index store. */
  upsert: (
    meta: { path: string; mtimeMs: number; sizeBytes: number; sha256: string },
    text: string | null,
    status: IndexStatus,
  ) => Promise<void>
  /** Remove deleted paths from the index store (called only for tracked paths). */
  remove: (paths: readonly string[]) => Promise<void>
  /** Optional hook notified when live watcher/OCR status changes. */
  onStatusChange?: (status: KbWatchOcrStatus) => void
  /** Override native recursive watch detection (for tests). */
  usePerFolderWatch?: boolean
}

function hasNativeRecursiveWatch(): boolean {
  return process.platform === 'win32' || process.platform === 'darwin'
}

/** Compute SHA-256 of a file via streaming reads; aborts cleanly mid-file. */
export function computeFileSha256(filePath: string, signal?: AbortSignal): Promise<string> {
  return new Promise<string>((resolveHash, rejectHash) => {
    if (signal?.aborted) {
      rejectHash(new Error('hash aborted'))
      return
    }
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    let done = false

    const finish = (fn: () => void) => {
      if (done) return
      done = true
      signal?.removeEventListener('abort', onAbort)
      fn()
    }

    const onAbort = () => {
      stream.destroy()
      finish(() => rejectHash(new Error('hash aborted')))
    }

    signal?.addEventListener('abort', onAbort, { once: true })
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', (err) => finish(() => rejectHash(err)))
    stream.on('end', () => finish(() => resolveHash(hash.digest('hex'))))
  })
}

/**
 * Default scope/symlink escape check: rejects relative paths, NUL bytes,
 * symlinks (via lstat), and any realpath outside `watchedRoots`, then runs
 * `kbAgentPathAllows` to verify consistency with the shared KB path gate.
 */
export async function defaultKbWatchPathAllows(
  filePath: string,
  watchedRoots: readonly string[],
): Promise<boolean> {
  if (!filePath || filePath.includes('\0') || !isAbsolute(filePath)) return false
  if (!isUnderAnyRoot(filePath, watchedRoots)) return false
  const lst = await lstat(filePath).catch(() => null)
  if (!lst || lst.isSymbolicLink() || !lst.isFile()) return false
  const real = await realpath(filePath).catch(() => null)
  if (!real || !isUnderAnyRoot(real, watchedRoots)) return false
  const realRoots = watchedRoots
  return kbAgentPathAllows(filePath, {
    indexHas: () => false,
    starred: [],
    recents: [],
    aliases: [],
    insideAnyRoot: (candidate) => isUnderAnyRoot(candidate, realRoots),
    scope: 'folders',
    scopeFolders: realRoots,
    statFile: () => ({ isFile: () => true }),
  })
}

function emptySummary(aborted = false): KbSyncSummary {
  return {
    indexed: 0,
    skippedUnchanged: 0,
    removed: 0,
    ocrCompleted: 0,
    ocrFallbacks: 0,
    errors: 0,
    blockedEscapes: 0,
    aborted,
  }
}

function mergeSummary(target: KbSyncSummary, delta: KbSyncSummary): void {
  target.indexed += delta.indexed
  target.skippedUnchanged += delta.skippedUnchanged
  target.removed += delta.removed
  target.ocrCompleted += delta.ocrCompleted
  target.ocrFallbacks += delta.ocrFallbacks
  target.errors += delta.errors
  target.blockedEscapes += delta.blockedEscapes
  if (delta.aborted) target.aborted = true
}

function canonicalizeRootPath(raw: string): string {
  const resolved = resolve(raw)
  try {
    return realpathSync.native(resolved)
  } catch {
    return resolved
  }
}

export class KbFolderWatcher {
  private readonly debounceMs: number
  private readonly pollIntervalMs: number
  private readonly maxDepth: number
  private readonly ocr?: KbLocalOcrService
  private readonly extractText?: (filePath: string, signal: AbortSignal) => Promise<string | null>
  private readonly pathAllows: (filePath: string, watchedRoots: readonly string[]) => Promise<boolean>
  private readonly upsertFn: KbFolderWatcherOptions['upsert']
  private readonly removeFn: KbFolderWatcherOptions['remove']
  private readonly onStatusChange?: (status: KbWatchOcrStatus) => void
  private readonly usePerFolderWatch: boolean

  private roots: string[] = []
  private readonly watchers = new Map<string, FSWatcher | PerFolderWatch>()
  private readonly fingerprints = new Map<string, KbFileFingerprint>()
  private readonly pendingPaths = new Set<string>()
  private pendingFullScan = false
  private debounceTimer: NodeJS.Timeout | null = null
  private pollTimer: NodeJS.Timeout | null = null
  private syncController: AbortController | null = null
  private draining = false
  private rerunRequested = false
  private disposed = false
  private lastSyncAt: number | null = null
  private lastEventAt: number | null = null
  private readonly totals = {
    indexed: 0,
    skippedUnchanged: 0,
    removed: 0,
    ocrCompleted: 0,
    ocrFallbacks: 0,
    errors: 0,
    blockedEscapes: 0,
  }

  constructor(opts: KbFolderWatcherOptions) {
    this.debounceMs =
      opts.debounceMs !== undefined && Number.isFinite(opts.debounceMs)
        ? Math.max(10, Math.floor(opts.debounceMs))
        : KB_WATCH_DEFAULT_DEBOUNCE_MS
    this.pollIntervalMs =
      opts.pollIntervalMs !== undefined && Number.isFinite(opts.pollIntervalMs)
        ? Math.max(0, Math.floor(opts.pollIntervalMs))
        : KB_WATCH_DEFAULT_POLL_MS
    this.maxDepth =
      opts.maxDepth !== undefined && Number.isFinite(opts.maxDepth)
        ? Math.max(1, Math.floor(opts.maxDepth))
        : KB_WATCH_MAX_DEPTH
    this.ocr = opts.ocr
    this.extractText = opts.extractText
    this.pathAllows = opts.pathAllows ?? defaultKbWatchPathAllows
    this.upsertFn = opts.upsert
    this.removeFn = opts.remove
    this.onStatusChange = opts.onStatusChange
    this.usePerFolderWatch = opts.usePerFolderWatch ?? !hasNativeRecursiveWatch()

    this.setRoots(opts.roots)
    this.startPollGuard()
  }

  isDisposed(): boolean {
    return this.disposed
  }

  activeWatcherCount(): number {
    return this.watchers.size
  }

  getRoots(): string[] {
    return [...this.roots]
  }

  getStatus(): KbWatchOcrStatus {
    const ocrSnap = this.ocr?.snapshot()
    return {
      watching: !this.disposed && this.watchers.size > 0,
      rootCount: this.roots.length,
      pendingEvents: this.pendingPaths.size,
      ocrActive: ocrSnap?.active ?? 0,
      ocrQueued: ocrSnap?.queued ?? 0,
      ocrAvailable: ocrSnap?.available ?? false,
      lastSyncAt: this.lastSyncAt,
      lastEventAt: this.lastEventAt,
      stats: { ...this.totals },
    }
  }

  private emitStatus(): void {
    try {
      this.onStatusChange?.(this.getStatus())
    } catch {
      // A failing UI/listener callback must never break watcher lifecycle or dispose().
    }
  }

    /** Replace the watched root set cleanly; idempotent for unchanged roots. */
  setRoots(nextRoots: readonly string[]): void {
    if (this.disposed) return
    const normalized = new Set<string>()
    for (const raw of nextRoots) {
      if (typeof raw !== 'string' || !raw.trim() || !isAbsolute(raw)) continue
      normalized.add(canonicalizeRootPath(raw))
    }
    this.roots = [...normalized].sort()

    for (const [root, watcher] of this.watchers) {
      if (normalized.has(root)) continue
      try {
        watcher.close()
      } catch {
        // Ignore already-closed handles.
      }
      this.watchers.delete(root)
    }

    for (const root of this.roots) {
      if (this.watchers.has(root)) continue
      this.openWatcher(root)
    }

    // Prune fingerprints that no longer fall under any watched root.
    for (const tracked of [...this.fingerprints.keys()]) {
      if (!isUnderAnyRoot(tracked, this.roots)) {
        this.fingerprints.delete(tracked)
      }
    }
    this.emitStatus()
  }

  private openWatcher(root: string): void {
    try {
      const watcher = this.usePerFolderWatch
        ? new PerFolderWatch(root, (rel) => this.handleEvent(root, rel))
        : watch(root, { recursive: true, persistent: false }, (_event, filename) => {
            this.handleEvent(root, filename == null ? null : filename.toString())
          })
      watcher.on('error', () => {
        if (this.watchers.get(root) !== watcher) return
        try {
          watcher.close()
        } catch {
          // Ignore close failure on errored watcher.
        }
        this.watchers.delete(root)
        this.emitStatus()
      })
      this.watchers.set(root, watcher)
    } catch {
      // Missing/unwatchable root: fallback poll guard covers recovery.
    }
  }

  private startPollGuard(): void {
    if (this.pollIntervalMs <= 0 || this.disposed) return
    this.pollTimer = setInterval(() => {
      if (this.disposed) return
      this.pendingFullScan = true
      void this.flush()
    }, this.pollIntervalMs)
    this.pollTimer.unref?.()
  }

  private handleEvent(root: string, rel: string | null): void {
    if (this.disposed) return
    this.lastEventAt = Date.now()
    if (!rel) {
      this.pendingFullScan = true
    } else if (rel.includes('\0')) {
      this.totals.blockedEscapes += 1
      this.emitStatus()
      return
    } else {
      const fullPath = resolve(join(root, rel))
      if (!isUnderAnyRoot(fullPath, [root])) {
        this.totals.blockedEscapes += 1
        this.emitStatus()
        return
      }
      this.pendingPaths.add(fullPath)
    }
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      void this.flush()
    }, this.debounceMs)
    this.debounceTimer.unref?.()
    this.emitStatus()
  }

  /** Run an immediate full incremental scan across all watched roots. */
  async syncNow(): Promise<KbSyncSummary> {
    if (this.disposed) return emptySummary(true)
    this.pendingFullScan = true
    return await this.flush()
  }

  /** Cancel pending debounce and flush queued events immediately. */
  async flush(): Promise<KbSyncSummary> {
    if (this.disposed) return emptySummary(true)
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.draining) {
      this.rerunRequested = true
      return emptySummary(false)
    }

    const total = emptySummary(false)
    this.draining = true
    const controller = new AbortController()
    this.syncController = controller

    try {
      do {
        this.rerunRequested = false
        const doFull = this.pendingFullScan
        this.pendingFullScan = false
        const batch = [...this.pendingPaths]
        this.pendingPaths.clear()

        const delta = doFull
          ? await this.runFullScan(controller.signal)
          : await this.runBatch(batch, controller.signal)
        mergeSummary(total, delta)
      } while (this.rerunRequested && !this.disposed && !controller.signal.aborted)
      if (!controller.signal.aborted && !this.disposed) {
        this.lastSyncAt = Date.now()
      }
    } finally {
      if (this.syncController === controller) this.syncController = null
      this.draining = false
      this.emitStatus()
    }
    return total
  }

  private async runFullScan(signal: AbortSignal): Promise<KbSyncSummary> {
    const summary = emptySummary(false)
    const seen = new Set<string>()
    const rootSnapshot = [...this.roots]

    for (const root of rootSnapshot) {
      if (signal.aborted || this.disposed) {
        summary.aborted = true
        return summary
      }
      const rootReal = await realpath(root).catch(() => null)
      if (!rootReal) continue
      const candidates: string[] = []
      await this.walkDir(rootReal, rootReal, 0, candidates, summary, signal)
      for (const filePath of candidates) {
        if (signal.aborted || this.disposed) {
          summary.aborted = true
          return summary
        }
        seen.add(filePath)
        await this.processFile(filePath, [rootReal], summary, signal)
      }
    }

    // Remove tracked paths that vanished on disk (idempotent: only tracked paths).
    const gone: string[] = []
    for (const tracked of this.fingerprints.keys()) {
      if (!seen.has(tracked)) gone.push(tracked)
    }
    if (gone.length > 0 && !signal.aborted && !this.disposed) {
      await this.removeTracked(gone, summary)
    }
    return summary
  }

  private async runBatch(paths: readonly string[], signal: AbortSignal): Promise<KbSyncSummary> {
    const summary = emptySummary(false)
    const realRoots = await this.resolveRealRoots()
    const toRemove: string[] = []
    const dirEvents: string[] = []

    for (const rawPath of paths) {
      if (signal.aborted || this.disposed) {
        summary.aborted = true
        return summary
      }
      const lst = await lstat(rawPath).catch(() => null)
      if (!lst) {
        // File vanished: only remove if we actually tracked it (or children if it was a dir).
        if (this.fingerprints.has(rawPath)) {
          toRemove.push(rawPath)
        } else {
          for (const tracked of this.fingerprints.keys()) {
            if (isUnderAnyRoot(tracked, [rawPath])) toRemove.push(tracked)
          }
        }
        continue
      }
      if (lst.isSymbolicLink()) {
        summary.blockedEscapes += 1
        this.totals.blockedEscapes += 1
        continue
      }
      if (lst.isDirectory()) {
        dirEvents.push(rawPath)
        continue
      }
      if (!lst.isFile() || !this.isIndexableName(rawPath)) continue
      const realFile = await realpath(rawPath).catch(() => rawPath)
      await this.processFile(realFile, realRoots, summary, signal)
    }

    if (toRemove.length > 0 && !signal.aborted && !this.disposed) {
      const uniqueGone = [...new Set(toRemove)]
      await this.removeTracked(uniqueGone, summary)
    }
    if (dirEvents.length > 0 && !signal.aborted && !this.disposed) {
      // A directory rename/create can introduce or hide nested files atomically.
      const full = await this.runFullScan(signal)
      mergeSummary(summary, full)
    }
    return summary
  }

  private async resolveRealRoots(): Promise<string[]> {
    const out: string[] = []
    for (const root of this.roots) {
      const real = await realpath(root).catch(() => null)
      out.push(real ?? root)
    }
    return out
  }

  private isIndexableName(filePath: string): boolean {
    const name = basename(filePath)
    if (name.startsWith('.') || name.startsWith('~$')) return false
    return isSupportedTreeFile(name) || isOcrImagePath(name)
  }

  private async walkDir(
    rootReal: string,
    dir: string,
    depth: number,
    out: string[],
    summary: KbSyncSummary,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted || this.disposed || depth > this.maxDepth) return
    if (out.length >= KB_WATCH_MAX_FILES_PER_ROOT) return
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null)
    if (!entries) return
    for (const entry of entries) {
      if (signal.aborted || this.disposed) return
      if (out.length >= KB_WATCH_MAX_FILES_PER_ROOT) return
      const full = join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        summary.blockedEscapes += 1
        this.totals.blockedEscapes += 1
        continue
      }
      if (entry.isDirectory()) {
        if (isHiddenEntry(dir, entry.name, true)) continue
        await this.walkDir(rootReal, full, depth + 1, out, summary, signal)
        continue
      }
      if (!entry.isFile()) continue
      if (isHiddenEntry(dir, entry.name, false)) continue
      if (!this.isIndexableName(full)) continue
      out.push(full)
    }
  }

  private async removeTracked(paths: readonly string[], summary: KbSyncSummary): Promise<void> {
    const existing = paths.filter((p) => this.fingerprints.has(p))
    if (existing.length === 0) return
    try {
      await this.removeFn(existing)
      // Delete fingerprints only after removeFn commits so transient errors retry on next sync.
      for (const p of existing) this.fingerprints.delete(p)
      summary.removed += existing.length
      this.totals.removed += existing.length
    } catch {
      summary.errors += 1
      this.totals.errors += 1
    }
  }

  private async processFile(
    filePath: string,
    allowedRoots: readonly string[],
    summary: KbSyncSummary,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted || this.disposed) {
      summary.aborted = true
      return
    }
    const allowed = await this.pathAllows(filePath, allowedRoots).catch(() => false)
    if (!allowed) {
      summary.blockedEscapes += 1
      this.totals.blockedEscapes += 1
      return
    }

    const st = await stat(filePath).catch(() => null)
    if (!st || !st.isFile()) return

    const prev = this.fingerprints.get(filePath)
    // Fast path: identical mtimeMs + sizeBytes avoids reading file contents.
    if (prev && prev.mtimeMs === st.mtimeMs && prev.sizeBytes === st.size) {
      summary.skippedUnchanged += 1
      this.totals.skippedUnchanged += 1
      return
    }

    let sha256: string
    try {
      sha256 = await computeFileSha256(filePath, signal)
    } catch (err) {
      if (signal.aborted || this.disposed) {
        summary.aborted = true
        return
      }
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        await this.removeTracked([filePath], summary)
        return
      }
      summary.errors += 1
      this.totals.errors += 1
      return
    }

    // Content hash path: re-saving identical bytes triggers zero OCR/reindex.
    if (prev && prev.sha256 === sha256) {
      this.fingerprints.set(filePath, { mtimeMs: st.mtimeMs, sizeBytes: st.size, sha256 })
      summary.skippedUnchanged += 1
      this.totals.skippedUnchanged += 1
      return
    }

    let text: string | null = null
    let status: IndexStatus = 'name-only'

    try {
      if (isOcrImagePath(filePath)) {
        if (this.ocr) {
          const ocrRes = await this.ocr.ocrImageFile(filePath, { signal })
          if (signal.aborted || this.disposed || ocrRes.status === 'aborted') {
            summary.aborted = true
            return
          }
          if (ocrRes.ok) {
            text = ocrRes.text || null
            status = ocrRes.text ? 'ok' : 'name-only'
            summary.ocrCompleted += 1
            this.totals.ocrCompleted += 1
          } else if (ocrRes.status === 'ocr-unavailable') {
            status = 'name-only'
            summary.ocrFallbacks += 1
            this.totals.ocrFallbacks += 1
          } else {
            status = 'error'
            summary.errors += 1
            this.totals.errors += 1
          }
        } else {
          status = 'name-only'
          summary.ocrFallbacks += 1
          this.totals.ocrFallbacks += 1
        }
      } else {
        const extracted = this.extractText ? await this.extractText(filePath, signal) : null
        if (signal.aborted || this.disposed) {
          summary.aborted = true
          return
        }
        if (isPdfPath(filePath) && this.ocr && extracted !== null) {
          const pageTexts = splitPdfPageTexts(extracted).map((p) => p.text)
          const pdfRes = await this.ocr.ocrPdfPages(filePath, pageTexts, { signal })
          if (signal.aborted || this.disposed || pdfRes.status === 'aborted') {
            summary.aborted = true
            return
          }
          if (pdfRes.ocrPages.length > 0) {
            text = pdfRes.text
            summary.ocrCompleted += pdfRes.ocrPages.length
            this.totals.ocrCompleted += pdfRes.ocrPages.length
          } else {
            text = extracted
            if (pdfRes.fallbackPages.length > 0) {
              summary.ocrFallbacks += pdfRes.fallbackPages.length
              this.totals.ocrFallbacks += pdfRes.fallbackPages.length
            }
          }
          status = text && text.trim().length > 0 ? 'ok' : 'name-only'
        } else if (extracted !== null) {
          text = extracted
          status = extracted.trim().length > 0 ? 'ok' : 'name-only'
        } else {
          status = 'name-only'
        }
      }

      if (signal.aborted || this.disposed) {
        summary.aborted = true
        return
      }
      await this.upsertFn({ path: filePath, mtimeMs: st.mtimeMs, sizeBytes: st.size, sha256 }, text, status)
      this.fingerprints.set(filePath, { mtimeMs: st.mtimeMs, sizeBytes: st.size, sha256 })
      summary.indexed += 1
      this.totals.indexed += 1
    } catch {
      if (signal.aborted || this.disposed) {
        summary.aborted = true
        return
      }
      summary.errors += 1
      this.totals.errors += 1
    }
  }

  /**
   * Release every timer, abort in-flight hashing/OCR, and close every
   * FSWatcher/PerFolderWatch handle. Safe to call multiple times.
   */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    this.pendingPaths.clear()
    this.pendingFullScan = false
    this.syncController?.abort()
    this.syncController = null
    this.ocr?.dispose()
    for (const watcher of this.watchers.values()) {
      try {
        watcher.close()
      } catch {
        // Ignore close errors during teardown.
      }
    }
    this.watchers.clear()
    this.emitStatus()
  }
}

/**
 * Convenience factory wiring a KbFolderWatcher to the shell's lazy IndexStore
 * and local OCR service with minimal host glue.
 */
export function createKbIndexWatcher(deps: {
  roots: readonly string[]
  getStore: () => {
    upsert: (
      meta: { path: string; mtimeMs: number; sizeBytes: number },
      text: string | null,
      status: IndexStatus,
    ) => Promise<void>
    remove: (paths: readonly string[]) => Promise<void>
  } | null
  ocr?: KbLocalOcrService
  onUpdated?: () => void
}): KbFolderWatcher {
  const ocr = deps.ocr ?? new KbLocalOcrService()
  return new KbFolderWatcher({
    roots: deps.roots,
    ocr,
    extractText: async (filePath) => {
      const parsed = await parseFileToText(filePath, {
        maxChars: MAX_BODY_CHARS,
        pdfPageMarkers: true,
      })
      if (!parsed.ok || parsed.kind !== 'text') return null
      return parsed.text ?? null
    },
    upsert: async (meta, text, status) => {
      const store = deps.getStore()
      if (!store) return
      await store.upsert(
        { path: meta.path, mtimeMs: meta.mtimeMs, sizeBytes: meta.sizeBytes },
        text,
        status,
      )
      deps.onUpdated?.()
    },
    remove: async (paths) => {
      const store = deps.getStore()
      if (!store) return
      await store.remove(paths)
      deps.onUpdated?.()
    },
  })
}
