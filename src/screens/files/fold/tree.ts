import type { Node, Tree } from 'web-tree-sitter'
import { closerOnly, FoldCollector, type FoldRange } from './ranges.ts'

const OPEN = new Set(['{', '[', '(', '`', "''", '"', '#{', '${', '@{'])
const CLOSE = new Set(['}', ']', ')', '`', "''", '"'])
const WHOLE = new Set(['jsx_element', 'switch_case', 'switch_default'])

function isComment(type: string): boolean {
  return type.endsWith('comment')
}

export function foldsFromTree(tree: Tree, lines: string[]): FoldRange[] {
  const out = new FoldCollector()
  let run: { from: number; to: number } | null = null
  const flush = () => {
    if (run) out.add(run.from + 1, run.to + 1)
    run = null
  }
  const ownsLine = (node: Node): boolean => {
    const row = node.startPosition.row
    return (lines[row] ?? '').slice(0, node.startPosition.column).trim() === ''
  }
  const addNode = (node: Node, keepEnd: boolean) => {
    const s = node.startPosition.row
    const e = node.endPosition.row
    const last = node.lastChild
    const keep = keepEnd && !!last && last.startPosition.row === e && closerOnly((lines[e] ?? '').slice(0, last.startPosition.column))
    out.add(s + 1, keep ? e : e + 1)
  }

  const visit = (node: Node) => {
    const multi = node.endPosition.row > node.startPosition.row
    const type = node.type
    if (isComment(type)) {
      if (!ownsLine(node)) return
      const s = node.startPosition.row
      const e = node.endPosition.row - (node.endPosition.column === 0 ? 1 : 0)
      if (run && s <= run.to + 1) run.to = Math.max(run.to, e)
      else {
        flush()
        run = { from: s, to: e }
      }
      return
    }
    if (!multi) return
    if (type === 'let_expression') {
      const kw = node.children.find((c) => c && !c.isNamed && c.type === 'in')
      if (kw) out.add(node.startPosition.row + 1, kw.startPosition.row)
    } else if (WHOLE.has(type)) {
      addNode(node, type === 'jsx_element')
    } else if (node.childCount >= 2) {
      const first = node.firstChild
      const last = node.lastChild
      if (first && last && !first.isNamed && !last.isNamed && OPEN.has(first.type) && CLOSE.has(last.type)) addNode(node, true)
    }
    for (let i = 0; i < node.childCount; i++) {
      const c = node.child(i)
      if (!c) continue
      if (!isComment(c.type)) flush()
      visit(c)
    }
    flush()
  }

  visit(tree.rootNode)
  flush()
  return out.ranges()
}
