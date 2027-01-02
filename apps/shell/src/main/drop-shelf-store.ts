/**
 * Persistent staging store for the Desktop Drop Shelf widget.
 *
 * Security & durability invariants:
 * - Atomic temp-write + fsync + rename with owner-only `0o600` permissions.
 * - Safe JSON recovery (corrupt files, bad shapes, or prototype-pollution keys
 *   reset cleanly to an empty shelf without crashing the shell).
 * - Strict caps: max item count (`DROP_SHELF_MAX_ITEMS`) and 500 KB snippet limit.
 * - Safe URL and file-path validation (blocks `javascript:`, `data:`, `file:`,
 *   UNC/device paths, and control bytes).
 * - Content/path SHA-256 deduplication and TTL expiration cleanup.
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, normalize } from 'node:path'
import {
  classifyDropInput,
  deriveDropShelfLabel,
  DROP_SHELF_DEFAULT_TTL_MS,
  DROP_SHELF_MAX_ITEMS,
  DROP_SHELF_MAX_LABEL_CHARS,
  DROP_SHELF_MAX_PATH_CHARS,
  DROP_SHELF_MAX_SNIPPET_BYTES,
  DROP_SHELF_MAX_TTL_MS,
  DROP_SHELF_MIN_TTL_MS,
  isValidShelfFilePathSyntax,
  sanitizeDropUrl,
  utf8ByteLength,
  type DropShelfActionResult,
  type DropShelfAddInput,
  type DropShelfAddResult,
  type DropShelfClearOptions,
  type DropShelfItem,
  type DropShelfItemKind,
} from '../shared/desktop-widgets-api'
import { atomicWriteSecureFile } from './butler/butler-secure-write'

const DROP_SHELF_FILENAME = 'drop-shelf.json'
const STORE_VERSION = 1
const VALID_KINDS = new Set<DropShelfItemKind>(['text', 'url', 'file'])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

interface PersistedShelfFile {
  readonly version: 1
  readonly items: readonly DropShelfItem[]
  readonly updatedAt: number
}

export interface DropShelfStoreOptions {
  readonly filePath?: string
  readonly now?: () => number
  readonly exists?: (path: string) => boolean
  readonly maxItems?: number
  readonly maxSnippetBytes?: number
  readonly defaultTtlMs?: number
}

export interface DropShelfStore {
  readonly filePath: string
  list(): DropShelfItem[]
  get(id: string): DropShelfItem | null
  add(input: unknown): Promise<DropShelfAddResult>
  remove(id: unknown): Promise<DropShelfActionResult>
  clear(options?: DropShelfClearOptions): Promise<DropShelfActionResult>
  pruneExpired(): Promise<DropShelfActionResult>
}

/** Resolve the persisted Drop Shelf JSON path inside `userDataDir`. */
export function dropShelfFilePath(userDataDir: string): string {
  return join(userDataDir, DROP_SHELF_FILENAME)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function safeJsonReviver(key: string, value: unknown): unknown {
  if (FORBIDDEN_KEYS.has(key)) return undefined
  return value
}

function normalizePathForHash(filePath: string): string {
  const cleaned = normalize(filePath.trim())
  return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned
}

/** Compute a deterministic SHA-256 deduplication hash for a shelf entry. */
export function computeDropShelfHash(kind: DropShelfItemKind, content: string): string {
  const key = kind === 'file' ? `file:${normalizePathForHash(content)}` : `${kind}:${content}`
  return createHash('sha256').update(key, 'utf8').digest('hex')
}

function clampTtlMs(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.min(DROP_SHELF_MAX_TTL_MS, Math.max(DROP_SHELF_MIN_TTL_MS, Math.floor(raw)))
}

function normalizeStoredItem(
  raw: unknown,
  nowMs: number,
  maxSnippetBytes: number,
): DropShelfItem | null {
  if (!isPlainObject(raw)) return null
  const id = typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim().slice(0, 80) : ''
  const kind =
    typeof raw.kind === 'string' && VALID_KINDS.has(raw.kind as DropShelfItemKind)
      ? (raw.kind as DropShelfItemKind)
      : null
  if (!id || !kind || typeof raw.content !== 'string') return null

  let content = raw.content.trim()
  if (!content) return null

  if (kind === 'url') {
    const safeUrl = sanitizeDropUrl(content)
    if (!safeUrl) return null
    content = safeUrl
  } else if (kind === 'file') {
    if (content.length > DROP_SHELF_MAX_PATH_CHARS || !isValidShelfFilePathSyntax(content)) {
      return null
    }
  } else {
    if (utf8ByteLength(content) > maxSnippetBytes) return null
  }

  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt >= 0
      ? raw.createdAt
      : nowMs
  const expiresAt =
    typeof raw.expiresAt === 'number' && Number.isFinite(raw.expiresAt) && raw.expiresAt > createdAt
      ? raw.expiresAt
      : createdAt + DROP_SHELF_DEFAULT_TTL_MS
  if (expiresAt <= nowMs) return null

  const rawLabel =
    typeof raw.label === 'string' && raw.label.trim().length > 0
      ? raw.label.trim().slice(0, DROP_SHELF_MAX_LABEL_CHARS)
      : deriveDropShelfLabel(kind, content)
  const hash =
    typeof raw.hash === 'string' && /^[0-9a-f]{64}$/i.test(raw.hash)
      ? raw.hash.toLowerCase()
      : computeDropShelfHash(kind, content)
  const bytes = utf8ByteLength(content)

  return {
    id,
    kind,
    content,
    label: rawLabel,
    hash,
    bytes,
    createdAt,
    expiresAt,
  }
}

/** Create a persistent Drop Shelf store backed by `userDataDir/drop-shelf.json`. */
export function createDropShelfStore(
  userDataDir: string,
  options: DropShelfStoreOptions = {},
): DropShelfStore {
  const filePath = options.filePath ?? dropShelfFilePath(userDataDir)
  const nowFn = options.now ?? (() => Date.now())
  const existsFn = options.exists ?? existsSync
  const maxItems =
    typeof options.maxItems === 'number' && Number.isFinite(options.maxItems) && options.maxItems >= 1
      ? Math.min(500, Math.floor(options.maxItems))
      : DROP_SHELF_MAX_ITEMS
  const maxSnippetBytes =
    typeof options.maxSnippetBytes === 'number' &&
    Number.isFinite(options.maxSnippetBytes) &&
    options.maxSnippetBytes >= 1
      ? Math.min(DROP_SHELF_MAX_SNIPPET_BYTES, Math.floor(options.maxSnippetBytes))
      : DROP_SHELF_MAX_SNIPPET_BYTES
  const defaultTtlMs = clampTtlMs(options.defaultTtlMs, DROP_SHELF_DEFAULT_TTL_MS)

  let writeChain: Promise<void> = Promise.resolve()

  const readNormalized = (nowMs: number): DropShelfItem[] => {
    if (!existsSync(filePath)) return []
    let parsed: unknown
    try {
      const text = readFileSync(filePath, 'utf8')
      parsed = JSON.parse(text, safeJsonReviver)
    } catch {
      return []
    }
    const rawItems = Array.isArray(parsed)
      ? parsed
      : isPlainObject(parsed) && Array.isArray(parsed.items)
        ? parsed.items
        : null
    if (!rawItems) return []

    const out: DropShelfItem[] = []
    const seenHashes = new Set<string>()
    for (const candidate of rawItems) {
      const normalized = normalizeStoredItem(candidate, nowMs, maxSnippetBytes)
      if (!normalized || seenHashes.has(normalized.hash)) continue
      seenHashes.add(normalized.hash)
      out.push(normalized)
      if (out.length >= maxItems) break
    }
    return out
  }

  const annotateMissing = (items: readonly DropShelfItem[]): DropShelfItem[] =>
    items.map((item) => {
      if (item.kind !== 'file') return { ...item }
      let missing = false
      try {
        missing = !existsFn(item.content)
      } catch {
        missing = true
      }
      return missing ? { ...item, missing: true } : { ...item }
    })

  const persist = async (items: readonly DropShelfItem[], nowMs: number): Promise<void> => {
    const payload: PersistedShelfFile = {
      version: STORE_VERSION,
      items: items.map(({ missing: _missing, ...clean }) => clean),
      updatedAt: nowMs,
    }
    await atomicWriteSecureFile(filePath, `${JSON.stringify(payload, null, 2)}\n`)
  }

  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const next = writeChain.then(work, work)
    writeChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  return {
    filePath,

    list(): DropShelfItem[] {
      return annotateMissing(readNormalized(nowFn()))
    },

    get(id: string): DropShelfItem | null {
      if (typeof id !== 'string' || !id.trim()) return null
      const trimmed = id.trim()
      return annotateMissing(readNormalized(nowFn())).find((item) => item.id === trimmed) ?? null
    },

    add(rawInput: unknown): Promise<DropShelfAddResult> {
      return serialize(async () => {
        const nowMs = nowFn()
        const current = readNormalized(nowMs)

        if (!isPlainObject(rawInput)) {
          return {
            ok: false,
            items: annotateMissing(current),
            code: 'invalid',
            error: 'Drop Shelf item payload must be an object.',
          }
        }
        const input = rawInput as Partial<DropShelfAddInput>
        if (input.kind !== undefined && (typeof input.kind !== 'string' || !VALID_KINDS.has(input.kind as DropShelfItemKind))) {
          return {
            ok: false,
            items: annotateMissing(current),
            code: 'invalid',
            error: 'Invalid Drop Shelf item kind.',
          }
        }
        if (typeof input.content !== 'string') {
          return {
            ok: false,
            items: annotateMissing(current),
            code: 'invalid',
            error: 'Drop Shelf item content must be a string.',
          }
        }

        const classified = classifyDropInput(input.content, input.kind as DropShelfItemKind | undefined)
        if (!classified.ok) {
          return {
            ok: false,
            items: annotateMissing(current),
            code: classified.code,
            error: classified.error,
          }
        }

        const bytes = utf8ByteLength(classified.normalized)
        if (classified.kind === 'text' && bytes > maxSnippetBytes) {
          return {
            ok: false,
            items: annotateMissing(current),
            code: 'too_large',
            error: `Snippet exceeds maximum size of ${maxSnippetBytes} bytes.`,
          }
        }

        if (classified.kind === 'file') {
          let exists = false
          try {
            exists = existsFn(classified.normalized)
          } catch {
            exists = false
          }
          if (!exists) {
            return {
              ok: false,
              items: annotateMissing(current),
              code: 'missing_path',
              error: `File path does not exist: ${classified.normalized}`,
            }
          }
        }

        const hash = computeDropShelfHash(classified.kind, classified.normalized)
        const ttlMs = clampTtlMs(input.ttlMs, defaultTtlMs)
        const existingIdx = current.findIndex((entry) => entry.hash === hash)
        if (existingIdx !== -1) {
          const existing = current[existingIdx]!
          const refreshed: DropShelfItem = {
            ...existing,
            expiresAt: Math.max(existing.expiresAt, nowMs + ttlMs),
          }
          const next = [refreshed, ...current.filter((entry) => entry.hash !== hash)]
          await persist(next, nowMs)
          return {
            ok: true,
            deduped: true,
            item: annotateMissing([refreshed])[0],
            items: annotateMissing(next),
          }
        }

        if (current.length >= maxItems) {
          return {
            ok: false,
            items: annotateMissing(current),
            code: 'cap_reached',
            error: `Drop Shelf is full (max ${maxItems} items). Clear items before adding more.`,
          }
        }

        const created: DropShelfItem = {
          id: randomUUID(),
          kind: classified.kind,
          content: classified.normalized,
          label: deriveDropShelfLabel(
            classified.kind,
            classified.normalized,
            typeof input.label === 'string' ? input.label : undefined,
          ),
          hash,
          bytes,
          createdAt: nowMs,
          expiresAt: nowMs + ttlMs,
        }
        const next = [created, ...current]
        await persist(next, nowMs)
        return {
          ok: true,
          item: annotateMissing([created])[0],
          items: annotateMissing(next),
        }
      })
    },

    remove(id: unknown): Promise<DropShelfActionResult> {
      return serialize(async () => {
        const nowMs = nowFn()
        const current = readNormalized(nowMs)
        if (typeof id !== 'string' || !id.trim()) {
          return {
            ok: false,
            items: annotateMissing(current),
            error: 'Invalid Drop Shelf item id.',
          }
        }
        const trimmed = id.trim()
        const next = current.filter((item) => item.id !== trimmed)
        const removedCount = current.length - next.length
        if (removedCount > 0) {
          await persist(next, nowMs)
        }
        return {
          ok: true,
          removedCount,
          items: annotateMissing(next),
        }
      })
    },

    clear(clearOptions?: DropShelfClearOptions): Promise<DropShelfActionResult> {
      return serialize(async () => {
        const nowMs = nowFn()
        const current = readNormalized(nowMs)
        const expiredOnly = clearOptions?.expiredOnly === true
        const next = expiredOnly ? current.filter((item) => item.expiresAt > nowMs) : []
        const removedCount = current.length - next.length
        if (removedCount > 0 || (!expiredOnly && existsSync(filePath))) {
          await persist(next, nowMs)
        }
        return {
          ok: true,
          removedCount,
          items: annotateMissing(next),
        }
      })
    },

    pruneExpired(): Promise<DropShelfActionResult> {
      return serialize(async () => {
        const nowMs = nowFn()
        let rawCount = 0
        if (existsSync(filePath)) {
          try {
            const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'), safeJsonReviver)
            if (Array.isArray(parsed)) rawCount = parsed.length
            else if (isPlainObject(parsed) && Array.isArray(parsed.items)) rawCount = parsed.items.length
          } catch {
            rawCount = 0
          }
        }
        const current = readNormalized(nowMs)
        const removedCount = Math.max(0, rawCount - current.length)
        if (removedCount > 0) {
          await persist(current, nowMs)
        }
        return {
          ok: true,
          removedCount,
          items: annotateMissing(current),
        }
      })
    },
  }
}
