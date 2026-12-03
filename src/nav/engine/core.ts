import { Query, type Language, type Node } from 'web-tree-sitter'
import type { LangId, ResolutionVia, Side, SymbolKind } from '../protocol.ts'

export interface DefEntry {
  n: string
  k: SymbolKind
  l: number
  c: number
  e: number
  p?: string
  x?: 1
}

export type ImportKind = 'named' | 'default' | 'namespace' | 'glob' | 'module' | 'source' | 'reexport' | 'reexport-all' | 'reexport-ns'

export interface ImportEntry {
  local: string
  imported: string
  source: string
  kind: ImportKind
  l: number
  c: number
}

export interface Analysis {
  v: number
  lang: LangId
  defs: DefEntry[]
  imports: ImportEntry[]
  aliases?: [string, string][]
  files?: string[]
  idents: Record<string, number[]>
}

export interface Target {
  path: string
  line: number
  col: number
  endCol: number
  name: string
  kind: SymbolKind
  container?: string
}

export interface LangResult {
  defs: Target[]
  candidates: Target[]
  via: ResolutionVia | null
  kind?: SymbolKind
  local?: Target
  name?: string
}

export interface IndexEntry {
  path: string
  def: DefEntry
}

export interface Parsed {
  root: Node
  source: string
  lang: LangId
}

export interface Host {
  side: Side
  exists(path: string): boolean
  isIndexable(path: string): boolean
  paths(): string[]
  analysis(path: string): Promise<Analysis | null>
  parse(path: string): Promise<Parsed | null>
  lookup(name: string, from: string, accept?: (e: IndexEntry) => boolean): Promise<IndexEntry[]>
}

export interface Ctx {
  side: Side
  path: string
  lang: LangId
  root: Node
  node: Node
  name: string
  analysis: Analysis
  host: Host
}

export interface LangModule {
  family: string
  langs: LangId[]
  identTypes: Set<string>
  analyze(root: Node, path: string, lang: LangId): Pick<Analysis, 'defs' | 'imports' | 'aliases' | 'files'>
  resolve(ctx: Ctx): Promise<LangResult>
  importedFiles(path: string, analysis: Analysis, host: Host): string[]
  localBinding(node: Node): Node | null
  identName?(node: Node): string
}

export const EMPTY: LangResult = { defs: [], candidates: [], via: null }

export function nodeTarget(path: string, node: Node, kind: SymbolKind, container?: string, name?: string): Target {
  const s = node.startPosition
  const e = node.endPosition
  return {
    path,
    line: s.row,
    col: s.column,
    endCol: e.row === s.row ? e.column : s.column + (name ?? node.text).length,
    name: name ?? node.text,
    kind,
    container,
  }
}

export function defTarget(path: string, d: DefEntry): Target {
  return { path, line: d.l, col: d.c, endCol: d.e, name: d.n, kind: d.k, container: d.p }
}

export function fileTarget(path: string): Target {
  const base = path.slice(path.lastIndexOf('/') + 1)
  return { path, line: 0, col: 0, endCol: 0, name: base, kind: 'file' }
}

export function ancestors(node: Node): Node[] {
  const out: Node[] = []
  for (let n = node.parent; n; n = n.parent) out.push(n)
  return out
}

export function contains(outer: Node, inner: Node): boolean {
  return outer.startIndex <= inner.startIndex && inner.endIndex <= outer.endIndex
}

export function sameNode(a: Node | null | undefined, b: Node | null | undefined): boolean {
  return !!a && !!b && a.startIndex === b.startIndex && a.endIndex === b.endIndex && a.type === b.type
}

export function namedKids(node: Node): Node[] {
  const out: Node[] = []
  for (let i = 0; i < node.namedChildCount; i++) {
    const c = node.namedChild(i)
    if (c) out.push(c)
  }
  return out
}

export function kids(node: Node): Node[] {
  const out: Node[] = []
  for (let i = 0; i < node.childCount; i++) {
    const c = node.child(i)
    if (c) out.push(c)
  }
  return out
}

export function field(node: Node | null | undefined, name: string): Node | null {
  return node ? node.childForFieldName(name) : null
}

export function fieldOf(node: Node): string | null {
  const p = node.parent
  if (!p) return null
  for (let i = 0; i < p.childCount; i++) {
    const c = p.child(i)
    if (c && c.startIndex === node.startIndex && c.endIndex === node.endIndex && c.type === node.type) return p.fieldNameForChild(i)
  }
  return null
}

export function collectIdents(root: Node, types: Set<string>, nameOf?: (n: Node) => string): Record<string, number[]> {
  const out: Record<string, number[]> = Object.create(null)
  const cursor = root.walk()
  let done = false
  while (!done) {
    const t = cursor.nodeType
    if (types.has(t)) {
      const n = cursor.currentNode
      const name = nameOf ? nameOf(n) : n.text
      if (name && name.length < 128) {
        const p = n.startPosition
        ;(out[name] ??= []).push(p.row, p.column)
      }
    }
    if (cursor.gotoFirstChild()) continue
    while (!cursor.gotoNextSibling()) {
      if (!cursor.gotoParent()) {
        done = true
        break
      }
    }
  }
  cursor.delete()
  return out
}

export function dedupeTargets(list: Target[]): Target[] {
  const seen = new Set<string>()
  return list.filter((t) => {
    const k = `${t.path}:${t.line}:${t.col}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

export function result(via: ResolutionVia, defs: Target[], kind?: SymbolKind, local?: Target): LangResult {
  return { defs: dedupeTargets(defs), candidates: [], via, kind: kind ?? defs[0]?.kind, local }
}

export function candidates(list: IndexEntry[], limit = 30): Target[] {
  return dedupeTargets(list.slice(0, limit).map((e) => defTarget(e.path, e.def)))
}

export function isTopLevelDef(d: DefEntry): boolean {
  return !d.p
}

export interface Tag {
  kind: SymbolKind
  name: Node
  def: Node
}

const queryCache = new Map<Language, Map<string, Query>>()

export function query(language: Language, src: string): Query {
  let m = queryCache.get(language)
  if (!m) queryCache.set(language, (m = new Map()))
  let q = m.get(src)
  if (!q) m.set(src, (q = new Query(language, src)))
  return q
}

export function runTags(root: Node, src: string): Tag[] {
  const q = query(root.tree.language, src)
  const out: Tag[] = []
  const seen = new Set<number>()
  for (const m of q.matches(root)) {
    let name: Node | null = null
    let def: Node | null = null
    let kind: SymbolKind | null = null
    for (const c of m.captures) {
      if (c.name === 'name') name = c.node
      else if (c.name.startsWith('definition.')) {
        def = c.node
        kind = c.name.slice(11) as SymbolKind
      }
    }
    if (!name || !def || !kind || seen.has(name.startIndex)) continue
    seen.add(name.startIndex)
    out.push({ kind, name, def })
  }
  return out
}

export function tagDef(t: Tag, container?: string, exported?: boolean, kind?: SymbolKind, name?: string): DefEntry {
  const s = t.name.startPosition
  const e = t.name.endPosition
  const n = name ?? t.name.text
  const d: DefEntry = { n, k: kind ?? t.kind, l: s.row, c: s.column, e: e.row === s.row ? e.column : s.column + n.length }
  if (container) d.p = container
  if (exported) d.x = 1
  return d
}
