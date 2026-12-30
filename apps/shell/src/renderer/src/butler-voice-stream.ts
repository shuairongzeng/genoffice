/**
 * Sentence-level streaming TTS splitter and bounded prefetch synthesis queue
 * for GenOffice Butler Voice.
 *
 * Plays sentence 1 immediately while prefetching sentence 2 (bounded
 * concurrency 1-2), tracks real Time To First Audio (TTFA), preserves strict
 * generation-token stale cancellation so interrupted replies never leak ghost
 * audio, and degrades gracefully to local SpeechSynthesis on remote failure.
 */

import {
  TARGET_AUDIO_SAMPLE_RATE,
  createStreamingRawPcm16Parser,
  createStreamingWavParser,
  detectAudioStreamMode,
  type DetectedAudioStreamMode,
  type StreamingWavParser,
} from './butler-audio-dsp'
import type {
  ButlerTtsFormat,
  ButlerTtsStartRequest,
  ButlerTtsStartResult,
  ButlerTtsStreamEvent,
} from '../../shared/butler-voice-api'

export interface StreamingSentenceSplitOptions {
  readonly maxChunkChars?: number
  readonly minChunkChars?: number
  readonly minFirstSentenceChars?: number
  readonly maxTotalChars?: number
  readonly maxChunks?: number
}

export interface ButlerTtsStreamMetrics {
  readonly generation: number
  readonly startAtMs: number
  readonly firstChunkAtMs: number | null
  readonly firstAudioAtMs: number | null
  readonly completedAtMs: number | null
  readonly ttfaMs: number | null
  readonly firstChunkLatencyMs: number | null
  readonly sentenceCount: number
  readonly prefetchedCount: number
  readonly remoteSentencesSucceeded: number
  readonly fallbackTriggered: boolean
  readonly aborted: boolean
  readonly mode: 'remote-stream' | 'system' | 'mixed-fallback'
  readonly sentences: readonly string[]
}

export interface StreamingTtsAdapter {
  startTts(req: ButlerTtsStartRequest): Promise<ButlerTtsStartResult>
  stopTts(requestId?: string): Promise<void> | void
  onTtsEvent(handler: (event: ButlerTtsStreamEvent) => void): () => void
  getAudioContext(): AudioContext | null
  speakSystemFallback(text: string, isCurrentGeneration: () => boolean): Promise<void>
  now?: () => number
  onAudioSourceCreated?: (source: AudioBufferSourceNode) => void
  onAudioSourceEnded?: (source: AudioBufferSourceNode) => void
  onMetrics?: (metrics: ButlerTtsStreamMetrics) => void
}

export interface StreamingTtsRunOptions {
  readonly text: string
  readonly voice: string
  readonly speed: number
  readonly instructions?: string
  readonly ttsFormat?: ButlerTtsFormat
  readonly configOverride?: ButlerTtsStartRequest['configOverride']
  readonly fallbackToSystem: boolean
  readonly prefetchConcurrency?: 1 | 2
  readonly signal?: AbortSignal
  readonly splitOptions?: StreamingSentenceSplitOptions
  readonly isStale?: () => boolean
}

export interface StreamingTtsRunResult {
  readonly completed: boolean
  readonly aborted: boolean
  readonly fallbackTriggered: boolean
  readonly metrics: ButlerTtsStreamMetrics
}

const DEFAULT_MAX_CHUNK_CHARS = 240
const DEFAULT_MIN_CHUNK_CHARS = 8
const DEFAULT_MIN_FIRST_SENTENCE_CHARS = 6
const DEFAULT_MAX_TOTAL_CHARS = 12_000
const DEFAULT_MAX_CHUNKS = 120
const DEFAULT_PREFETCH_CONCURRENCY = 2
const SENTENCE_STREAM_TIMEOUT_MS = 25_000

const COMMON_ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'prof',
  'sr',
  'jr',
  'st',
  'ave',
  'blvd',
  'rd',
  'vs',
  'etc',
  'inc',
  'ltd',
  'co',
  'corp',
  'fig',
  'eq',
  'no',
  'vol',
  'pp',
  'ch',
  'sec',
  'approx',
  'dept',
  'est',
  'jan',
  'feb',
  'mar',
  'apr',
  'jun',
  'jul',
  'aug',
  'sep',
  'sept',
  'oct',
  'nov',
  'dec',
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
  'e.g',
  'i.e',
  'a.m',
  'p.m',
  'u.s',
  'u.k',
])

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

/**
 * Strip lone UTF-16 surrogates while preserving valid surrogate pairs (emoji,
 * supplementary CJK ideographs) so downstream encoders never throw or corrupt
 * speech synthesis payloads.
 */
export function sanitizeSurrogates(input: string): string {
  if (!input) return ''
  let out = ''
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    if (isHighSurrogate(code)) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0
      if (isLowSurrogate(next)) {
        out += input[i]! + input[i + 1]!
        i += 1
      }
      // Drop lone high surrogate.
      continue
    }
    if (isLowSurrogate(code)) {
      // Drop lone low surrogate.
      continue
    }
    out += input[i]!
  }
  return out
}

/** Slice a string without breaking UTF-16 surrogate pairs. */
function safeSliceEnd(text: string, maxIndex: number): number {
  const clamped = Math.min(text.length, Math.max(0, maxIndex))
  if (clamped > 0 && clamped < text.length) {
    const prev = text.charCodeAt(clamped - 1)
    const curr = text.charCodeAt(clamped)
    if (isHighSurrogate(prev) && isLowSurrogate(curr)) {
      return clamped - 1
    }
  }
  return clamped
}

/**
 * Remove fenced code blocks, inline markdown noise, and bare URLs in O(n)
 * without risking catastrophic regex backtracking on giant (50k+) replies.
 */
export function stripCodeAndMarkdownForSpeech(raw: string): string {
  if (!raw) return ''
  const cleanedSurrogates = sanitizeSurrogates(raw).replace(/\r\n?/g, '\n')

  // Linear scan to drop fenced code blocks (``` and ~~~).
  let withoutFences = ''
  let idx = 0
  while (idx < cleanedSurrogates.length) {
    const fenceChar = cleanedSurrogates[idx]
    if (
      (fenceChar === '`' || fenceChar === '~') &&
      cleanedSurrogates[idx + 1] === fenceChar &&
      cleanedSurrogates[idx + 2] === fenceChar
    ) {
      const fence = fenceChar.repeat(3)
      const closeIdx = cleanedSurrogates.indexOf(fence, idx + 3)
      if (closeIdx === -1) {
        // Unclosed fence: drop remainder rather than reading raw code aloud.
        break
      }
      withoutFences += ' '
      idx = closeIdx + 3
      continue
    }
    withoutFences += cleanedSurrogates[idx]!
    idx += 1
  }

  let text = withoutFences
  // Preserve markdown image/link labels while discarding target URLs.
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  // Strip bare HTTP(S) and www URLs.
  text = text.replace(/https?:\/\/[^\s<>()]+/gi, ' ')
  text = text.replace(/\bwww\.[^\s<>()]+/gi, ' ')
  // Strip inline code ticks while keeping brief identifiers readable.
  text = text.replace(/`([^`\n]{1,80})`/g, '$1')
  text = text.replace(/`[^`\n]*`/g, ' ')
  // Drop markdown headings, blockquotes, list markers, emphasis, and table chrome.
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '')
  text = text.replace(/^\s{0,3}>\s?/gm, '')
  text = text.replace(/^\s*[-*+]\s+/gm, '')
  text = text.replace(/(\*\*|__|~~|\*)/g, '')
  text = text.replace(/(?<![a-zA-Z0-9])_|_(?![a-zA-Z0-9])/g, '')
  text = text.replace(/\|[-:\s]+\|/g, ' ')
  text = text.replace(/[|\\]/g, ' ')
  text = text.replace(/[-=~]{3,}/g, ' ')
  // Collapse runs of horizontal whitespace while preserving newline boundaries.
  text = text.replace(/[ \t]+/g, ' ')
  text = text.replace(/\n{2,}/g, '\n')
  return text.trim()
}

function isSpeakableContent(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  // Require at least one letter or digit (skip whitespace, punctuation, or pure-emoji fragments).
  return /[\p{L}\p{N}]/u.test(trimmed)
}

function isAbbreviationAt(text: string, dotIndex: number): boolean {
  let start = dotIndex - 1
  while (start >= 0 && /[A-Za-z.]/.test(text[start]!)) {
    start -= 1
  }
  const token = text.slice(start + 1, dotIndex).toLowerCase()
  if (!token) return false
  if (COMMON_ABBREVIATIONS.has(token)) return true
  // Single capital initial (e.g. "J. K. Rowling").
  if (token.length === 1 && /[A-Z]/.test(text[dotIndex - 1] ?? '')) return true
  // Dotted acronym like "e.g" or "u.s".
  if (/^[a-z](?:\.[a-z])+$/.test(token)) return true
  return false
}

function isPartOfUrlOrDomain(text: string, dotIndex: number): boolean {
  const prev = dotIndex > 0 ? text[dotIndex - 1]! : ''
  const next = dotIndex + 1 < text.length ? text[dotIndex + 1]! : ''
  if (!next || /\s/.test(next)) return false
  // e.g. "example.com", "node.js", "v2.0"
  if (/[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next)) return true
  return false
}

function isDecimalDot(text: string, dotIndex: number): boolean {
  const prev = dotIndex > 0 ? text[dotIndex - 1]! : ''
  const next = dotIndex + 1 < text.length ? text[dotIndex + 1]! : ''
  return /\d/.test(prev) && /\d/.test(next)
}

function isClosingQuoteOrBracket(ch: string): boolean {
  return (
    ch === '"' ||
    ch === "'" ||
    ch === '”' ||
    ch === '’' ||
    ch === ')' ||
    ch === '）' ||
    ch === ']' ||
    ch === '】' ||
    ch === '》'
  )
}

function splitLongChunk(segment: string, maxChunkChars: number): string[] {
  const clean = segment.trim()
  if (!clean) return []
  if (clean.length <= maxChunkChars) return [clean]

  const parts: string[] = []
  let remaining = clean
  while (remaining.length > maxChunkChars) {
    const windowEnd = safeSliceEnd(remaining, maxChunkChars)
    const slice = remaining.slice(0, windowEnd)
    const minBreak = Math.floor(maxChunkChars * 0.4)

    let breakIdx = -1
    const preferredDelims = ['，', '、', '；', '：', ', ', '; ', ': ', ' ', '—']
    for (const delim of preferredDelims) {
      const idx = slice.lastIndexOf(delim)
      if (idx >= minBreak) {
        breakIdx = idx + delim.length
        break
      }
    }

    if (breakIdx <= 0) {
      breakIdx = windowEnd
      if (breakIdx <= 0) {
        // Guarantee forward progress even for pathological maxChunkChars === 1 with surrogate pair.
        const firstCode = remaining.charCodeAt(0)
        breakIdx = isHighSurrogate(firstCode) && remaining.length >= 2 ? 2 : 1
      }
    }

    const head = remaining.slice(0, breakIdx).trim()
    if (head) parts.push(head)
    remaining = remaining.slice(breakIdx).trim()
  }

  if (remaining) parts.push(remaining)
  return parts
}

/**
 * Smart CJK/English sentence splitter for real-time streaming TTS.
 * Respects abbreviations, URLs/domains, decimals, code blocks, emoji/surrogate
 * pairs, chunk size caps, and giant (50k+) inputs in linear time.
 */
export function splitStreamingTtsSentences(
  rawText: string,
  options: StreamingSentenceSplitOptions = {},
): string[] {
  const maxChunkChars =
    typeof options.maxChunkChars === 'number' && Number.isFinite(options.maxChunkChars) && options.maxChunkChars >= 16
      ? Math.floor(options.maxChunkChars)
      : DEFAULT_MAX_CHUNK_CHARS
  const minChunkChars =
    typeof options.minChunkChars === 'number' && Number.isFinite(options.minChunkChars) && options.minChunkChars >= 1
      ? Math.floor(options.minChunkChars)
      : DEFAULT_MIN_CHUNK_CHARS
  const minFirstChars =
    typeof options.minFirstSentenceChars === 'number' && Number.isFinite(options.minFirstSentenceChars) && options.minFirstSentenceChars >= 1
      ? Math.floor(options.minFirstSentenceChars)
      : DEFAULT_MIN_FIRST_SENTENCE_CHARS
  const maxTotalChars =
    typeof options.maxTotalChars === 'number' && Number.isFinite(options.maxTotalChars) && options.maxTotalChars > 0
      ? Math.floor(options.maxTotalChars)
      : DEFAULT_MAX_TOTAL_CHARS
  const maxChunks =
    typeof options.maxChunks === 'number' && Number.isFinite(options.maxChunks) && options.maxChunks >= 1
      ? Math.floor(options.maxChunks)
      : DEFAULT_MAX_CHUNKS

  const sanitizedFull = stripCodeAndMarkdownForSpeech(rawText)
  if (!sanitizedFull || !isSpeakableContent(sanitizedFull)) {
    return []
  }

  // Cap very large inputs safely on a surrogate-aware boundary before splitting.
  const boundedEnd = safeSliceEnd(sanitizedFull, maxTotalChars)
  const text = sanitizedFull.slice(0, boundedEnd).trim()
  if (!text) return []

  const rawSentences: string[] = []
  let start = 0
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    const prev = i > 0 ? text[i - 1]! : ''
    const next = i + 1 < text.length ? text[i + 1]! : ''

    let isBoundary = false
    if (ch === '。' || ch === '！' || ch === '？' || ch === '；' || ch === '\n') {
      isBoundary = true
    } else if (ch === '!' || ch === '?') {
      // Avoid breaking inside repeated punctuation like "?!".
      isBoundary = next !== '!' && next !== '?'
    } else if (ch === '.') {
      const isEllipsis = prev === '.' || next === '.'
      if (
        !isEllipsis &&
        !isDecimalDot(text, i) &&
        !isPartOfUrlOrDomain(text, i) &&
        !isAbbreviationAt(text, i) &&
        (next === '' || /\s/.test(next) || isClosingQuoteOrBracket(next))
      ) {
        isBoundary = true
      }
    }

    if (isBoundary) {
      let endIdx = i + 1
      while (endIdx < text.length && isClosingQuoteOrBracket(text[endIdx]!)) {
        endIdx += 1
      }
      const part = text.slice(start, endIdx).replace(/\s+/g, ' ').trim()
      if (part && isSpeakableContent(part)) {
        rawSentences.push(part)
      }
      start = endIdx
      i = endIdx
      continue
    }
    i += 1
  }

  const tail = text.slice(start).replace(/\s+/g, ' ').trim()
  if (tail && isSpeakableContent(tail)) {
    rawSentences.push(tail)
  }

  if (rawSentences.length === 0) return []

  const joinParts = (left: string, right: string): string => {
    if (!left) return right
    return /[。！？；]$/.test(left) ? `${left}${right}` : `${left} ${right}`
  }

  // Merge tiny fragments while keeping the opening sentence brisk for low TTFA.
  const merged: string[] = []
  let pending = ''
  for (const seg of rawSentences) {
    const candidate = joinParts(pending, seg)
    const threshold = merged.length === 0 ? minFirstChars : minChunkChars
    if (candidate.length >= threshold) {
      pending = ''
      for (const piece of splitLongChunk(candidate, maxChunkChars)) {
        if (merged.length >= maxChunks) break
        merged.push(piece)
      }
    } else {
      pending = candidate
    }
    if (merged.length >= maxChunks) break
  }

  if (pending && merged.length < maxChunks) {
    if (merged.length > 0 && merged[merged.length - 1]!.length + pending.length + 1 <= maxChunkChars) {
      merged[merged.length - 1] = joinParts(merged[merged.length - 1]!, pending)
    } else {
      for (const piece of splitLongChunk(pending, maxChunkChars)) {
        if (merged.length >= maxChunks) break
        merged.push(piece)
      }
    }
  }

  return merged
}

interface BufferedSentenceSynthesis {
  readonly index: number
  readonly sentence: string
  readonly requestId: string
  readonly controller: AbortController
  contentType?: string
  format?: ButlerTtsFormat
  chunks: Uint8Array[]
  done: boolean
  failed: boolean
  fallbackSystem: boolean
  error?: string
  startedAtMs: number
  firstChunkAtMs: number | null
  waiters: Array<() => void>
  unsubscribe: (() => void) | null
  timeoutTimer: ReturnType<typeof setTimeout> | null
}

function mergeByteChunks(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0
  for (const c of chunks) total += c.byteLength
  const merged = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    merged.set(c, offset)
    offset += c.byteLength
  }
  return merged
}

function wakeWaiters(entry: BufferedSentenceSynthesis): void {
  const list = entry.waiters.splice(0, entry.waiters.length)
  for (const wake of list) {
    try {
      wake()
    } catch {
      // Ignore waiter errors.
    }
  }
}

function disposeEntry(entry: BufferedSentenceSynthesis, adapter: StreamingTtsAdapter, stopRemote: boolean): void {
  if (entry.timeoutTimer !== null) {
    clearTimeout(entry.timeoutTimer)
    entry.timeoutTimer = null
  }
  if (entry.unsubscribe) {
    try {
      entry.unsubscribe()
    } catch {
      // Ignore listener teardown errors.
    }
    entry.unsubscribe = null
  }
  if (stopRemote && !entry.done && !entry.failed) {
    entry.controller.abort()
    try {
      void adapter.stopTts(entry.requestId)
    } catch {
      // Best-effort cancellation.
    }
  }
  entry.done = true
  wakeWaiters(entry)
}

/**
 * Stateful streaming TTS playback queue with bounded prefetch (concurrency 1-2),
 * generation-token stale cancellation, TTFA measurement, and automatic fallback
 * to local SpeechSynthesis when a remote chunk errors or fails decoding.
 */
export class ButlerStreamingTtsQueue {
  private readonly adapter: StreamingTtsAdapter
  private readonly nowFn: () => number
  private generation = 0
  private activeAbortController: AbortController | null = null
  private activeEntries = new Map<string, BufferedSentenceSynthesis>()
  private runUnsubscribe: (() => void) | null = null
  private activeDrainAbort: (() => void) | null = null
  private requestSeq = 0
  private lastMetrics: ButlerTtsStreamMetrics | null = null

  constructor(adapter: StreamingTtsAdapter) {
    this.adapter = adapter
    this.nowFn = adapter.now ?? (() => Date.now())
  }

  get currentGeneration(): number {
    return this.generation
  }

  getLastMetrics(): ButlerTtsStreamMetrics | null {
    return this.lastMetrics
  }

  getActiveCount(): number {
    return this.activeEntries.size
  }

  /** Immediately abort the active generation, stopping all prefetched/playing requests. */
  cancel(): void {
    this.generation += 1
    if (this.activeAbortController) {
      try {
        this.activeAbortController.abort()
      } catch {
        // Ignore abort errors.
      }
      this.activeAbortController = null
    }
    const entries = [...this.activeEntries.values()]
    this.activeEntries.clear()
    for (const entry of entries) {
      disposeEntry(entry, this.adapter, true)
    }
    if (this.runUnsubscribe) {
      try {
        this.runUnsubscribe()
      } catch {
        // Ignore teardown errors.
      }
      this.runUnsubscribe = null
    }
    const drainAbort = this.activeDrainAbort
    this.activeDrainAbort = null
    if (drainAbort) {
      try {
        drainAbort()
      } catch {
        // Ignore drain teardown errors.
      }
    }
  }

  private waitForAudioDrain(
    audioCtx: AudioContext | null,
    endTimeSec: number,
    isCurrent: () => boolean,
  ): Promise<void> {
    if (!audioCtx || !isCurrent()) return Promise.resolve()
    const remainingSec = endTimeSec - audioCtx.currentTime
    if (remainingSec <= 0.01) return Promise.resolve()

    return new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (this.activeDrainAbort === finish) {
          this.activeDrainAbort = null
        }
        resolve()
      }
      this.activeDrainAbort = finish
      const timer = setTimeout(finish, Math.ceil(remainingSec * 1000) + 20)
    })
  }

  private startSentenceSynthesis(
    sentence: string,
    index: number,
    opts: StreamingTtsRunOptions,
    gen: number,
    allowConcurrent: boolean,
  ): BufferedSentenceSynthesis {
    const requestId = `butler-stream-${gen}-${index}-${++this.requestSeq}`
    const controller = new AbortController()
    const entry: BufferedSentenceSynthesis = {
      index,
      sentence,
      requestId,
      controller,
      format: opts.ttsFormat,
      chunks: [],
      done: false,
      failed: false,
      fallbackSystem: false,
      startedAtMs: this.nowFn(),
      firstChunkAtMs: null,
      waiters: [],
      unsubscribe: null,
      timeoutTimer: null,
    }

    const isCurrent = (): boolean => this.generation === gen && !controller.signal.aborted && !(opts.isStale?.() ?? false)

    entry.timeoutTimer = setTimeout(() => {
      if (!entry.done && !entry.failed) {
        entry.failed = true
        entry.fallbackSystem = opts.fallbackToSystem
        entry.error = 'TTS sentence stream timed out'
        disposeEntry(entry, this.adapter, true)
      }
    }, SENTENCE_STREAM_TIMEOUT_MS)

    this.activeEntries.set(requestId, entry)

    void this.adapter
      .startTts({
        requestId,
        text: sentence,
        voice: opts.voice,
        speed: opts.speed,
        instructions: opts.instructions || undefined,
        configOverride: opts.configOverride,
        ...(allowConcurrent ? { allowConcurrent: true } : {}),
      })
      .then((res) => {
        if (!isCurrent()) {
          void this.adapter.stopTts(requestId)
          disposeEntry(entry, this.adapter, false)
          return
        }
        if (!res.ok) {
          entry.failed = true
          entry.fallbackSystem = res.fallbackSystem === true || opts.fallbackToSystem
          entry.error = res.error || 'TTS start failed'
          disposeEntry(entry, this.adapter, false)
        }
      })
      .catch((err: unknown) => {
        if (!isCurrent()) return
        entry.failed = true
        entry.fallbackSystem = opts.fallbackToSystem
        entry.error = err instanceof Error ? err.message : String(err)
        disposeEntry(entry, this.adapter, false)
      })

    return entry
  }

  /**
   * Run a full sentence-level streaming TTS reply with bounded prefetching.
   * Resolves cleanly on completion, abort, or fallback completion.
   */
  async run(opts: StreamingTtsRunOptions): Promise<StreamingTtsRunResult> {
    this.cancel()
    const myGen = ++this.generation
    const runAbort = new AbortController()
    this.activeAbortController = runAbort

    const onExternalAbort = (): void => {
      if (this.generation === myGen) {
        this.cancel()
      }
    }
    if (opts.signal) {
      if (opts.signal.aborted) {
        onExternalAbort()
      } else {
        opts.signal.addEventListener('abort', onExternalAbort, { once: true })
      }
    }

    const startAtMs = this.nowFn()
    let firstChunkAtMs: number | null = null
    let firstAudioAtMs: number | null = null
    let prefetchedCount = 0
    let remoteSentencesSucceeded = 0
    let fallbackTriggered = false

    const isCurrent = (): boolean =>
      this.generation === myGen && !runAbort.signal.aborted && !(opts.isStale?.() ?? false)

    const sentences = splitStreamingTtsSentences(opts.text, opts.splitOptions)
    const buildMetrics = (aborted: boolean, completedAtMs: number | null): ButlerTtsStreamMetrics => ({
      generation: myGen,
      startAtMs,
      firstChunkAtMs,
      firstAudioAtMs,
      completedAtMs,
      ttfaMs: firstAudioAtMs !== null ? Math.max(0, firstAudioAtMs - startAtMs) : null,
      firstChunkLatencyMs: firstChunkAtMs !== null ? Math.max(0, firstChunkAtMs - startAtMs) : null,
      sentenceCount: sentences.length,
      prefetchedCount,
      remoteSentencesSucceeded,
      fallbackTriggered,
      aborted,
      mode: fallbackTriggered
        ? remoteSentencesSucceeded > 0
          ? 'mixed-fallback'
          : 'system'
        : 'remote-stream',
      sentences,
    })

    const finalize = (completed: boolean, aborted: boolean): StreamingTtsRunResult => {
      if (opts.signal) {
        opts.signal.removeEventListener('abort', onExternalAbort)
      }
      if (this.activeAbortController === runAbort) {
        this.activeAbortController = null
      }
      for (const entry of [...this.activeEntries.values()]) {
        if (entry.requestId.startsWith(`butler-stream-${myGen}-`)) {
          this.activeEntries.delete(entry.requestId)
          disposeEntry(entry, this.adapter, true)
        }
      }
      if (this.runUnsubscribe) {
        try {
          this.runUnsubscribe()
        } catch {
          // Ignore teardown errors.
        }
        this.runUnsubscribe = null
      }
      const metrics = buildMetrics(aborted, aborted ? null : this.nowFn())
      this.lastMetrics = metrics
      this.adapter.onMetrics?.(metrics)
      return { completed, aborted, fallbackTriggered, metrics }
    }

    if (sentences.length === 0 || !isCurrent()) {
      return finalize(sentences.length === 0 && isCurrent(), !isCurrent())
    }

    // Subscribe once per run and multiplex events by requestId (O(1) listeners).
    this.runUnsubscribe = this.adapter.onTtsEvent((event) => {
      const entry = this.activeEntries.get(event.requestId)
      if (!entry) return
      if (!isCurrent() || entry.controller.signal.aborted) {
        this.activeEntries.delete(entry.requestId)
        disposeEntry(entry, this.adapter, true)
        return
      }
      if (event.type === 'chunk' && event.chunk && event.chunk.byteLength > 0) {
        if (entry.firstChunkAtMs === null) {
          entry.firstChunkAtMs = this.nowFn()
        }
        if (event.contentType) entry.contentType = event.contentType
        if (event.format) entry.format = event.format
        entry.chunks.push(new Uint8Array(event.chunk))
        wakeWaiters(entry)
        return
      }
      if (event.type === 'done') {
        entry.done = true
        this.activeEntries.delete(entry.requestId)
        disposeEntry(entry, this.adapter, false)
        return
      }
      if (event.type === 'error') {
        entry.failed = true
        entry.fallbackSystem = event.fallbackSystem === true || opts.fallbackToSystem
        entry.error = event.error || 'TTS stream error'
        this.activeEntries.delete(entry.requestId)
        disposeEntry(entry, this.adapter, false)
      }
    })

    const audioCtx = this.adapter.getAudioContext()
    let nextStartTime = audioCtx ? audioCtx.currentTime + 0.02 : 0
    let scheduledAnyAudio = false
    const concurrency: 1 | 2 = opts.prefetchConcurrency === 1 ? 1 : DEFAULT_PREFETCH_CONCURRENCY

    const scheduleBuffer = (audioBuffer: AudioBuffer): boolean => {
      if (!audioCtx || audioBuffer.duration <= 0 || !isCurrent()) return false
      try {
        const source = audioCtx.createBufferSource()
        source.buffer = audioBuffer
        source.connect(audioCtx.destination)
        this.adapter.onAudioSourceCreated?.(source)
        source.onended = () => {
          this.adapter.onAudioSourceEnded?.(source)
        }
        const startAt = Math.max(audioCtx.currentTime + 0.005, nextStartTime)
        source.start(startAt)
        nextStartTime = startAt + audioBuffer.duration
        scheduledAnyAudio = true
        if (firstAudioAtMs === null) {
          firstAudioAtMs = this.nowFn()
        }
        return true
      } catch {
        return false
      }
    }

    const schedulePcmSamples = (samples: Float32Array, sampleRate: number): boolean => {
      if (!audioCtx || samples.length === 0 || !isCurrent()) return false
      try {
        const audioBuffer = audioCtx.createBuffer(1, samples.length, sampleRate)
        audioBuffer.getChannelData(0).set(samples)
        return scheduleBuffer(audioBuffer)
      } catch {
        return false
      }
    }

    const inflightByIndex = new Map<number, BufferedSentenceSynthesis>()
    const ensurePrefetched = (targetIdx: number): BufferedSentenceSynthesis | null => {
      if (targetIdx >= sentences.length || !isCurrent()) return null
      const existing = inflightByIndex.get(targetIdx)
      if (existing) return existing
      const allowConcurrent = concurrency > 1
      const entry = this.startSentenceSynthesis(
        sentences[targetIdx]!,
        targetIdx,
        opts,
        myGen,
        allowConcurrent,
      )
      inflightByIndex.set(targetIdx, entry)
      return entry
    }

    // Start sentence 0 immediately; prefetch sentence 1 if concurrency permits.
    ensurePrefetched(0)
    if (concurrency === 2 && sentences.length > 1) {
      ensurePrefetched(1)
      prefetchedCount += 1
    }

    try {
      for (let idx = 0; idx < sentences.length; idx += 1) {
        if (!isCurrent()) {
          return finalize(false, true)
        }

        const entry = ensurePrefetched(idx)
        if (!entry) return finalize(false, true)

        // Keep at most 1 lookahead sentence prefetched while current sentence plays.
        if (concurrency === 2 && idx + 1 < sentences.length && !inflightByIndex.has(idx + 1)) {
          ensurePrefetched(idx + 1)
          prefetchedCount += 1
        }

        let detectedMode: DetectedAudioStreamMode | null = null
        let parser: StreamingWavParser | null = null
        const probeChunks: Uint8Array[] = []
        let probeLength = 0
        const encodedChunks: Uint8Array[] = []
        let chunkCursor = 0
        let sentenceScheduledAudio = false

        const commitMode = (initialBytes: Uint8Array): void => {
          detectedMode = detectAudioStreamMode(initialBytes, entry.contentType, entry.format)
          if (detectedMode === 'wav-pcm16') {
            parser = createStreamingWavParser()
            const decoded = parser.push(initialBytes)
            if (decoded && schedulePcmSamples(decoded.samples, decoded.sampleRate)) {
              sentenceScheduledAudio = true
            }
          } else if (detectedMode === 'pcm16-raw') {
            parser = createStreamingRawPcm16Parser(TARGET_AUDIO_SAMPLE_RATE)
            const decoded = parser.push(initialBytes)
            if (decoded && schedulePcmSamples(decoded.samples, decoded.sampleRate)) {
              sentenceScheduledAudio = true
            }
          } else {
            encodedChunks.push(initialBytes)
          }
        }

        // Consume arriving chunks for this sentence in strict order.
        while (isCurrent()) {
          while (chunkCursor < entry.chunks.length) {
            const chunk = entry.chunks[chunkCursor++]!
            if (firstChunkAtMs === null) {
              firstChunkAtMs = entry.firstChunkAtMs ?? this.nowFn()
            }
            if (detectedMode === null) {
              probeChunks.push(chunk)
              probeLength += chunk.byteLength
              const mergedHead = probeChunks.length === 1 ? chunk : mergeByteChunks(probeChunks)
              const mayBeWav =
                mergedHead.length >= 4
                  ? mergedHead[0] === 0x52 &&
                    mergedHead[1] === 0x49 &&
                    mergedHead[2] === 0x46 &&
                    mergedHead[3] === 0x46
                  : entry.format === 'wav' || (entry.contentType ?? '').toLowerCase().includes('wav')
              if ((!mayBeWav && probeLength >= 4) || probeLength >= 44) {
                probeChunks.length = 0
                probeLength = 0
                commitMode(mergedHead)
              }
            } else if (detectedMode === 'encoded') {
              encodedChunks.push(chunk)
            } else {
              const decoded = (parser as StreamingWavParser | null)?.push(chunk)
              if (decoded && schedulePcmSamples(decoded.samples, decoded.sampleRate)) {
                sentenceScheduledAudio = true
              }
            }
          }

          if (entry.failed || entry.done) {
            break
          }

          await new Promise<void>((resolve) => {
            entry.waiters.push(resolve)
          })
        }

        this.activeEntries.delete(entry.requestId)
        inflightByIndex.delete(idx)

        if (!isCurrent()) {
          return finalize(false, true)
        }

        let sentenceOk = !entry.failed
        let shouldFallback = entry.fallbackSystem

        if (sentenceOk) {
          if (detectedMode === null && probeLength > 0) {
            const remainingHead = mergeByteChunks(probeChunks)
            probeChunks.length = 0
            probeLength = 0
            commitMode(remainingHead)
          }

          if (detectedMode === 'encoded' && encodedChunks.length > 0) {
            const fullEncoded = mergeByteChunks(encodedChunks)
            encodedChunks.length = 0
            if (audioCtx && typeof audioCtx.decodeAudioData === 'function') {
              try {
                const audioBuffer = await audioCtx.decodeAudioData(fullEncoded.slice().buffer)
                if (!isCurrent()) {
                  return finalize(false, true)
                }
                if (scheduleBuffer(audioBuffer)) {
                  sentenceScheduledAudio = true
                } else {
                  sentenceOk = false
                  shouldFallback = opts.fallbackToSystem
                }
              } catch {
                sentenceOk = false
                shouldFallback = opts.fallbackToSystem
              }
            } else {
              sentenceOk = false
              shouldFallback = opts.fallbackToSystem
            }
          } else if (detectedMode === 'encoded' && encodedChunks.length === 0) {
            sentenceOk = false
            shouldFallback = opts.fallbackToSystem
          } else if (!sentenceScheduledAudio) {
            // HTTP 200 OK with empty bytes, truncated RIFF header (<44B), or 0 PCM samples
            // must be treated as synthesis failure so fallbackToSystem engages cleanly.
            sentenceOk = false
            shouldFallback = opts.fallbackToSystem
          }
        }

        if (sentenceOk) {
          remoteSentencesSucceeded += 1
          continue
        }

        // Cancel any lookahead remote synthesis before falling back or terminating.
        for (const [otherIdx, otherEntry] of inflightByIndex.entries()) {
          this.activeEntries.delete(otherEntry.requestId)
          disposeEntry(otherEntry, this.adapter, true)
          inflightByIndex.delete(otherIdx)
        }

        if (shouldFallback && opts.fallbackToSystem) {
          fallbackTriggered = true
          if (scheduledAnyAudio && audioCtx) {
            await this.waitForAudioDrain(audioCtx, nextStartTime, isCurrent)
          }
          if (!isCurrent()) {
            return finalize(false, true)
          }
          const remainingText = sentenceScheduledAudio
            ? sentences.slice(idx + 1).join(' ')
            : sentences.slice(idx).join(' ')
          if (remainingText.trim()) {
            if (firstAudioAtMs === null) {
              firstAudioAtMs = this.nowFn()
            }
            await this.adapter.speakSystemFallback(remainingText, isCurrent)
          }
          return finalize(isCurrent(), !isCurrent())
        }

        // Non-fallback failure: stop gracefully after draining any already scheduled audio.
        break
      }

      if (isCurrent() && scheduledAnyAudio && audioCtx) {
        await this.waitForAudioDrain(audioCtx, nextStartTime, isCurrent)
      }
      return finalize(isCurrent(), !isCurrent())
    } finally {
      if (this.generation === myGen) {
        if (opts.signal) {
          opts.signal.removeEventListener('abort', onExternalAbort)
        }
        if (this.activeAbortController === runAbort) {
          this.activeAbortController = null
        }
      }
    }
  }
}
