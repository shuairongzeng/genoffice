import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { OutlineNode } from './OutlinePanel'
import { destTop } from './heading-outline'

export interface BookmarkNode {
  title: string
  pageIndex: number
  top?: number | null
  children?: BookmarkNode[]
}

/** Convert an embedded PDF outline tree into editable page-indexed nodes.
 *  Marks unresolvable when any entry uses a URL or unresolved destination. */
export async function resolveOutlineForEdit(
  doc: PDFDocumentProxy | null,
  nodes: OutlineNode[],
): Promise<{ tree: BookmarkNode[]; unresolvable: boolean }> {
  if (!doc) return { tree: [], unresolvable: true }
  let unresolvable = false
  const walk = async (list: OutlineNode[]): Promise<BookmarkNode[]> => {
    const out: BookmarkNode[] = []
    for (const node of list) {
      let pageIndex: number | null = null
      let top: number | null = null
      if (Array.isArray(node.dest)) {
        const ref = node.dest[0]
        try {
          pageIndex =
            typeof ref === 'number'
              ? ref
              : await doc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0])
          top = destTop(node.dest)
        } catch {
          pageIndex = null
        }
      } else if (typeof node.dest === 'string') {
        try {
          const arr = await doc.getDestination(node.dest)
          if (Array.isArray(arr)) {
            const ref = arr[0]
            pageIndex =
              typeof ref === 'number'
                ? ref
                : await doc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0])
            top = destTop(arr)
          }
        } catch {
          pageIndex = null
        }
      }
      if (node.url || pageIndex === null) unresolvable = true
      out.push({
        title: node.title,
        pageIndex: pageIndex ?? 0,
        ...(top !== null ? { top } : {}),
        ...(node.items?.length ? { children: await walk(node.items) } : {}),
      })
    }
    return out
  }
  const tree = await walk(nodes)
  return { tree, unresolvable }
}

/** Mutate one bookmark node by index path (e.g. [0, 1, 0]); returning null deletes it. */
export function mutateBookmark(
  list: BookmarkNode[],
  path: number[],
  fn: (node: BookmarkNode) => BookmarkNode | null,
): BookmarkNode[] {
  if (path.length === 0) return list
  const [head, ...rest] = path
  const next: BookmarkNode[] = []
  list.forEach((node, index) => {
    if (index !== head) {
      next.push(node)
      return
    }
    if (rest.length === 0) {
      const outcome = fn(node)
      if (outcome !== null) next.push(outcome)
      return
    }
    next.push(
      node.children?.length
        ? { ...node, children: mutateBookmark(node.children, rest, fn) }
        : node,
    )
  })
  return next
}
