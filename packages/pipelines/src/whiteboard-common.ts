/**
 * Shared parser and cycle-safe graph/hierarchy analyzer for GenOffice
 * whiteboard `.board` (v1/v2) and simplified whiteboard JSON documents.
 * Electron-free and independent of `apps/whiteboard`.
 */
import { assertNotAborted, PipelineError, stripIllegalXml } from './io'

export const MAX_WHITEBOARD_RAW_CHARS = 32 * 1024 * 1024
export const MAX_FOLDED_DEPTH = 12
export const MAX_GRAPH_NODES = 5000

export type DiagramKind = 'mindmap' | 'swimlane' | 'flowchart' | 'mixed' | 'empty'

export type ConnectorRelation = 'flows_to' | 'branches_to' | 'relates_to' | 'depends_on'

export interface BoardNode {
  id: string
  type: string
  x: number
  y: number
  width: number
  height: number
  text: string
  color?: string
  group?: string
  lane?: string
  link?: string
  fontSize?: number
  depth?: number
  foldedFrom?: string
  isCycleMember?: boolean
}

export interface BoardEdge {
  id: string
  from: string
  to: string
  label?: string
  relation: ConnectorRelation
  bidirectional: boolean
  dashed: boolean
  isCycleEdge?: boolean
}

export interface BoardLane {
  id: string
  title: string
  group?: string
  orientation: 'horizontal' | 'vertical'
  x: number
  y: number
  width: number
  height: number
  nodeIds: string[]
}

export interface HierarchyNode {
  id: string
  text: string
  type: string
  lane?: string
  depth: number
  children: HierarchyNode[]
  edgeLabel?: string
  relation?: ConnectorRelation
}

export interface BoardPageModel {
  id: string
  name: string
  nodes: BoardNode[]
  edges: BoardEdge[]
  lanes: BoardLane[]
  poolTitles: string[]
  diagramKind: DiagramKind
  roots: string[]
  orderedNodeIds: string[]
  hierarchy: HierarchyNode[]
  cycleEdges: Array<{ from: string; to: string; label?: string }>
  warnings: string[]
}

export interface ParsedWhiteboard {
  title: string
  version: number
  pages: BoardPageModel[]
  warnings: string[]
}

interface RawShape {
  id?: unknown
  type?: unknown
  x?: unknown
  y?: unknown
  width?: unknown
  height?: unknown
  text?: unknown
  label?: unknown
  color?: unknown
  group?: unknown
  link?: unknown
  fontSize?: unknown
  from?: unknown
  to?: unknown
  ends?: unknown
  head?: unknown
  tail?: unknown
  dash?: unknown
  vertical?: unknown
  folded?: unknown
  shape?: unknown
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function str(v: unknown): string {
  return typeof v === 'string' ? stripIllegalXml(v).trim() : ''
}

function finNum(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function hexColor(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const trimmed = v.trim().toUpperCase()
  return /^#[0-9A-F]{6}$/.test(trimmed) ? trimmed : undefined
}

function classifyEdge(
  label: string,
  ends: string,
  dash: string,
  shapeCount: number,
  hasMindmapStyle: boolean,
): ConnectorRelation {
  const lower = label.toLowerCase()
  if (/\b(depend|require|block|wait)\b|依赖|前置|阻塞/.test(lower)) return 'depends_on'
  if (ends === 'none') return hasMindmapStyle || shapeCount > 2 ? 'branches_to' : 'relates_to'
  if (ends === 'both' || dash === 'dash' || dash === 'dot' || dash === 'dashDot') {
    return 'relates_to'
  }
  return 'flows_to'
}

function flattenShapes(
  rawShapes: unknown[],
  signal?: AbortSignal,
): { shapes: Array<{ shape: RawShape; foldedFrom?: string; depth: number }>; warnings: string[] } {
  const warnings: string[] = []
  const out: Array<{ shape: RawShape; foldedFrom?: string; depth: number }> = []
  const seenIds = new Set<string>()
  const stack: Array<{ item: unknown; foldedFrom?: string; depth: number }> = []
  for (let i = rawShapes.length - 1; i >= 0; i--) {
    stack.push({ item: rawShapes[i], depth: 0 })
  }

  while (stack.length > 0) {
    assertNotAborted(signal, 'flattening whiteboard shapes')
    if (out.length >= MAX_GRAPH_NODES) {
      warnings.push(`node count capped at ${MAX_GRAPH_NODES}; remaining shapes skipped`)
      break
    }
    const current = stack.pop()!
    const rec = asRecord(current.item)
    if (!rec) continue
    const shape = rec as RawShape
    const id = str(shape.id) || `auto-${out.length + 1}`
    if (seenIds.has(id)) {
      warnings.push(`duplicate shape id "${id}" skipped to prevent graph corruption`)
      continue
    }
    seenIds.add(id)
    out.push({ shape: { ...shape, id }, foldedFrom: current.foldedFrom, depth: current.depth })

    if (Array.isArray(shape.folded) && shape.folded.length > 0) {
      if (current.depth >= MAX_FOLDED_DEPTH) {
        warnings.push(`folded topic depth cap (${MAX_FOLDED_DEPTH}) reached at "${id}"`)
      } else {
        for (let i = shape.folded.length - 1; i >= 0; i--) {
          stack.push({ item: shape.folded[i], foldedFrom: id, depth: current.depth + 1 })
        }
      }
    }
  }
  return { shapes: out, warnings }
}

function nodeSortCompare(a: BoardNode, b: BoardNode): number {
  return a.y - b.y || a.x - b.x || a.id.localeCompare(b.id)
}

function findLaneForNode(lanes: BoardLane[], node: BoardNode): BoardLane | undefined {
  const cx = node.x + node.width / 2
  const cy = node.y + node.height / 2
  return lanes.find(
    (lane) =>
      cx >= lane.x && cx <= lane.x + lane.width && cy >= lane.y && cy <= lane.y + lane.height,
  )
}

function detectDiagramKind(nodes: BoardNode[], edges: BoardEdge[], lanes: BoardLane[]): DiagramKind {
  if (nodes.length === 0 && lanes.length === 0) return 'empty'
  const hasLanes = lanes.length > 0
  const plainBranchEdges = edges.filter((e) => e.relation === 'branches_to').length
  const flowEdges = edges.filter((e) => e.relation === 'flows_to' || e.relation === 'depends_on').length
  if (hasLanes && plainBranchEdges > 0 && flowEdges === 0) return 'mixed'
  if (hasLanes) return 'swimlane'
  if (plainBranchEdges > 0 && flowEdges === 0) return 'mindmap'
  if (flowEdges > 0) return 'flowchart'
  if (plainBranchEdges > 0 && flowEdges > 0) return 'mixed'
  return 'flowchart'
}

/**
 * Parses a GenOffice `.board` document (v1 or v2) or simplified whiteboard JSON
 * into a cycle-safe, deterministically ordered graph/hierarchy model.
 */
export function parseWhiteboard(
  input: string | unknown,
  opts: { signal?: AbortSignal; fallbackTitle?: string } = {},
): ParsedWhiteboard {
  assertNotAborted(opts.signal, 'parsing whiteboard input')
  let parsed: unknown = input
  if (typeof input === 'string') {
    if (input.length > MAX_WHITEBOARD_RAW_CHARS) {
      throw new PipelineError(
        'input_too_large',
        `Whiteboard input exceeds ${MAX_WHITEBOARD_RAW_CHARS} characters`,
      )
    }
    if (!input.trim()) {
      throw new PipelineError('empty_input', 'Whiteboard JSON input is empty')
    }
    try {
      parsed = JSON.parse(input)
    } catch (e) {
      throw new PipelineError(
        'invalid_json',
        `Invalid whiteboard JSON: ${e instanceof Error ? e.message : String(e)}`,
      )
    }
  }

  const root = asRecord(parsed)
  if (!root) {
    throw new PipelineError('invalid_schema', 'Expected a whiteboard JSON object')
  }

  const version = typeof root.version === 'number' ? root.version : 2
  const title =
    str(root.title) || str(root.name) || opts.fallbackTitle?.trim() || 'Whiteboard Summary'
  const globalWarnings: string[] = []

  // Accept v2 pages[], v1 shapes[], or simplified { nodes, edges }.
  const rawPages: Array<{ id: string; name: string; shapes: unknown[] }> = []
  if (Array.isArray(root.pages) && root.pages.length > 0) {
    for (const [idx, rawPage] of root.pages.entries()) {
      const p = asRecord(rawPage)
      if (!p) continue
      const shapes = Array.isArray(p.shapes) ? p.shapes : convertSimplifiedToShapes(p)
      rawPages.push({
        id: str(p.id) || `page-${idx + 1}`,
        name: str(p.name) || `Page ${idx + 1}`,
        shapes,
      })
    }
  } else if (Array.isArray(root.shapes)) {
    rawPages.push({ id: 'page-1', name: 'Page 1', shapes: root.shapes })
  } else if (Array.isArray(root.nodes)) {
    rawPages.push({
      id: 'page-1',
      name: 'Page 1',
      shapes: convertSimplifiedToShapes(root),
    })
  } else {
    throw new PipelineError(
      'invalid_schema',
      'Expected whiteboard JSON with "pages", "shapes", or "nodes" array',
    )
  }

  const pages: BoardPageModel[] = rawPages.map((rawPage) =>
    analyzePage(rawPage.id, rawPage.name, rawPage.shapes, opts.signal),
  )
  for (const p of pages) globalWarnings.push(...p.warnings.map((w) => `[${p.name}] ${w}`))

  return { title, version, pages, warnings: globalWarnings }
}

function convertSimplifiedToShapes(obj: Record<string, unknown>): unknown[] {
  const shapes: unknown[] = []
  const nodes = Array.isArray(obj.nodes) ? obj.nodes : []
  const edges = Array.isArray(obj.edges) ? obj.edges : []
  const lanes = Array.isArray(obj.lanes) ? obj.lanes : []

  for (const [idx, lane] of lanes.entries()) {
    const l = asRecord(lane)
    if (!l) continue
    shapes.push({
      id: str(l.id) || `lane-${idx + 1}`,
      type: 'lane',
      x: finNum(l.x, 0),
      y: finNum(l.y, idx * 160),
      width: Math.max(100, finNum(l.width, 900)),
      height: Math.max(80, finNum(l.height, 150)),
      text: str(l.title) || str(l.text) || `Lane ${idx + 1}`,
      group: str(l.group) || 'pool-1',
      vertical: l.orientation === 'vertical' || l.vertical === true,
    })
  }

  for (const [idx, node] of nodes.entries()) {
    const n = asRecord(node)
    if (!n) continue
    shapes.push({
      id: str(n.id) || `node-${idx + 1}`,
      type: str(n.type) || 'rectangle',
      x: finNum(n.x, (idx % 4) * 220),
      y: finNum(n.y, Math.floor(idx / 4) * 120),
      width: Math.max(10, finNum(n.width, 180)),
      height: Math.max(10, finNum(n.height, 70)),
      text: str(n.text) || str(n.title) || str(n.label),
      color: n.color,
      group: n.group,
      link: n.link,
      fontSize: n.fontSize,
    })
  }

  for (const [idx, edge] of edges.entries()) {
    const e = asRecord(edge)
    if (!e) continue
    shapes.push({
      id: str(e.id) || `edge-${idx + 1}`,
      type: 'arrow',
      from: str(e.from) || str(e.source),
      to: str(e.to) || str(e.target),
      label: str(e.label),
      ends: e.ends ?? (e.bidirectional ? 'both' : undefined),
      dash: e.dash ?? (e.dashed ? 'dash' : undefined),
    })
  }
  return shapes
}

function analyzePage(
  pageId: string,
  pageName: string,
  rawShapes: unknown[],
  signal?: AbortSignal,
): BoardPageModel {
  const { shapes, warnings } = flattenShapes(rawShapes, signal)
  const lanes: BoardLane[] = []
  const poolTitles: string[] = []
  const nodes: BoardNode[] = []
  const rawArrows: Array<{ shape: RawShape; id: string }> = []

  for (const { shape, foldedFrom, depth } of shapes) {
    const type = str(shape.type) || 'rectangle'
    const id = str(shape.id)
    if (type === 'pen' || type === 'image') continue
    if (type === 'pool') {
      const poolText = str(shape.text)
      if (poolText) poolTitles.push(poolText)
      continue
    }
    if (type === 'lane') {
      lanes.push({
        id,
        title: str(shape.text) || id,
        ...(str(shape.group) ? { group: str(shape.group) } : {}),
        orientation: shape.vertical === true ? 'vertical' : 'horizontal',
        x: finNum(shape.x),
        y: finNum(shape.y),
        width: finNum(shape.width, 1),
        height: finNum(shape.height, 1),
        nodeIds: [],
      })
      continue
    }
    if (type === 'arrow') {
      rawArrows.push({ shape, id })
      continue
    }
    const text = str(shape.text) || str(shape.label)
    nodes.push({
      id,
      type: type === 'rectangle' && str(shape.shape) ? str(shape.shape) : type,
      x: finNum(shape.x),
      y: finNum(shape.y),
      width: finNum(shape.width, 1),
      height: finNum(shape.height, 1),
      text: text || `[${type}]`,
      ...(hexColor(shape.color) ? { color: hexColor(shape.color) } : {}),
      ...(str(shape.group) ? { group: str(shape.group) } : {}),
      ...(str(shape.link) ? { link: str(shape.link) } : {}),
      ...(typeof shape.fontSize === 'number' ? { fontSize: shape.fontSize } : {}),
      ...(foldedFrom ? { foldedFrom, depth } : {}),
    })
  }

  // Deterministic reading order for nodes and lanes.
  lanes.sort((a, b) =>
    a.orientation === 'vertical' ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x,
  )
  nodes.sort(nodeSortCompare)

  const nodeById = new Map<string, BoardNode>()
  for (const node of nodes) {
    nodeById.set(node.id, node)
    const lane = findLaneForNode(lanes, node)
    if (lane) {
      node.lane = lane.title
      lane.nodeIds.push(node.id)
    }
  }

  // Build normalized edges, discarding dangling references cleanly.
  const edges: BoardEdge[] = []
  let danglingEdges = 0
  const plainCount = rawArrows.filter(({ shape }) => shape.ends === 'none').length
  const hasMindmapStyle = plainCount > 0 && plainCount === rawArrows.length
  for (const { shape, id } of rawArrows) {
    assertNotAborted(signal, 'resolving whiteboard connectors')
    const from = str(shape.from)
    const to = str(shape.to)
    if (!from || !to || !nodeById.has(from) || !nodeById.has(to)) {
      danglingEdges++
      continue
    }
    const label = str(shape.label)
    const ends = str(shape.ends)
    const dash = str(shape.dash)
    edges.push({
      id,
      from,
      to,
      ...(label ? { label } : {}),
      relation: classifyEdge(label, ends, dash, nodes.length, hasMindmapStyle),
      bidirectional: ends === 'both',
      dashed: dash === 'dash' || dash === 'dot' || dash === 'dashDot',
    })
  }
  if (danglingEdges > 0) {
    warnings.push(`ignored ${danglingEdges} connector(s) with missing endpoint nodes`)
  }
  edges.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.id.localeCompare(b.id))

  // Build adjacency maps.
  const outgoing = new Map<string, BoardEdge[]>()
  const inDegree = new Map<string, number>()
  for (const node of nodes) {
    outgoing.set(node.id, [])
    inDegree.set(node.id, 0)
  }
  for (const edge of edges) {
    outgoing.get(edge.from)!.push(edge)
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1)
  }

  // Iterative 3-color DFS to detect cycles without risking call-stack overflow.
  const WHITE = 0
  const GRAY = 1
  const BLACK = 2
  const color = new Map<string, number>()
  const cycleEdges: Array<{ from: string; to: string; label?: string }> = []
  const cycleNodeIds = new Set<string>()
  for (const node of nodes) color.set(node.id, WHITE)

  for (const start of nodes) {
    if (color.get(start.id) !== WHITE) continue
    color.set(start.id, GRAY)
    const stack: Array<{ id: string; idx: number }> = [{ id: start.id, idx: 0 }]
    while (stack.length > 0) {
      assertNotAborted(signal, 'detecting connector cycles')
      const top = stack[stack.length - 1]!
      const adj = outgoing.get(top.id) ?? []
      if (top.idx >= adj.length) {
        color.set(top.id, BLACK)
        stack.pop()
        continue
      }
      const edge = adj[top.idx++]!
      const targetColor = color.get(edge.to) ?? WHITE
      if (targetColor === GRAY) {
        edge.isCycleEdge = true
        cycleEdges.push({
          from: edge.from,
          to: edge.to,
          ...(edge.label ? { label: edge.label } : {}),
        })
        cycleNodeIds.add(edge.from)
        cycleNodeIds.add(edge.to)
        const targetNode = nodeById.get(edge.to)
        const sourceNode = nodeById.get(edge.from)
        if (targetNode) targetNode.isCycleMember = true
        if (sourceNode) sourceNode.isCycleMember = true
      } else if (targetColor === WHITE) {
        color.set(edge.to, GRAY)
        stack.push({ id: edge.to, idx: 0 })
      }
    }
  }
  if (cycleEdges.length > 0) {
    warnings.push(
      `detected ${cycleEdges.length} cyclic connector(s); broke cycle(s) cleanly for outline traversal`,
    )
  }

  // Kahn's topological order with deterministic reading-order tie breaking.
  const remainingIn = new Map(inDegree)
  const queue = nodes.filter((n) => (remainingIn.get(n.id) ?? 0) === 0).sort(nodeSortCompare)
  const orderedNodeIds: string[] = []
  const orderedSet = new Set<string>()
  while (queue.length > 0) {
    const current = queue.shift()!
    if (orderedSet.has(current.id)) continue
    orderedSet.add(current.id)
    orderedNodeIds.push(current.id)
    for (const edge of outgoing.get(current.id) ?? []) {
      const nextDeg = (remainingIn.get(edge.to) ?? 0) - 1
      remainingIn.set(edge.to, nextDeg)
      if (nextDeg === 0 && !orderedSet.has(edge.to)) {
        const nextNode = nodeById.get(edge.to)
        if (nextNode) {
          queue.push(nextNode)
          queue.sort(nodeSortCompare)
        }
      }
    }
  }
  // Append nodes trapped inside strongly connected components deterministically.
  for (const node of nodes) {
    if (!orderedSet.has(node.id)) {
      orderedSet.add(node.id)
      orderedNodeIds.push(node.id)
      node.isCycleMember = true
    }
  }

  // Pick root nodes: in-degree 0 first; if pure cycle, pick the top-left-most node.
  const zeroInRoots = nodes.filter((n) => (inDegree.get(n.id) ?? 0) === 0).map((n) => n.id)
  const roots =
    zeroInRoots.length > 0 ? zeroInRoots : nodes.length > 0 ? [nodes[0]!.id] : []

  // Build cycle-safe spanning forest hierarchy (each node expanded at most once).
  const expanded = new Set<string>()
  const buildTree = (nodeId: string, depth: number, edge?: BoardEdge): HierarchyNode | null => {
    const node = nodeById.get(nodeId)
    if (!node || expanded.has(nodeId) || depth > 8) return null
    expanded.add(nodeId)
    const children: HierarchyNode[] = []
    for (const outEdge of outgoing.get(nodeId) ?? []) {
      if (outEdge.isCycleEdge || expanded.has(outEdge.to)) continue
      const child = buildTree(outEdge.to, depth + 1, outEdge)
      if (child) children.push(child)
    }
    return {
      id: node.id,
      text: node.text,
      type: node.type,
      ...(node.lane ? { lane: node.lane } : {}),
      depth,
      children,
      ...(edge?.label ? { edgeLabel: edge.label } : {}),
      ...(edge ? { relation: edge.relation } : {}),
    }
  }

  const hierarchy: HierarchyNode[] = []
  for (const rootId of roots) {
    const tree = buildTree(rootId, 0)
    if (tree) hierarchy.push(tree)
  }
  for (const nodeId of orderedNodeIds) {
    if (!expanded.has(nodeId)) {
      const tree = buildTree(nodeId, 0)
      if (tree) hierarchy.push(tree)
    }
  }

  const diagramKind = detectDiagramKind(nodes, edges, lanes)
  return {
    id: pageId,
    name: pageName,
    nodes,
    edges,
    lanes,
    poolTitles,
    diagramKind,
    roots,
    orderedNodeIds,
    hierarchy,
    cycleEdges,
    warnings,
  }
}
