/**
 * Persistent store for Custom Sub-Agent Playbooks / Specialist Roster.
 *
 * Guarantees:
 * - Atomic `0o600` persistence via `atomicWriteSecureFile`
 * - Per-file serialized async mutation locks
 * - Built-in template protection (customizing stores an override; deleting
 *   reverts customizations or safely protects default built-in templates)
 * - Strict prototype-pollution rejection on JSON import and disk load
 * - Idempotent double-save and double-import behavior
 */

import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { ButlerWorkerRole } from '../../shared/butler-orchestrator-api'
import {
  BUILTIN_BUTLER_PLAYBOOKS,
  BUTLER_PLAYBOOK_DEFAULT_PRIORITY,
  BUTLER_PLAYBOOK_MAX_IMPORT_BYTES,
  BUTLER_PLAYBOOK_MAX_IMPORT_ENTRIES,
  BUTLER_PLAYBOOK_MAX_STORED,
  BUTLER_PLAYBOOK_VERSION,
  filterKnownBuiltinTools,
  hasForbiddenObjectKeysDeep,
  isPlainObject,
  matchPlaybookForTask,
  normalizePlaybookKeywords,
  rankPlaybooksForTask,
  sanitizePlaybookText,
  sanitizeWorkspaceHint,
  toResolvedPlaybookContext,
  validatePlaybookInput,
  type ButlerPlaybook,
  type ButlerPlaybookExportEnvelope,
  type ButlerPlaybookExportResult,
  type ButlerPlaybookImportResult,
  type ButlerPlaybookMatchQuery,
  type ButlerPlaybookMatchResult,
  type ButlerPlaybookMutationResult,
  type ButlerResolvedPlaybookContext,
} from '../../shared/butler-playbook-api'
import { atomicWriteSecureFile } from './butler-secure-write'

const BUTLER_PLAYBOOKS_FILENAME = 'butler-playbooks.json'
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

interface PersistedPlaybooksFile {
  readonly version: 1
  readonly builtInOverrides: readonly ButlerPlaybook[]
  readonly customPlaybooks: readonly ButlerPlaybook[]
  readonly updatedAt: number
}

const fileLocks = new Map<string, Promise<unknown>>()
const cachedPlaybooksByPath = new Map<string, readonly ButlerPlaybook[]>()

function withPlaybookFileLock<T>(filePath: string, work: () => Promise<T>): Promise<T> {
  const prev = fileLocks.get(filePath) ?? Promise.resolve()
  const run = prev.catch(() => {}).then(work)
  const settled = run.then(
    () => undefined,
    () => undefined,
  )
  fileLocks.set(filePath, settled)
  void settled.finally(() => {
    if (fileLocks.get(filePath) === settled) {
      fileLocks.delete(filePath)
    }
  })
  return run
}


/** Resolve the persisted Butler playbooks file path inside `userDataDir`. */
export function butlerPlaybooksPath(userDataDir: string): string {
  return join(userDataDir, BUTLER_PLAYBOOKS_FILENAME)
}

/** Return the built-in default template by id, or undefined. */
function findBuiltInTemplate(id: string): ButlerPlaybook | undefined {
  return BUILTIN_BUTLER_PLAYBOOKS.find((pb) => pb.id === id)
}

function normalizeNameKey(name: string): string {
  return sanitizePlaybookText(name, false).toLowerCase()
}

function sanitizeStoredPlaybook(raw: unknown, isBuiltIn: boolean): ButlerPlaybook | null {
  if (!isPlainObject(raw) || hasForbiddenObjectKeysDeep(raw)) return null
  const validation = validatePlaybookInput({
    id: raw.id,
    name: raw.name,
    description: raw.description ?? '',
    role: raw.role,
    systemPrompt: raw.systemPrompt,
    keywords: Array.isArray(raw.keywords) ? raw.keywords : [],
    allowedTools: Array.isArray(raw.allowedTools) ? raw.allowedTools : [],
    defaultWorkspaceHint: raw.defaultWorkspaceHint,
    priority: raw.priority ?? BUTLER_PLAYBOOK_DEFAULT_PRIORITY,
    enabled: raw.enabled ?? true,
  })
  if (!validation.ok) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!id) return null
  const ws = sanitizeWorkspaceHint(raw.defaultWorkspaceHint)
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now()
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt

  return {
    id,
    name: sanitizePlaybookText(String(raw.name), false),
    description: sanitizePlaybookText(String(raw.description ?? ''), false),
    role: raw.role as ButlerWorkerRole,
    systemPrompt: sanitizePlaybookText(String(raw.systemPrompt), true),
    keywords: normalizePlaybookKeywords(raw.keywords),
    allowedTools: filterKnownBuiltinTools(raw.allowedTools as string[]),
    ...(ws.value ? { defaultWorkspaceHint: ws.value } : {}),
    priority: Math.round(Number(raw.priority ?? BUTLER_PLAYBOOK_DEFAULT_PRIORITY)),
    enabled: raw.enabled !== false,
    isBuiltIn,
    ...(isBuiltIn ? { customized: true } : {}),
    createdAt,
    updatedAt,
  }
}

function mergeRoster(
  builtInOverrides: readonly ButlerPlaybook[],
  customPlaybooks: readonly ButlerPlaybook[],
): ButlerPlaybook[] {
  const overrideMap = new Map<string, ButlerPlaybook>()
  for (const ov of builtInOverrides) {
    if (findBuiltInTemplate(ov.id)) overrideMap.set(ov.id, ov)
  }
  const builtIns = BUILTIN_BUTLER_PLAYBOOKS.map((tpl) => overrideMap.get(tpl.id) ?? tpl)
  return [...builtIns, ...customPlaybooks]
}

function safeParseJsonRejectingForbiddenKeys(rawJson: string): {
  readonly ok: boolean
  readonly value?: unknown
  readonly forbiddenKey?: string
  readonly parseError?: boolean
} {
  let forbiddenKey: string | undefined
  try {
    const value = JSON.parse(rawJson, (key, val: unknown) => {
      if (key && FORBIDDEN_KEYS.has(key)) {
        forbiddenKey = key
        return undefined
      }
      return val
    }) as unknown
    if (forbiddenKey) return { ok: false, forbiddenKey }
    return { ok: true, value }
  } catch {
    return { ok: false, parseError: true }
  }
}

async function loadPersistedState(filePath: string): Promise<PersistedPlaybooksFile> {
  try {
    const rawText = await readFile(filePath, 'utf8')
    const parseRes = safeParseJsonRejectingForbiddenKeys(rawText)
    if (!parseRes.ok) {
      return { version: 1, builtInOverrides: [], customPlaybooks: [], updatedAt: 0 }
    }
    const parsed = parseRes.value
    if (!isPlainObject(parsed)) {
      return { version: 1, builtInOverrides: [], customPlaybooks: [], updatedAt: 0 }
    }
    const rawOverrides = Array.isArray(parsed.builtInOverrides) ? parsed.builtInOverrides : []
    const rawCustoms = Array.isArray(parsed.customPlaybooks) ? parsed.customPlaybooks : []

    const builtInOverrides: ButlerPlaybook[] = []
    const seenOverrideIds = new Set<string>()
    for (const item of rawOverrides) {
      const clean = sanitizeStoredPlaybook(item, true)
      if (!clean || !findBuiltInTemplate(clean.id) || seenOverrideIds.has(clean.id)) continue
      seenOverrideIds.add(clean.id)
      builtInOverrides.push(clean)
    }

    const customPlaybooks: ButlerPlaybook[] = []
    const seenCustomIds = new Set<string>()
    const usedNames = new Set<string>(
      mergeRoster(builtInOverrides, []).map((pb) => normalizeNameKey(pb.name)),
    )
    for (const item of rawCustoms) {
      const clean = sanitizeStoredPlaybook(item, false)
      if (!clean || findBuiltInTemplate(clean.id) || seenCustomIds.has(clean.id)) continue
      const nk = normalizeNameKey(clean.name)
      if (usedNames.has(nk)) continue
      seenCustomIds.add(clean.id)
      usedNames.add(nk)
      customPlaybooks.push(clean)
      if (customPlaybooks.length >= BUTLER_PLAYBOOK_MAX_STORED) break
    }

    return {
      version: 1,
      builtInOverrides,
      customPlaybooks,
      updatedAt:
        typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
          ? parsed.updatedAt
          : 0,
    }
  } catch {
    return { version: 1, builtInOverrides: [], customPlaybooks: [], updatedAt: 0 }
  }
}

async function savePersistedState(
  filePath: string,
  state: PersistedPlaybooksFile,
): Promise<ButlerPlaybook[]> {
  const payload = JSON.stringify(state, null, 2)
  await atomicWriteSecureFile(filePath, payload)
  const merged = mergeRoster(state.builtInOverrides, state.customPlaybooks)
  cachedPlaybooksByPath.set(filePath, merged)
  return merged
}

/** Return synchronously cached playbooks (falling back to built-ins before first read). */
export function getCachedButlerPlaybooks(filePath: string): readonly ButlerPlaybook[] {
  return cachedPlaybooksByPath.get(filePath) ?? BUILTIN_BUTLER_PLAYBOOKS
}

/** Read the full specialist roster (built-ins merged with persisted overrides + customs). */
export async function readButlerPlaybooks(filePath: string): Promise<ButlerPlaybook[]> {
  const state = await loadPersistedState(filePath)
  const merged = mergeRoster(state.builtInOverrides, state.customPlaybooks)
  cachedPlaybooksByPath.set(filePath, merged)
  return merged
}

function makeCustomPlaybookId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
  const suffix = randomBytes(4).toString('hex')
  return slug ? `pb-${slug}-${suffix}` : `pb-${suffix}`
}

function isSamePlaybookContent(a: ButlerPlaybook, b: ButlerPlaybook): boolean {
  return (
    a.name === b.name &&
    a.description === b.description &&
    a.role === b.role &&
    a.systemPrompt === b.systemPrompt &&
    a.priority === b.priority &&
    a.enabled === b.enabled &&
    (a.defaultWorkspaceHint ?? '') === (b.defaultWorkspaceHint ?? '') &&
    a.keywords.length === b.keywords.length &&
    a.keywords.every((k, idx) => k === b.keywords[idx]) &&
    a.allowedTools.length === b.allowedTools.length &&
    a.allowedTools.every((t, idx) => t === b.allowedTools[idx])
  )
}

/**
 * Create or update a specialist playbook atomically.
 * Double-saving the exact same payload with the same id is idempotent.
 */
export async function saveButlerPlaybook(
  filePath: string,
  rawInput: unknown,
): Promise<ButlerPlaybookMutationResult> {
  return withPlaybookFileLock(filePath, async () => {
    const validation = validatePlaybookInput(rawInput)
    if (!validation.ok) {
      const current = await readButlerPlaybooks(filePath)
      return {
        ok: false,
        playbooks: current,
        warnings: validation.warnings,
        error: validation.errors.join('; '),
      }
    }

    const input = rawInput as Record<string, unknown>
    const state = await loadPersistedState(filePath)
    const roster = mergeRoster(state.builtInOverrides, state.customPlaybooks)

    const requestedId = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : undefined
    const name = sanitizePlaybookText(String(input.name), false)
    const nameKey = normalizeNameKey(name)
    const description = sanitizePlaybookText(String(input.description ?? ''), false)
    const systemPrompt = sanitizePlaybookText(String(input.systemPrompt), true)
    const role = input.role as ButlerWorkerRole
    const keywords = normalizePlaybookKeywords(input.keywords)
    const allowedTools = filterKnownBuiltinTools(input.allowedTools as string[])
    const ws = sanitizeWorkspaceHint(input.defaultWorkspaceHint)
    const priority = Math.round(Number(input.priority ?? BUTLER_PLAYBOOK_DEFAULT_PRIORITY))
    const enabled = input.enabled !== false

    const conflict = roster.find(
      (pb) => normalizeNameKey(pb.name) === nameKey && pb.id !== requestedId,
    )
    if (conflict) {
      return {
        ok: false,
        playbooks: roster,
        warnings: validation.warnings,
        error: `A playbook named "${name}" already exists`,
      }
    }

    const now = Date.now()
    const builtInTpl = requestedId ? findBuiltInTemplate(requestedId) : undefined

    if (builtInTpl) {
      const existing = state.builtInOverrides.find((ov) => ov.id === builtInTpl.id) ?? builtInTpl
      const updated: ButlerPlaybook = {
        id: builtInTpl.id,
        name,
        description,
        role,
        systemPrompt,
        keywords,
        allowedTools,
        ...(ws.value ? { defaultWorkspaceHint: ws.value } : {}),
        priority,
        enabled,
        isBuiltIn: true,
        customized: true,
        createdAt: builtInTpl.createdAt,
        updatedAt: isSamePlaybookContent(existing, {
          ...existing,
          name,
          description,
          role,
          systemPrompt,
          keywords,
          allowedTools,
          defaultWorkspaceHint: ws.value,
          priority,
          enabled,
        })
          ? existing.updatedAt
          : now,
      }

      const matchesDefault = isSamePlaybookContent(updated, builtInTpl)
      const nextOverrides = matchesDefault
        ? state.builtInOverrides.filter((ov) => ov.id !== builtInTpl.id)
        : [
            ...state.builtInOverrides.filter((ov) => ov.id !== builtInTpl.id),
            updated,
          ]

      const nextState: PersistedPlaybooksFile = {
        version: 1,
        builtInOverrides: nextOverrides,
        customPlaybooks: state.customPlaybooks,
        updatedAt: now,
      }
      const nextRoster = await savePersistedState(filePath, nextState)
      return {
        ok: true,
        playbook: nextRoster.find((pb) => pb.id === builtInTpl.id) ?? updated,
        playbooks: nextRoster,
        warnings: validation.warnings,
      }
    }

    const existingCustom = requestedId
      ? state.customPlaybooks.find((pb) => pb.id === requestedId)
      : undefined

    if (!existingCustom && state.customPlaybooks.length >= BUTLER_PLAYBOOK_MAX_STORED) {
      return {
        ok: false,
        playbooks: roster,
        error: `Maximum of ${BUTLER_PLAYBOOK_MAX_STORED} custom playbooks reached`,
      }
    }

    const nextId = existingCustom?.id ?? requestedId ?? makeCustomPlaybookId(name)
    const candidate: ButlerPlaybook = {
      id: nextId,
      name,
      description,
      role,
      systemPrompt,
      keywords,
      allowedTools,
      ...(ws.value ? { defaultWorkspaceHint: ws.value } : {}),
      priority,
      enabled,
      isBuiltIn: false,
      createdAt: existingCustom?.createdAt ?? now,
      updatedAt: existingCustom && isSamePlaybookContent(existingCustom, {
        ...existingCustom,
        name,
        description,
        role,
        systemPrompt,
        keywords,
        allowedTools,
        defaultWorkspaceHint: ws.value,
        priority,
        enabled,
      })
        ? existingCustom.updatedAt
        : now,
    }

    // Idempotent shortcut when identical record is saved again.
    if (existingCustom && isSamePlaybookContent(existingCustom, candidate)) {
      cachedPlaybooksByPath.set(filePath, roster)
      return {
        ok: true,
        playbook: existingCustom,
        playbooks: roster,
        warnings: validation.warnings,
      }
    }

    const nextCustoms = existingCustom
      ? state.customPlaybooks.map((pb) => (pb.id === existingCustom.id ? candidate : pb))
      : [...state.customPlaybooks, candidate]

    const nextRoster = await savePersistedState(filePath, {
      version: 1,
      builtInOverrides: state.builtInOverrides,
      customPlaybooks: nextCustoms,
      updatedAt: now,
    })
    return {
      ok: true,
      playbook: candidate,
      playbooks: nextRoster,
      warnings: validation.warnings,
    }
  })
}

/**
 * Delete a custom playbook, or safely revert/protect a built-in template.
 * Always idempotent: deleting a missing custom id returns `ok: true, deleted: false`.
 */
export async function deleteButlerPlaybook(
  filePath: string,
  id: string,
): Promise<ButlerPlaybookMutationResult> {
  return withPlaybookFileLock(filePath, async () => {
    const cleanId = typeof id === 'string' ? id.trim() : ''
    const state = await loadPersistedState(filePath)
    if (!cleanId) {
      return {
        ok: false,
        playbooks: mergeRoster(state.builtInOverrides, state.customPlaybooks),
        error: 'Playbook id is required',
      }
    }

    const builtInTpl = findBuiltInTemplate(cleanId)
    if (builtInTpl) {
      const hasOverride = state.builtInOverrides.some((ov) => ov.id === cleanId)
      if (!hasOverride) {
        const roster = mergeRoster(state.builtInOverrides, state.customPlaybooks)
        cachedPlaybooksByPath.set(filePath, roster)
        return {
          ok: true,
          playbook: builtInTpl,
          playbooks: roster,
          deleted: false,
          reverted: false,
          protected: true,
        }
      }
      const nextOverrides = state.builtInOverrides.filter((ov) => ov.id !== cleanId)
      const nextRoster = await savePersistedState(filePath, {
        version: 1,
        builtInOverrides: nextOverrides,
        customPlaybooks: state.customPlaybooks,
        updatedAt: Date.now(),
      })
      return {
        ok: true,
        playbook: builtInTpl,
        playbooks: nextRoster,
        deleted: false,
        reverted: true,
        protected: true,
      }
    }

    const existed = state.customPlaybooks.some((pb) => pb.id === cleanId)
    if (!existed) {
      const roster = mergeRoster(state.builtInOverrides, state.customPlaybooks)
      cachedPlaybooksByPath.set(filePath, roster)
      return {
        ok: true,
        playbooks: roster,
        deleted: false,
      }
    }

    const nextCustoms = state.customPlaybooks.filter((pb) => pb.id !== cleanId)
    const nextRoster = await savePersistedState(filePath, {
      version: 1,
      builtInOverrides: state.builtInOverrides,
      customPlaybooks: nextCustoms,
      updatedAt: Date.now(),
    })
    return {
      ok: true,
      playbooks: nextRoster,
      deleted: true,
    }
  })
}

/** Export the full playbook roster as a versioned JSON envelope. */
export function exportButlerPlaybooksJson(
  playbooks: readonly ButlerPlaybook[],
): ButlerPlaybookExportResult {
  const envelope: ButlerPlaybookExportEnvelope = {
    version: BUTLER_PLAYBOOK_VERSION,
    exportedAt: Date.now(),
    count: playbooks.length,
    playbooks,
  }
  const json = JSON.stringify(envelope, null, 2)
  return {
    ok: true,
    json,
    count: playbooks.length,
    byteLength: Buffer.byteLength(json, 'utf8'),
  }
}

/**
 * Validate and import a JSON playbook bundle with strict prototype-pollution
 * guards and idempotent duplicate handling.
 */
export async function importButlerPlaybooksJson(
  filePath: string,
  rawJson: string,
  opts?: { readonly overwrite?: boolean },
): Promise<ButlerPlaybookImportResult> {
  return withPlaybookFileLock(filePath, async () => {
    const state = await loadPersistedState(filePath)
    const currentRoster = mergeRoster(state.builtInOverrides, state.customPlaybooks)

    if (typeof rawJson !== 'string' || !rawJson.trim()) {
      return {
        ok: false,
        imported: 0,
        updated: 0,
        skipped: 0,
        rejected: 0,
        total: currentRoster.length,
        playbooks: currentRoster,
        error: 'Import payload is empty',
      }
    }

    const byteLen = Buffer.byteLength(rawJson, 'utf8')
    if (byteLen > BUTLER_PLAYBOOK_MAX_IMPORT_BYTES) {
      return {
        ok: false,
        imported: 0,
        updated: 0,
        skipped: 0,
        rejected: 0,
        total: currentRoster.length,
        playbooks: currentRoster,
        error: `Import payload exceeds ${BUTLER_PLAYBOOK_MAX_IMPORT_BYTES} bytes`,
      }
    }

    const parseRes = safeParseJsonRejectingForbiddenKeys(rawJson)
    if (!parseRes.ok) {
      if (parseRes.forbiddenKey) {
        return {
          ok: false,
          imported: 0,
          updated: 0,
          skipped: 0,
          rejected: 1,
          total: currentRoster.length,
          playbooks: currentRoster,
          error: `Rejected import: prototype-pollution key "${parseRes.forbiddenKey}" detected`,
        }
      }
      return {
        ok: false,
        imported: 0,
        updated: 0,
        skipped: 0,
        rejected: 0,
        total: currentRoster.length,
        playbooks: currentRoster,
        error: 'Import payload is not valid JSON',
      }
    }
    const parsed = parseRes.value

    if (!isPlainObject(parsed) || hasForbiddenObjectKeysDeep(parsed)) {
      return {
        ok: false,
        imported: 0,
        updated: 0,
        skipped: 0,
        rejected: 1,
        total: currentRoster.length,
        playbooks: currentRoster,
        error: 'Import payload must be a safe JSON object',
      }
    }

    const items = Array.isArray(parsed.playbooks) ? parsed.playbooks : null
    if (!items) {
      return {
        ok: false,
        imported: 0,
        updated: 0,
        skipped: 0,
        rejected: 0,
        total: currentRoster.length,
        playbooks: currentRoster,
        error: 'Import JSON must contain a "playbooks" array',
      }
    }

    if (items.length > BUTLER_PLAYBOOK_MAX_IMPORT_ENTRIES) {
      return {
        ok: false,
        imported: 0,
        updated: 0,
        skipped: 0,
        rejected: 0,
        total: currentRoster.length,
        playbooks: currentRoster,
        error: `Import contains too many entries (max ${BUTLER_PLAYBOOK_MAX_IMPORT_ENTRIES})`,
      }
    }

    const overwrite = opts?.overwrite === true
    let imported = 0
    let updated = 0
    let skipped = 0
    let rejected = 0
    const warnings: string[] = []
    const now = Date.now()

    const nextOverrides = [...state.builtInOverrides]
    const nextCustoms = [...state.customPlaybooks]

    for (const rawItem of items) {
      const validation = validatePlaybookInput(rawItem)
      if (!validation.ok || !isPlainObject(rawItem)) {
        rejected += 1
        continue
      }
      if (validation.warnings.length > 0) {
        warnings.push(...validation.warnings)
      }

      const name = sanitizePlaybookText(String(rawItem.name), false)
      const nameKey = normalizeNameKey(name)
      const rawId = typeof rawItem.id === 'string' && rawItem.id.trim() ? rawItem.id.trim() : undefined
      const builtInTpl = rawId ? findBuiltInTemplate(rawId) : undefined
      const description = sanitizePlaybookText(String(rawItem.description ?? ''), false)
      const systemPrompt = sanitizePlaybookText(String(rawItem.systemPrompt), true)
      const role = rawItem.role as ButlerWorkerRole
      const keywords = normalizePlaybookKeywords(rawItem.keywords)
      const allowedTools = filterKnownBuiltinTools(rawItem.allowedTools as string[])
      const ws = sanitizeWorkspaceHint(rawItem.defaultWorkspaceHint)
      const priority = Math.round(Number(rawItem.priority ?? BUTLER_PLAYBOOK_DEFAULT_PRIORITY))
      const enabled = rawItem.enabled !== false

      if (builtInTpl) {
        const currentEff = nextOverrides.find((ov) => ov.id === builtInTpl.id) ?? builtInTpl
        const candidate: ButlerPlaybook = {
          id: builtInTpl.id,
          name,
          description,
          role,
          systemPrompt,
          keywords,
          allowedTools,
          ...(ws.value ? { defaultWorkspaceHint: ws.value } : {}),
          priority,
          enabled,
          isBuiltIn: true,
          customized: true,
          createdAt: builtInTpl.createdAt,
          updatedAt: now,
        }
        if (isSamePlaybookContent(currentEff, candidate) || !overwrite) {
          skipped += 1
          continue
        }
        const effectiveBuiltIns = mergeRoster(nextOverrides, [])
        const builtInCollision =
          effectiveBuiltIns.some(
            (pb) => pb.id !== builtInTpl.id && normalizeNameKey(pb.name) === nameKey,
          ) || nextCustoms.some((pb) => normalizeNameKey(pb.name) === nameKey)
        if (builtInCollision) {
          rejected += 1
          warnings.push(`Rejected import rename for "${builtInTpl.id}": name "${name}" collides with an existing playbook.`)
          continue
        }
        const idx = nextOverrides.findIndex((ov) => ov.id === builtInTpl.id)
        if (isSamePlaybookContent(candidate, builtInTpl)) {
          if (idx >= 0) nextOverrides.splice(idx, 1)
        } else if (idx >= 0) {
          nextOverrides[idx] = candidate
        } else {
          nextOverrides.push(candidate)
        }
        updated += 1
        continue
      }

      const existingIdx = nextCustoms.findIndex(
        (pb) => (rawId && pb.id === rawId) || normalizeNameKey(pb.name) === nameKey,
      )
      const effectiveBuiltIns = mergeRoster(nextOverrides, [])
      const builtInNameCollision = effectiveBuiltIns.some(
        (tpl) => normalizeNameKey(tpl.name) === nameKey,
      )
      if (builtInNameCollision && existingIdx < 0) {
        skipped += 1
        continue
      }

      if (existingIdx >= 0) {
        const existing = nextCustoms[existingIdx]
        const candidate: ButlerPlaybook = {
          ...existing,
          name,
          description,
          role,
          systemPrompt,
          keywords,
          allowedTools,
          ...(ws.value ? { defaultWorkspaceHint: ws.value } : {}),
          priority,
          enabled,
          updatedAt: now,
        }
        if (!ws.value) {
          delete (candidate as { defaultWorkspaceHint?: string }).defaultWorkspaceHint
        }
        if (!overwrite || isSamePlaybookContent(existing, candidate)) {
          skipped += 1
          continue
        }
        const customRenameCollision =
          builtInNameCollision ||
          nextCustoms.some(
            (pb, idx) => idx !== existingIdx && normalizeNameKey(pb.name) === nameKey,
          )
        if (customRenameCollision) {
          rejected += 1
          warnings.push(`Rejected import rename for "${existing.id}": name "${name}" collides with an existing playbook.`)
          continue
        }
        nextCustoms[existingIdx] = candidate
        updated += 1
        continue
      }

      if (nextCustoms.length >= BUTLER_PLAYBOOK_MAX_STORED) {
        rejected += 1
        continue
      }

      nextCustoms.push({
        id: rawId && !findBuiltInTemplate(rawId) ? rawId : makeCustomPlaybookId(name),
        name,
        description,
        role,
        systemPrompt,
        keywords,
        allowedTools,
        ...(ws.value ? { defaultWorkspaceHint: ws.value } : {}),
        priority,
        enabled,
        isBuiltIn: false,
        createdAt: now,
        updatedAt: now,
      })
      imported += 1
    }

    const nextRoster =
      imported > 0 || updated > 0
        ? await savePersistedState(filePath, {
            version: 1,
            builtInOverrides: nextOverrides,
            customPlaybooks: nextCustoms,
            updatedAt: now,
          })
        : currentRoster

    return {
      ok: true,
      imported,
      updated,
      skipped,
      rejected,
      total: nextRoster.length,
      playbooks: nextRoster,
      ...(warnings.length > 0 ? { warnings } : {}),
    }
  })
}

/** Rank specialist playbooks against a query against persisted playbooks. */
export async function matchButlerPlaybooks(
  filePath: string,
  query: ButlerPlaybookMatchQuery,
  signal?: AbortSignal,
): Promise<ButlerPlaybookMatchResult> {
  if (!query || typeof query.brief !== 'string') {
    return { ok: false, best: null, candidates: [], error: 'Match query brief must be a string' }
  }
  const roster = await readButlerPlaybooks(filePath)
  const candidates = rankPlaybooksForTask(roster, query, signal)
  return {
    ok: true,
    best: candidates[0] ?? null,
    candidates,
  }
}

/**
 * Synchronously resolve the best matching specialist playbook context for a
 * dispatched Butler worker task using the in-memory playbook cache.
 */
export function resolvePlaybookContextForTask(
  filePath: string,
  task: { readonly title?: string; readonly brief?: string; readonly role?: ButlerWorkerRole },
): ButlerResolvedPlaybookContext | null {
  const brief = task.brief?.trim() || task.title?.trim() || ''
  if (!brief && !task.role) return null
  const match = matchPlaybookForTask(getCachedButlerPlaybooks(filePath), {
    title: task.title,
    brief,
    role: task.role,
  })
  return match ? toResolvedPlaybookContext(match.playbook) : null
}
