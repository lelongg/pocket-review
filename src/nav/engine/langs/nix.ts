import type { Node } from 'web-tree-sitter'
import type { SymbolKind } from '../../protocol.ts'
import {
  EMPTY,
  ancestors,
  candidates,
  defTarget,
  field,
  fieldOf,
  fileTarget,
  namedKids,
  nodeTarget,
  result,
  type Analysis,
  type Ctx,
  type DefEntry,
  type Host,
  type LangModule,
  type LangResult,
  type Target,
} from '../core.ts'
import { dirname, joinPath } from '../paths.ts'

const IDENTS = new Set(['identifier'])

function bindingSetOf(node: Node): Node | null {
  return namedKids(node).find((k) => k.type === 'binding_set') ?? null
}

function attrsOf(attrpath: Node | null): Node[] {
  return attrpath ? namedKids(attrpath).filter((k) => k.type === 'identifier' || k.type === 'string_expression') : []
}

function analyze(root: Node) {
  const defs: DefEntry[] = []
  const files: string[] = []
  const walk = (n: Node, container: string[]) => {
    for (const k of namedKids(n)) {
      if (k.type === 'binding') {
        const attrs = attrsOf(field(k, 'attrpath'))
        const expr = field(k, 'expression')
        const inLet = n.parent?.type === 'let_expression'
        attrs.forEach((a, i) => {
          if (a.type !== 'identifier') return
          const last = i === attrs.length - 1
          const kind: SymbolKind = last && expr?.type === 'function_expression' ? 'function' : inLet ? 'variable' : 'attribute'
          const p = a.startPosition
          const parentPath = [...container, ...attrs.slice(0, i).map((x) => x.text)]
          const d: DefEntry = { n: a.text, k: kind, l: p.row, c: p.column, e: p.column + a.text.length }
          if (parentPath.length) d.p = parentPath.join('.')
          defs.push(d)
        })
        if (expr) walk(expr, inLet ? container : [...container, ...attrs.map((x) => x.text)])
        continue
      }
      if (k.type === 'inherit' || k.type === 'inherit_from') {
        const attrs = field(k, 'attrs')
        for (const a of attrs ? namedKids(attrs) : []) {
          if (a.type !== 'identifier') continue
          const p = a.startPosition
          const d: DefEntry = { n: a.text, k: 'attribute', l: p.row, c: p.column, e: p.column + a.text.length }
          if (container.length) d.p = container.join('.')
          defs.push(d)
        }
        continue
      }
      if (k.type === 'path_expression') {
        files.push(k.text)
        continue
      }
      walk(k, container)
    }
  }
  walk(root, [])
  return { defs, imports: [], files }
}

function resolvePathText(host: Host, from: string, text: string): string | null {
  if (!text.startsWith('.') && !text.startsWith('/')) return null
  const p = text.startsWith('/') ? null : joinPath(dirname(from), text)
  if (p === null) return null
  if (host.exists(p) && p.endsWith('.nix')) return p
  if (host.exists(`${p}/default.nix`)) return `${p}/default.nix`
  if (host.exists(`${p}.nix`)) return `${p}.nix`
  return null
}

interface Binding {
  node: Node
  value: Node | null
  kind: SymbolKind
  inheritFrom?: Node
  inheritPlain?: boolean
}

function setBindings(set: Node | null, name: string): Binding | null {
  if (!set) return null
  for (const b of namedKids(set)) {
    if (b.type === 'binding') {
      const attrs = attrsOf(field(b, 'attrpath'))
      if (attrs[0]?.text === name) {
        const expr = field(b, 'expression')
        return { node: attrs[0], value: attrs.length === 1 ? expr : null, kind: expr?.type === 'function_expression' ? 'function' : 'variable' }
      }
    } else if (b.type === 'inherit' || b.type === 'inherit_from') {
      const attrs = field(b, 'attrs')
      const hit = attrs ? namedKids(attrs).find((a) => a.text === name) : null
      if (hit) return { node: hit, value: null, kind: 'attribute', inheritFrom: field(b, 'expression') ?? undefined, inheritPlain: b.type === 'inherit' }
    }
  }
  return null
}

function scopeBinding(scope: Node, name: string, ref: Node): Binding | null {
  switch (scope.type) {
    case 'let_expression':
    case 'rec_attrset_expression':
      return setBindings(bindingSetOf(scope), name)
    case 'function_expression': {
      const u = field(scope, 'universal')
      if (u?.text === name) return { node: u, value: null, kind: 'parameter' }
      const formals = field(scope, 'formals')
      for (const f of formals ? namedKids(formals) : []) {
        const n = field(f, 'name')
        if (n?.text === name) return { node: n, value: field(f, 'default'), kind: 'parameter' }
      }
      return null
    }
  }
  void ref
  return null
}

function findLocal(node: Node, name: string): { binding: Binding | null; withs: Node[] } {
  const withs: Node[] = []
  let skipUntil: Node | null = null
  const inherit = ancestors(node).find((a) => a.type === 'inherit')
  if (inherit && node.parent?.type === 'inherited_attrs') {
    const set = inherit.parent
    skipUntil = set?.parent ?? null
  }
  for (const scope of ancestors(node)) {
    if (skipUntil) {
      if (scope.startIndex === skipUntil.startIndex && scope.type === skipUntil.type) skipUntil = null
      continue
    }
    if (scope.type === 'with_expression') {
      const body = field(scope, 'body')
      if (body && body.startIndex <= node.startIndex && node.endIndex <= body.endIndex) {
        const env = field(scope, 'environment')
        if (env) withs.push(env)
      }
      continue
    }
    const b = scopeBinding(scope, name, node)
    if (b) return { binding: b, withs }
  }
  return { binding: null, withs }
}

function unwrap(node: Node | null): Node | null {
  let n = node
  for (let i = 0; n && i < 20; i++) {
    if (n.type === 'parenthesized_expression') n = namedKids(n)[0] ?? null
    else if (n.type === 'function_expression') n = field(n, 'body')
    else if (n.type === 'let_expression' || n.type === 'with_expression' || n.type === 'assert_expression') n = field(n, 'body')
    else return n
  }
  return n
}

function importPath(node: Node | null): string | null {
  let n = node ? unwrap(node) : null
  while (n?.type === 'apply_expression') {
    const fn = field(n, 'function')
    const arg = field(n, 'argument')
    const fname = fn?.type === 'variable_expression' ? fn.text : fn?.type === 'select_expression' ? fn.text.split('.').pop() : null
    if (arg?.type === 'path_expression' && fname && /^(import|callPackage|callPackages|.*[cC]allPackage)$/.test(fname)) return arg.text
    n = fn
  }
  return null
}

type Source = { kind: 'set'; path: string; set: Node } | { kind: 'file'; path: string }

async function sourceOf(ctx: Ctx, path: string, expr: Node | null, depth: number): Promise<Source | null> {
  if (!expr || depth > 6) return null
  const u = unwrap(expr)
  if (!u) return null
  if (u.type === 'attrset_expression' || u.type === 'rec_attrset_expression') return { kind: 'set', path, set: u }
  const ip = importPath(u)
  if (ip) {
    const file = resolvePathText(ctx.host, path, ip)
    return file ? { kind: 'file', path: file } : null
  }
  if (u.type === 'path_expression') {
    const file = resolvePathText(ctx.host, path, u.text)
    return file ? { kind: 'file', path: file } : null
  }
  if (u.type === 'variable_expression') {
    const id = field(u, 'name')
    if (!id) return null
    const { binding } = findLocal(id, id.text)
    if (binding?.value) return sourceOf(ctx, path, binding.value, depth + 1)
    return null
  }
  if (u.type === 'select_expression') {
    const base = await sourceOf(ctx, path, field(u, 'expression'), depth + 1)
    const attrs = attrsOf(field(u, 'attrpath'))
    return walkAttrs(ctx, base, attrs.map((a) => a.text), depth + 1)
  }
  return null
}

async function topSet(ctx: Ctx, file: string): Promise<{ path: string; set: Node } | null> {
  const parsed = await ctx.host.parse(file)
  if (!parsed) return null
  const expr = namedKids(parsed.root)[0] ?? null
  const u = unwrap(expr)
  if (u && (u.type === 'attrset_expression' || u.type === 'rec_attrset_expression')) return { path: file, set: u }
  return null
}

async function findAttr(ctx: Ctx, src: Source | null, name: string): Promise<{ path: string; binding: Binding } | null> {
  if (!src) return null
  const s = src.kind === 'set' ? { path: src.path, set: src.set } : await topSet(ctx, src.path)
  if (!s) return null
  const b = setBindings(bindingSetOf(s.set), name)
  return b ? { path: s.path, binding: b } : null
}

async function walkAttrs(ctx: Ctx, src: Source | null, names: string[], depth: number): Promise<Source | null> {
  let cur = src
  for (const n of names) {
    const hit = await findAttr(ctx, cur, n)
    if (!hit?.binding.value) return null
    cur = await sourceOf(ctx, hit.path, hit.binding.value, depth + 1)
  }
  return cur
}

async function resolve(ctx: Ctx): Promise<LangResult> {
  const { node, name, host, path, analysis } = ctx
  const pathNode = [node, ...ancestors(node)].find((a) => a.type === 'path_expression')
  if (pathNode) {
    const file = resolvePathText(host, path, pathNode.text)
    return file ? result('path', [fileTarget(file)]) : EMPTY
  }
  if (node.type !== 'identifier') return EMPTY
  const parent = node.parent

  if (parent?.type === 'attrpath') {
    const holder = parent.parent
    if (holder?.type === 'select_expression' || holder?.type === 'has_attr_expression') {
      const attrs = attrsOf(parent)
      const idx = attrs.findIndex((a) => a.startIndex === node.startIndex)
      const base = await sourceOf(ctx, path, field(holder, 'expression'), 0)
      const owner = await walkAttrs(ctx, base, attrs.slice(0, idx).map((a) => a.text), 0)
      const hit = await findAttr(ctx, owner, name)
      if (hit) return result('member', [nodeTarget(hit.path, hit.binding.node, hit.binding.kind)])
      const list = await host.lookup(name, path, (e) => e.def.k !== 'variable')
      return { defs: [], candidates: candidates(list), via: list.length ? 'index' : null, kind: 'attribute' }
    }
    const own = analysis.defs.find((d) => d.l === node.startPosition.row && d.c === node.startPosition.column)
    if (own) return result('file', [defTarget(path, own)], own.k)
  }

  if (parent?.type === 'inherited_attrs') {
    const holder = parent.parent
    if (holder?.type === 'inherit_from') {
      const base = await sourceOf(ctx, path, field(holder, 'expression'), 0)
      const hit = await findAttr(ctx, base, name)
      if (hit) return result('member', [nodeTarget(hit.path, hit.binding.node, hit.binding.kind)])
      const list = await host.lookup(name, path, (e) => e.def.k !== 'variable')
      return { defs: [], candidates: candidates(list), via: list.length ? 'index' : null, kind: 'attribute' }
    }
  }

  if (parent?.type === 'formal' && fieldOf(node) === 'name') {
    const t = nodeTarget(path, node, 'parameter')
    return result('local', [t], 'parameter', t)
  }

  const { binding, withs } = findLocal(node, name)
  if (binding) {
    if (binding.inheritFrom) {
      const base = await sourceOf(ctx, path, binding.inheritFrom, 0)
      const hit = await findAttr(ctx, base, name)
      if (hit) return result('member', [nodeTarget(hit.path, hit.binding.node, hit.binding.kind)])
    }
    const top = analysis.defs.find((d) => d.l === binding.node.startPosition.row && d.c === binding.node.startPosition.column)
    const t = nodeTarget(path, binding.node, top?.k ?? binding.kind, top?.p)
    return result(top ? 'file' : 'local', [t], t.kind, binding.kind === 'parameter' || !top ? t : undefined)
  }
  for (const env of withs) {
    const src = await sourceOf(ctx, path, env, 0)
    const hit = await findAttr(ctx, src, name)
    if (hit) return result('member', [nodeTarget(hit.path, hit.binding.node, hit.binding.kind)])
  }
  const list = await host.lookup(name, path)
  const out: Target[] = candidates(list)
  return { defs: [], candidates: out, via: out.length ? 'index' : null, kind: list[0]?.def.k }
}

function localBinding(node: Node): Node | null {
  if (node.type !== 'identifier' || node.parent?.type !== 'variable_expression') return null
  return findLocal(node, node.text).binding?.node ?? null
}

function importedFiles(path: string, analysis: Analysis, host: Host): string[] {
  const out = new Set<string>()
  for (const f of analysis.files ?? []) {
    const r = resolvePathText(host, path, f)
    if (r) out.add(r)
  }
  out.delete(path)
  return [...out]
}

export const nix: LangModule = {
  family: 'nix',
  langs: ['nix'],
  identTypes: IDENTS,
  analyze,
  resolve,
  importedFiles,
  localBinding,
}
