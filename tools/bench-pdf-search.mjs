/**
 * Reproducible benchmark: linear O(N*M) vs binary-search O(M log N) PDF rangeRects lookup.
 * Runs 2x per dataset to prove determinism and zero drift.
 *
 * Usage: node docs/reports/exp-w6-modular-truths/bench-search.mjs
 */
import { performance } from 'node:perf_hooks'

function buildSyntheticPage(itemCount) {
  const items = []
  const chunks = []
  let pos = 0
  for (let i = 0; i < itemCount; i++) {
    const s = i % 5 === 0 ? 'invoice' : 'payload'
    items.push({
      start: pos,
      end: pos + s.length,
      x: (i % 80) * 8,
      y: Math.floor(i / 80) * 12,
      w: 35,
      h: 10,
      rot: i % 97 === 0,
    })
    chunks.push(s, ' ')
    pos += s.length + 1
  }
  const text = chunks.join('')
  return { text, items }
}

function rangeRectsLinear(items, s, e) {
  const rects = []
  for (const it of items) {
    if (it.end <= s || it.start >= e) continue
    const len = it.end - it.start
    const lo = (Math.max(s, it.start) - it.start) / len
    const hi = (Math.min(e, it.end) - it.start) / len
    const x1 = it.x + it.w * lo
    const x2 = it.x + it.w * hi
    if (x2 - x1 < 0.01) continue
    rects.push([x1, it.y, x2, it.y + it.h])
  }
  const rotated = items.some((it) => it.rot && it.end > s && it.start < e)
  return { rects, rotated }
}

function firstItemEndingAfter(items, s) {
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (items[mid].end <= s) lo = mid + 1
    else hi = mid
  }
  return lo
}

function rangeRectsBinary(items, s, e) {
  const rects = []
  let rotated = false
  if (s >= e || items.length === 0) return { rects, rotated }
  for (let i = firstItemEndingAfter(items, s); i < items.length; i++) {
    const it = items[i]
    if (it.start >= e) break
    if (it.end <= s) continue
    if (it.rot) rotated = true
    const len = it.end - it.start
    const lo = (Math.max(s, it.start) - it.start) / len
    const hi = (Math.min(e, it.end) - it.start) / len
    const x1 = it.x + it.w * lo
    const x2 = it.x + it.w * hi
    if (x2 - x1 < 0.01) continue
    rects.push([x1, it.y, x2, it.y + it.h])
  }
  return { rects, rotated }
}

function runBench(itemCount, query = 'invoice', cap = 1000) {
  const { text, items } = buildSyntheticPage(itemCount)
  const hits = []
  let from = 0
  while (hits.length < cap) {
    const s = text.indexOf(query, from)
    if (s < 0) break
    hits.push([s, s + query.length])
    from = s + query.length
  }

  // Warmup
  for (const [s, e] of hits.slice(0, 20)) {
    rangeRectsLinear(items, s, e)
    rangeRectsBinary(items, s, e)
  }

  const runs = []
  for (let r = 1; r <= 2; r++) {
    const t0 = performance.now()
    let linChecksum = 0
    for (const [s, e] of hits) {
      const res = rangeRectsLinear(items, s, e)
      linChecksum += res.rects.length + (res.rotated ? 100 : 0)
    }
    const linMs = performance.now() - t0

    const t1 = performance.now()
    let binChecksum = 0
    for (const [s, e] of hits) {
      const res = rangeRectsBinary(items, s, e)
      binChecksum += res.rects.length + (res.rotated ? 100 : 0)
    }
    const binMs = performance.now() - t1

    if (linChecksum !== binChecksum) {
      throw new Error(`Checksum mismatch! linear=${linChecksum} binary=${binChecksum}`)
    }
    runs.push({
      run: r,
      items: itemCount,
      matches: hits.length,
      linearMs: Number(linMs.toFixed(2)),
      binaryMs: Number(binMs.toFixed(2)),
      speedup: Number((linMs / Math.max(binMs, 0.001)).toFixed(1)),
      checksum: binChecksum,
    })
  }
  return runs
}

const results = [
  ...runBench(5000),
  ...runBench(10000),
  ...runBench(20000),
]
console.log(JSON.stringify(results, null, 2))
