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
  runTags,
  tagDef,
  type Analysis,
  type Ctx,
  type DefEntry,
  type Host,
  type ImportEntry,
  type LangModule,
  type LangResult,
  type Target,
} from '../core.ts'
import { basename, dirname } from '../paths.ts'

const TAGS = `
(struct_item name: (type_identifier) @name) @definition.struct
(enum_item name: (type_identifier) @name) @definition.enum
(union_item name: (type_identifier) @name) @definition.struct
(type_item name: (type_identifier) @name) @definition.type
(function_item name: (identifier) @name) @definition.function
(function_signature_item name: (identifier) @name) @definition.method
(trait_item name: (type_identifier) @name) @definition.trait
(mod_item name: (identifier) @name) @definition.module
(macro_definition name: (identifier) @name) @definition.macro
(const_item name: (identifier) @name) @definition.const
(static_item name: (identifier) @name) @definition.static
(enum_variant name: (identifier) @name) @definition.variant
(field_declaration name: (field_identifier) @name) @definition.field
(associated_type name: (type_identifier) @name) @definition.type
`

const IDENTS = new Set(['identifier', 'type_identifier', 'field_identifier', 'shorthand_field_identifier'])

const ITEMS = new Set([
  'struct_item',
  'enum_item',
  'union_item',
  'type_item',
  'function_item',
  'trait_item',
  'mod_item',
  'macro_definition',
  'const_item',
  'static_item',
])

function typeName(node: Node | null): string | undefined {
  if (!node) return undefined
  if (node.type === 'type_identifier') return node.text
  if (node.type === 'generic_type') return typeName(field(node, 'type'))
  if (node.type === 'scoped_type_identifier') return field(node, 'name')?.text
  if (node.type === 'reference_type') return typeName(field(node, 'type'))
  return undefined
}

function containerOf(def: Node): { name?: string; inImpl: boolean; local: boolean } {
  for (let n = def.parent; n; n = n.parent) {
    if (n.type === 'impl_item') return { name: typeName(field(n, 'type')), inImpl: true, local: false }
    if (n.type === 'trait_item') return { name: field(n, 'name')?.text, inImpl: true, local: false }
    if (n.type === 'struct_item' || n.type === 'enum_item' || n.type === 'union_item') return { name: field(n, 'name')?.text, inImpl: false, local: false }
    if (n.type === 'function_item' || n.type === 'closure_expression') return { inImpl: false, local: true }
    if (n.type === 'mod_item') return { inImpl: false, local: false }
  }
  return { inImpl: false, local: false }
}

function isPub(def: Node): boolean {
  return namedKids(def).some((k) => k.type === 'visibility_modifier')
}

function segments(node: Node | null): string[] | null {
  if (!node) return []
  switch (node.type) {
    case 'identifier':
    case 'type_identifier':
    case 'crate':
    case 'self':
    case 'super':
    case 'metavariable':
      return [node.text]
    case 'scoped_identifier':
    case 'scoped_type_identifier': {
      const p = field(node, 'path')
      const pre = p ? segments(p) : []
      const n = field(node, 'name')
      if (!pre || !n) return null
      return [...pre, n.text]
    }
    case 'generic_type':
      return segments(field(node, 'type'))
  }
  return null
}

function walkUse(node: Node, prefix: string[], out: ImportEntry[]) {
  const at = node.startPosition
  const push = (local: string, path: string[], kind: ImportEntry['kind'], n: Node) => {
    if (!path.length) return
    out.push({
      local,
      imported: kind === 'glob' ? '*' : path[path.length - 1],
      source: (kind === 'glob' ? path : path.slice(0, -1)).join('::'),
      kind,
      l: n.startPosition.row,
      c: n.startPosition.column,
    })
  }
  switch (node.type) {
    case 'identifier':
    case 'crate':
    case 'super':
    case 'scoped_identifier': {
      const segs = segments(node)
      if (segs) push(segs[segs.length - 1], [...prefix, ...segs], 'named', field(node, 'name') ?? node)
      return
    }
    case 'self':
      if (prefix.length) push(prefix[prefix.length - 1], prefix, 'named', node)
      return
    case 'use_as_clause': {
      const segs = segments(field(node, 'path'))
      const alias = field(node, 'alias')
      if (segs && alias) push(alias.text, [...prefix, ...segs], 'named', alias)
      return
    }
    case 'scoped_use_list': {
      const p = field(node, 'path')
      const segs = p ? segments(p) : []
      const list = field(node, 'list')
      if (segs && list) for (const k of namedKids(list)) walkUse(k, [...prefix, ...segs], out)
      return
    }
    case 'use_list':
      for (const k of namedKids(node)) walkUse(k, prefix, out)
      return
    case 'use_wildcard': {
      const inner = namedKids(node)[0]
      const segs = inner ? segments(inner) : []
      if (segs) out.push({ local: '*', imported: '*', source: [...prefix, ...segs].join('::'), kind: 'glob', l: at.row, c: at.column })
      return
    }
  }
}

function analyze(root: Node) {
  const defs: DefEntry[] = []
  for (const t of runTags(root, TAGS)) {
    const c = containerOf(t.def)
    if (c.local) continue
    let kind: SymbolKind = t.kind
    if (kind === 'function' && c.inImpl) kind = 'method'
    defs.push(tagDef(t, c.name, isPub(t.def), kind))
  }
  const imports: ImportEntry[] = []
  const files: string[] = []
  const visit = (n: Node) => {
    for (const k of namedKids(n)) {
      if (k.type === 'use_declaration') {
        const arg = field(k, 'argument')
        if (arg) walkUse(arg, [], imports)
      } else if (k.type === 'mod_item') {
        const body = field(k, 'body')
        const name = field(k, 'name')
        if (!body && name) files.push(name.text)
      } else if (k.type === 'declaration_list' || k.type === 'mod_item') visit(k)
    }
  }
  visit(root)
  return { defs, imports, files }
}

interface Crate {
  root: string
  src: string
}

function crateOf(host: Host, path: string): Crate {
  let dir = dirname(path)
  for (;;) {
    if (host.exists(dir ? `${dir}/Cargo.toml` : 'Cargo.toml')) return { root: dir, src: dir ? `${dir}/src` : 'src' }
    if (!dir) break
    dir = dirname(dir)
  }
  return { root: '', src: 'src' }
}

function moduleOf(host: Host, path: string): { crate: Crate; mod: string[]; childDir: string } {
  const crate = crateOf(host, path)
  const prefix = crate.src + '/'
  if (!path.startsWith(prefix)) return { crate, mod: [], childDir: dirname(path) }
  const rel = path.slice(prefix.length)
  if (rel === 'lib.rs' || rel === 'main.rs' || rel.startsWith('bin/')) return { crate, mod: [], childDir: dirname(path) }
  const parts = rel.replace(/\.rs$/, '').split('/')
  if (parts[parts.length - 1] === 'mod') {
    parts.pop()
    return { crate, mod: parts, childDir: dirname(path) }
  }
  return { crate, mod: parts, childDir: path.replace(/\.rs$/, '') }
}

function moduleFile(host: Host, crate: Crate, mod: string[]): string | null {
  if (!mod.length) {
    for (const f of ['lib.rs', 'main.rs']) if (host.exists(`${crate.src}/${f}`)) return `${crate.src}/${f}`
    return null
  }
  const base = `${crate.src}/${mod.join('/')}`
  if (host.exists(`${base}.rs`)) return `${base}.rs`
  if (host.exists(`${base}/mod.rs`)) return `${base}/mod.rs`
  return null
}

function childModuleFile(host: Host, path: string, name: string): string | null {
  const { childDir } = moduleOf(host, path)
  const base = childDir ? `${childDir}/${name}` : name
  if (host.exists(`${base}.rs`)) return `${base}.rs`
  if (host.exists(`${base}/mod.rs`)) return `${base}/mod.rs`
  return null
}

function workspaceCrate(host: Host, name: string): Crate | null {
  const want = name.replace(/-/g, '_')
  for (const p of host.paths()) {
    if (!p.endsWith('Cargo.toml')) continue
    const dir = dirname(p)
    if (basename(dir).replace(/-/g, '_') === want) return { root: dir, src: dir ? `${dir}/src` : 'src' }
  }
  return null
}

interface ModRef {
  crate: Crate
  mod: string[]
  file: string | null
}

async function resolveModulePath(host: Host, from: string, segs: string[]): Promise<{ mod: ModRef; rest: string[] } | null> {
  const here = moduleOf(host, from)
  let crate = here.crate
  let mod: string[]
  let i = 0
  let file: string | null
  const first = segs[0]
  if (first === 'crate') {
    mod = []
    i = 1
    file = moduleFile(host, crate, mod)
  } else if (first === 'self' || first === 'super') {
    mod = [...here.mod]
    file = from
    while (segs[i] === 'self' || segs[i] === 'super') {
      if (segs[i] === 'super') {
        mod.pop()
        file = moduleFile(host, crate, mod)
      }
      i++
    }
  } else {
    const child = childModuleFile(host, from, first)
    if (child) {
      mod = [...here.mod, first]
      file = child
      i = 1
    } else {
      const ws = workspaceCrate(host, first)
      if (ws) {
        crate = ws
        mod = []
        file = moduleFile(host, crate, mod)
        i = 1
      } else {
        const a = await host.analysis(from)
        const imp = a?.imports.find((x) => x.local === first && x.kind === 'named')
        if (imp && imp.source.split('::')[0] !== first) {
          const sub = await resolveModulePath(host, from, [...imp.source.split('::'), imp.imported, ...segs.slice(1)])
          return sub
        }
        mod = [...here.mod]
        file = from
      }
    }
  }
  while (i < segs.length && file) {
    const next = childModuleFile(host, file, segs[i])
    if (!next) break
    mod = [...mod, segs[i]]
    file = next
    i++
  }
  return { mod: { crate, mod, file }, rest: segs.slice(i) }
}

async function findItem(host: Host, file: string, rest: string[], depth = 0): Promise<Target[]> {
  if (!rest.length) return [fileTarget(file)]
  if (depth > 6) return []
  const a = await host.analysis(file)
  if (!a) return []
  const [head, ...tail] = rest
  const items = a.defs.filter((d) => d.n === head && !d.p)
  if (items.length) {
    if (!tail.length) return items.map((d) => defTarget(file, d))
    const members = await membersOf(host, file, head, tail[0])
    return members.length ? members : items.map((d) => defTarget(file, d))
  }
  const imp = a.imports.find((x) => x.local === head && x.kind === 'named')
  if (imp) {
    const r = await resolveModulePath(host, file, [...imp.source.split('::'), imp.imported])
    if (r?.mod.file) {
      const found = await findItem(host, r.mod.file, [...r.rest, ...tail], depth + 1)
      if (found.length) return found
    }
  }
  for (const g of a.imports) {
    if (g.kind !== 'glob') continue
    const r = await resolveModulePath(host, file, g.source.split('::'))
    if (!r?.mod.file || r.rest.length) continue
    const found = await findItem(host, r.mod.file, rest, depth + 1)
    if (found.length) return found
  }
  return []
}

async function membersOf(host: Host, near: string, typeName: string, member: string): Promise<Target[]> {
  const a = await host.analysis(near)
  const here = a?.defs.filter((d) => d.p === typeName && d.n === member) ?? []
  if (here.length) return here.map((d) => defTarget(near, d))
  const list = await host.lookup(member, near, (e) => e.def.p === typeName)
  return list.map((e) => defTarget(e.path, e.def))
}

function patternNames(node: Node | null, out: Node[]) {
  if (!node) return
  switch (node.type) {
    case 'identifier':
      if (/^[A-Z]/.test(node.text) && node.parent?.type !== 'let_declaration' && node.parent?.type !== 'parameter') return
      out.push(node)
      return
    case 'shorthand_field_identifier':
      out.push(node)
      return
    case 'field_pattern': {
      const p = field(node, 'pattern')
      if (p) patternNames(p, out)
      else for (const k of namedKids(node)) if (k.type === 'shorthand_field_identifier') out.push(k)
      return
    }
    case 'tuple_struct_pattern':
    case 'struct_pattern':
      for (const k of namedKids(node)) if (fieldOf(k) !== 'type') patternNames(k, out)
      return
    case 'scoped_identifier':
    case 'scoped_type_identifier':
      return
    default:
      if (node.type.endsWith('pattern') || node.type === 'parameter' || node.type === 'closure_parameters' || node.type === 'let_condition' || node.type === 'let_chain') {
        for (const k of namedKids(node)) {
          const f = fieldOf(k)
          if (f === 'type' || f === 'value') continue
          patternNames(k, out)
        }
      }
  }
}

function typeParamNames(node: Node, out: Node[]) {
  const tp = field(node, 'type_parameters')
  if (!tp) return
  for (const k of namedKids(tp)) {
    if (k.type === 'type_identifier') out.push(k)
    else {
      const n = field(k, 'name') ?? field(k, 'left')
      if (n && n.type === 'type_identifier') out.push(n)
    }
  }
}

interface Binding {
  node: Node
  kind: SymbolKind
}

function within(outer: Node | null, inner: Node): boolean {
  return !!outer && outer.startIndex <= inner.startIndex && inner.endIndex <= outer.endIndex
}

function itemKind(t: string): SymbolKind {
  switch (t) {
    case 'struct_item':
    case 'union_item':
      return 'struct'
    case 'enum_item':
      return 'enum'
    case 'type_item':
      return 'type'
    case 'trait_item':
      return 'trait'
    case 'mod_item':
      return 'module'
    case 'macro_definition':
      return 'macro'
    case 'const_item':
      return 'const'
    case 'static_item':
      return 'static'
  }
  return 'function'
}

function bindingsIn(scope: Node, ref: Node): Binding[] {
  const out: Binding[] = []
  const pats = (n: Node | null, kind: SymbolKind) => {
    const names: Node[] = []
    patternNames(n, names)
    for (const x of names) out.push({ node: x, kind })
  }
  switch (scope.type) {
    case 'block':
    case 'source_file':
    case 'declaration_list':
      for (const k of namedKids(scope)) {
        if (k.type === 'let_declaration' && (k.endIndex <= ref.startIndex || within(field(k, 'pattern'), ref))) pats(field(k, 'pattern'), 'variable')
        else if (ITEMS.has(k.type)) {
          const n = field(k, 'name')
          if (n) out.push({ node: n, kind: itemKind(k.type) })
        }
      }
      out.reverse()
      break
    case 'function_item':
    case 'function_signature_item': {
      for (const p of namedKids(field(scope, 'parameters') ?? scope)) {
        if (p.type === 'parameter') pats(field(p, 'pattern'), 'parameter')
        else if (p.type === 'self_parameter') {
          const s = namedKids(p).find((x) => x.type === 'self')
          if (s) out.push({ node: s, kind: 'parameter' })
        }
      }
      const tps: Node[] = []
      typeParamNames(scope, tps)
      for (const x of tps) out.push({ node: x, kind: 'type' })
      break
    }
    case 'impl_item':
    case 'trait_item':
    case 'struct_item':
    case 'enum_item':
    case 'type_item': {
      const tps: Node[] = []
      typeParamNames(scope, tps)
      for (const x of tps) out.push({ node: x, kind: 'type' })
      break
    }
    case 'closure_expression':
      pats(field(scope, 'parameters'), 'parameter')
      break
    case 'match_arm':
      pats(field(scope, 'pattern'), 'variable')
      break
    case 'if_expression':
    case 'while_expression':
      if (within(field(scope, 'consequence') ?? field(scope, 'body'), ref) || within(field(scope, 'condition'), ref)) pats(field(scope, 'condition'), 'variable')
      break
    case 'for_expression':
      if (within(field(scope, 'body'), ref) || within(field(scope, 'pattern'), ref)) pats(field(scope, 'pattern'), 'variable')
      break
  }
  return out
}

function findLocal(node: Node, name: string): Binding | null {
  for (const scope of ancestors(node)) {
    const hit = bindingsIn(scope, node).find((b) => b.node.text === name)
    if (hit) return hit
  }
  return null
}

function enclosingImplType(node: Node): string | undefined {
  for (const a of ancestors(node)) {
    if (a.type === 'impl_item') return typeName(field(a, 'type'))
    if (a.type === 'trait_item') return field(a, 'name')?.text
  }
  return undefined
}

async function resolvePath(ctx: Ctx, segs: string[]): Promise<LangResult> {
  const { host, path } = ctx
  if (!segs.length) return EMPTY
  if (segs.length >= 2 && /^[A-Z]/.test(segs[segs.length - 2])) {
    const typeName = segs[segs.length - 2] === 'Self' ? enclosingImplType(ctx.node) : segs[segs.length - 2]
    if (typeName) {
      const members = await membersOf(host, path, typeName, segs[segs.length - 1])
      if (members.length) return result('member', members)
    }
  }
  let full = segs
  const first = segs[0]
  if (first !== 'crate' && first !== 'self' && first !== 'super') {
    const imp = ctx.analysis.imports.find((i) => i.local === first && i.kind === 'named')
    if (imp) full = [...imp.source.split('::').filter(Boolean), imp.imported, ...segs.slice(1)]
    else if (segs.length === 1 || !childModuleFile(host, path, first)) {
      const local = ctx.analysis.defs.find((d) => d.n === first && !d.p)
      if (local && segs.length === 1) return result('file', [defTarget(path, local)])
    }
  }
  const r = await resolveModulePath(host, path, full)
  if (r?.mod.file) {
    const found = await findItem(host, r.mod.file, r.rest)
    if (found.length) return result(found.length === 1 && found[0].kind === 'file' ? 'path' : 'import', found)
  }
  return EMPTY
}

function pathUpTo(node: Node): string[] | null {
  let cur = node
  while (cur.parent && (cur.parent.type === 'scoped_identifier' || cur.parent.type === 'scoped_type_identifier') && fieldOf(cur) === 'name') cur = cur.parent
  const own = segments(cur)
  if (!own) return null
  const prefix: string[] = []
  for (const a of ancestors(cur)) {
    if (a.type === 'use_declaration') break
    if (a.type === 'scoped_use_list' && within(field(a, 'list'), cur)) {
      const pre = segments(field(a, 'path'))
      if (pre) prefix.unshift(...pre)
    }
  }
  return [...prefix, ...own]
}

function bindingType(ident: Node): string | undefined {
  const b = findLocal(ident, ident.text)
  if (!b) return undefined
  if (b.node.type === 'self') return enclosingImplType(ident)
  for (let n = b.node.parent; n; n = n.parent) {
    if (n.type === 'parameter' || n.type === 'let_declaration') {
      const ty = typeName(field(n, 'type'))
      if (ty) return ty
      let v = field(n, 'value')
      while (v && (v.type === 'reference_expression' || v.type === 'try_expression' || v.type === 'parenthesized_expression')) v = field(v, 'value') ?? namedKids(v)[0] ?? null
      if (v?.type === 'struct_expression') return segments(field(v, 'name'))?.pop()
      if (v?.type === 'call_expression') {
        const segs = segments(field(v, 'function'))
        if (segs && segs.length >= 2 && /^[A-Z]/.test(segs[segs.length - 2])) return segs[segs.length - 2]
      }
      return undefined
    }
    if (n.type === 'block' || n.type === 'function_item') return undefined
  }
  return undefined
}

const PRIMS = new Set(['self', 'Self', 'crate', 'super'])

async function resolve(ctx: Ctx): Promise<LangResult> {
  const { node, name, host, path, analysis } = ctx
  const parent = node.parent
  const f = fieldOf(node)

  if (parent?.type === 'mod_item' && f === 'name' && !field(parent, 'body')) {
    const file = childModuleFile(host, path, name)
    return file ? result('path', [fileTarget(file)]) : EMPTY
  }

  const own = analysis.defs.find((d) => d.l === node.startPosition.row && d.c === node.startPosition.column && d.n === name)
  if (own) return result('file', [defTarget(path, own)], own.k)

  if (ancestors(node).some((a) => a.type === 'use_declaration')) {
    const segs = pathUpTo(node)
    if (segs) {
      const r = await resolvePath(ctx, segs)
      if (r.defs.length) return r
    }
  }

  if (parent?.type === 'macro_invocation' && f === 'macro') {
    const here = analysis.defs.filter((d) => d.n === name && d.k === 'macro')
    if (here.length) return result('file', here.map((d) => defTarget(path, d)))
    const list = await host.lookup(name, path, (e) => e.def.k === 'macro')
    return { defs: [], candidates: candidates(list), via: list.length ? 'index' : null, kind: 'macro' }
  }

  if (node.type === 'field_identifier' && parent?.type === 'field_expression') {
    const value = field(parent, 'value')
    const t = value?.type === 'self' ? enclosingImplType(node) : value?.type === 'identifier' ? bindingType(value) : undefined
    if (t) {
      const members = await membersOf(host, path, t, name)
      if (members.length) return result('member', members)
    }
    const list = await host.lookup(name, path, (e) => e.def.k === 'method' || e.def.k === 'field')
    return { defs: [], candidates: candidates(list), via: list.length ? 'index' : null, kind: list[0]?.def.k ?? 'method' }
  }
  if (node.type === 'field_identifier' || node.type === 'shorthand_field_identifier') {
    if (node.type === 'shorthand_field_identifier') {
      const b = findLocal(node, name)
      if (b) return result('local', [nodeTarget(path, b.node, b.kind)], b.kind, nodeTarget(path, b.node, b.kind))
    }
    let structName: string | undefined
    for (const a of ancestors(node)) {
      if (a.type === 'struct_expression' || a.type === 'struct_pattern') {
        const n = field(a, 'name') ?? field(a, 'type')
        structName = n ? (segments(n)?.pop() ?? undefined) : undefined
        break
      }
    }
    if (structName) {
      const members = await membersOf(host, path, structName, name)
      if (members.length) return result('member', members)
    }
    const list = await host.lookup(name, path, (e) => e.def.k === 'field')
    return { defs: [], candidates: candidates(list), via: list.length ? 'index' : null, kind: 'field' }
  }

  if (parent && (parent.type === 'scoped_identifier' || parent.type === 'scoped_type_identifier' || parent.type === 'scoped_use_list')) {
    const segs = pathUpTo(node)
    if (segs && segs.length > 1) {
      const r = await resolvePath(ctx, segs)
      if (r.defs.length) return r
      const last = segs[segs.length - 1]
      const owner = segs[segs.length - 2]
      const list = await host.lookup(last, path, (e) => !owner || e.def.p === owner || !e.def.p)
      return { defs: [], candidates: candidates(list), via: list.length ? 'index' : null, kind: list[0]?.def.k }
    }
  }

  if (name === 'Self') {
    const t = enclosingImplType(node)
    if (t) {
      const here = analysis.defs.filter((d) => d.n === t && !d.p && d.k !== 'method')
      if (here.length) return result('file', here.map((d) => defTarget(path, d)))
      const list = await host.lookup(t, path, (e) => !e.def.p)
      return { defs: [], candidates: candidates(list), via: list.length ? 'index' : null, kind: 'struct', name: t }
    }
  }

  const b = PRIMS.has(name) ? null : findLocal(node, name)
  if (b) {
    const target = nodeTarget(path, b.node, b.kind)
    const top = analysis.defs.find((d) => d.l === target.line && d.c === target.col && d.n === name)
    if (top) return result('file', [defTarget(path, top)], top.k)
    return result('local', [target], b.kind, target)
  }

  const imp = analysis.imports.find((i) => i.local === name && i.kind === 'named')
  if (imp) {
    const r = await resolvePath(ctx, [...imp.source.split('::').filter(Boolean), imp.imported])
    if (r.defs.length) return { ...r, via: 'import' }
  }
  for (const g of analysis.imports) {
    if (g.kind !== 'glob') continue
    const r = await resolveModulePath(host, path, g.source.split('::'))
    if (!r?.mod.file || r.rest.length) continue
    const found = await findItem(host, r.mod.file, [name])
    if (found.length) return result('import', found)
  }

  const crate = crateOf(host, path).root
  const list = await host.lookup(name, path, (e) => !e.def.p || e.def.k === 'variant')
  list.sort((a, b) => Number(b.path.startsWith(crate)) - Number(a.path.startsWith(crate)))
  return { defs: [], candidates: candidates(list), via: list.length ? 'index' : null, kind: list[0]?.def.k }
}

function localBinding(node: Node): Node | null {
  if (node.type !== 'identifier' && node.type !== 'shorthand_field_identifier') return null
  const p = node.parent
  if (p && (p.type === 'scoped_identifier' || p.type === 'field_expression')) return null
  return findLocal(node, node.text)?.node ?? null
}

function importedFiles(path: string, analysis: Analysis, host: Host): string[] {
  const out = new Set<string>()
  for (const name of analysis.files ?? []) {
    const f = childModuleFile(host, path, name)
    if (f) out.add(f)
  }
  const crate = crateOf(host, path)
  for (const i of analysis.imports) {
    const segs = i.source.split('::').filter(Boolean)
    if (segs[0] !== 'crate') continue
    for (let n = segs.length; n >= 1; n--) {
      const f = moduleFile(host, crate, segs.slice(1, n))
      if (f) {
        out.add(f)
        break
      }
    }
  }
  out.delete(path)
  return [...out]
}

export const rust: LangModule = {
  family: 'rust',
  langs: ['rust'],
  identTypes: IDENTS,
  analyze,
  resolve,
  importedFiles,
  localBinding,
}
