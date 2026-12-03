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
  kids,
  namedKids,
  nodeTarget,
  result,
  type Analysis,
  type Ctx,
  type DefEntry,
  type Host,
  type ImportEntry,
  type LangModule,
  type LangResult,
  type Target,
} from '../core.ts'
import { dirname, joinPath, stem } from '../paths.ts'

const IDENTS = new Set(['identifier', 'cmd_identifier'])

const DECL_KIND: Record<string, SymbolKind> = {
  decl_def: 'command',
  decl_extern: 'command',
  decl_alias: 'alias',
  decl_module: 'module',
}

function declName(decl: Node): Node | null {
  const q = field(decl, 'quoted_name')
  if (q) return namedKids(q).find((k) => k.type === 'string_content') ?? q
  return field(decl, 'unquoted_name')
}

function nameText(n: Node): string {
  return n.type === 'val_string' ? n.text.replace(/^["'`]|["'`]$/g, '') : n.text
}

function isExported(decl: Node): boolean {
  return kids(decl).some((k) => k.type === 'export' || k.text === 'export')
}

function stringArg(n: Node | null): string | null {
  if (!n) return null
  return n.text.replace(/^["'`]|["'`]$/g, '')
}

function collectUseImports(decl: Node, out: ImportEntry[]) {
  const mod = stringArg(field(decl, 'module'))
  if (!mod) return
  const at = decl.startPosition
  const pattern = field(decl, 'import_pattern')
  const push = (local: string, kind: ImportEntry['kind'], n: Node) =>
    out.push({ local, imported: local, source: mod, kind, l: n.startPosition.row, c: n.startPosition.column })
  if (!pattern) {
    out.push({ local: stem(mod), imported: '*', source: mod, kind: 'module', l: at.row, c: at.column })
    return
  }
  if (namedKids(pattern).some((k) => k.type === 'wild_card') || pattern.text.trim() === '*') {
    out.push({ local: '*', imported: '*', source: mod, kind: 'glob', l: at.row, c: at.column })
    return
  }
  const list = field(pattern, 'command_list') ?? pattern
  for (const k of namedKids(list)) {
    if (k.type === 'cmd_identifier') push(k.text, 'named', k)
    else if (k.type === 'val_string') push(nameText(k), 'named', k)
  }
  if (!namedKids(list).length) push(pattern.text.replace(/^["']|["']$/g, ''), 'named', pattern)
}

function commandHead(cmd: Node): Node | null {
  return field(cmd, 'head')
}

function sourceCall(cmd: Node): string | null {
  const head = commandHead(cmd)
  if (!head) return null
  if (head.text === 'source' || head.text === 'source-env') {
    const arg = namedKids(cmd).find((k) => k !== head && (fieldOf(k) === 'arg_str' || fieldOf(k) === 'arg'))
    return stringArg(arg ?? null)
  }
  if (head.text === 'overlay') {
    const args = namedKids(cmd).filter((k) => fieldOf(k) === 'arg_str' || fieldOf(k) === 'arg')
    if (args[0]?.text === 'use' && args[1]) return stringArg(args[1])
  }
  return null
}

function analyze(root: Node) {
  const defs: DefEntry[] = []
  const imports: ImportEntry[] = []
  const walk = (n: Node, container: string[]) => {
    for (const k of namedKids(n)) {
      const kind = DECL_KIND[k.type]
      if (kind) {
        const name = declName(k)
        if (name) {
          const p = name.startPosition
          const text = nameText(name)
          const d: DefEntry = { n: text, k: kind, l: p.row, c: p.column, e: p.column + text.length }
          if (container.length) d.p = container.join(' ')
          if (isExported(k)) d.x = 1
          defs.push(d)
          if (k.type === 'decl_module') {
            const body = field(k, 'body')
            if (body) walk(body, [...container, text])
          }
        }
        continue
      }
      if ((k.type === 'stmt_const' || k.type === 'stmt_let' || k.type === 'stmt_mut') && (n.type === 'nu_script' || container.length)) {
        const v = field(k, 'var_name')
        if (v) {
          const p = v.startPosition
          const d: DefEntry = { n: v.text, k: k.type === 'stmt_const' ? 'const' : 'variable', l: p.row, c: p.column, e: p.column + v.text.length }
          if (container.length) d.p = container.join(' ')
          if (isExported(k)) d.x = 1
          defs.push(d)
        }
        continue
      }
      if (k.type === 'decl_use') {
        collectUseImports(k, imports)
        continue
      }
      if (k.type === 'command') {
        const src = sourceCall(k)
        if (src) imports.push({ local: '*', imported: '*', source: src, kind: 'source', l: k.startPosition.row, c: k.startPosition.column })
      }
      if (k.type === 'decl_export' || k.type === 'pipeline' || k.type === 'pipe_element') walk(k, container)
    }
  }
  walk(root, [])
  return { defs, imports, files: imports.map((i) => i.source) }
}

function resolveModule(host: Host, from: string, spec: string): string | null {
  if (/^(std|nu-)/.test(spec) && !spec.startsWith('.')) return null
  const p = spec.startsWith('/') || spec.startsWith('~') || spec.startsWith('$') ? null : joinPath(dirname(from), spec)
  if (p === null) return null
  for (const t of [p, `${p}.nu`, `${p}/mod.nu`]) if (t.endsWith('.nu') && host.exists(t)) return t
  return null
}

interface VarBinding {
  node: Node
  kind: SymbolKind
}

function flagVar(n: Node): string {
  return n.text.replace(/-/g, '_')
}

function varBindings(scope: Node, ref: Node): VarBinding[] {
  const out: VarBinding[] = []
  const params = (p: Node | null) => {
    for (const prm of p ? namedKids(p) : []) {
      const n = field(prm, 'param_name')
      if (n) out.push({ node: n, kind: 'parameter' })
      const flag = field(prm, 'param_long_flag')
      const id = flag ? namedKids(flag).find((k) => k.type === 'long_flag_identifier') : null
      if (id) out.push({ node: id, kind: 'parameter' })
      const rest = namedKids(prm).find((k) => k.type === 'param_rest')
      const rn = rest ? (field(rest, 'name') ?? namedKids(rest).find((k) => k.type === 'identifier')) : null
      if (rn) out.push({ node: rn, kind: 'parameter' })
    }
  }
  switch (scope.type) {
    case 'nu_script':
    case 'block':
    case 'val_closure': {
      if (scope.type === 'val_closure') params(field(scope, 'parameters'))
      const stmts: Node[] = []
      const collect = (n: Node) => {
        for (const k of namedKids(n)) {
          if (k.type === 'stmt_let' || k.type === 'stmt_mut' || k.type === 'stmt_const') stmts.push(k)
          else if (k.type === 'pipeline' || k.type === 'pipe_element' || k.type === 'decl_export') collect(k)
        }
      }
      collect(scope)
      for (const s of stmts.reverse()) {
        if (s.endIndex > ref.startIndex && s.type !== 'stmt_const') continue
        const v = field(s, 'var_name')
        if (v) out.push({ node: v, kind: s.type === 'stmt_const' ? 'const' : 'variable' })
      }
      break
    }
    case 'decl_def':
      params(field(scope, 'parameters'))
      break
    case 'ctrl_for': {
      const v = field(scope, 'var_name')
      const body = field(scope, 'body')
      if (v && body && body.startIndex <= ref.startIndex) out.push({ node: v, kind: 'variable' })
      break
    }
  }
  return out
}

function findVar(node: Node, name: string): VarBinding | null {
  for (const scope of ancestors(node)) {
    const hit = varBindings(scope, node).find((b) => (b.node.type === 'long_flag_identifier' ? flagVar(b.node) : b.node.text) === name)
    if (hit) return hit
  }
  return null
}

function commandWords(node: Node): { names: string[]; head: Node } | null {
  let cmd: Node | null = null
  if (node.type === 'cmd_identifier' && node.parent?.type === 'command' && fieldOf(node) === 'head') cmd = node.parent
  else if (node.type === 'val_string' && node.parent?.type === 'command' && fieldOf(node) === 'arg_str') cmd = node.parent
  if (!cmd) return null
  const head = commandHead(cmd)
  if (!head) return null
  const words = [head.text]
  for (const k of namedKids(cmd)) {
    if (k === head || k.startIndex <= head.startIndex) continue
    if (fieldOf(k) !== 'arg_str' || !/^[\w-]+$/.test(k.text)) break
    words.push(k.text)
    if (words.length >= 4) break
  }
  const tapped = node.type === 'val_string' ? words.indexOf(node.text) : 0
  const names: string[] = []
  for (let n = words.length; n >= Math.max(1, tapped + 1); n--) names.push(words.slice(0, n).join(' '))
  return { names, head }
}

async function commandIn(host: Host, file: string, names: string[], exportedOnly: boolean): Promise<Target[]> {
  const a = await host.analysis(file)
  if (!a) return []
  for (const n of names) {
    const hits = a.defs.filter((d) => (d.k === 'command' || d.k === 'alias') && (d.p ? `${d.p} ${d.n}` : d.n) === n && (!exportedOnly || d.x))
    if (hits.length) return hits.map((d) => defTarget(file, d))
    const plain = a.defs.filter((d) => (d.k === 'command' || d.k === 'alias') && !d.p && d.n === n && (!exportedOnly || d.x))
    if (plain.length) return plain.map((d) => defTarget(file, d))
  }
  return []
}

async function resolveCommand(ctx: Ctx, names: string[]): Promise<LangResult> {
  const { host, path, analysis } = ctx
  const here = await commandIn(host, path, names, false)
  if (here.length) return result('file', here)
  for (const imp of analysis.imports) {
    const file = resolveModule(host, path, imp.source)
    if (!file) continue
    if (imp.kind === 'glob' || imp.kind === 'source') {
      const r = await commandIn(host, file, names, imp.kind === 'glob')
      if (r.length) return result('import', r)
    } else if (imp.kind === 'named') {
      const wanted = names.filter((n) => n === imp.local || n.startsWith(`${imp.local} `))
      const r = await commandIn(host, file, wanted, false)
      if (r.length) return result('import', r)
    } else if (imp.kind === 'module') {
      const prefix = `${imp.local} `
      const wanted = names.filter((n) => n.startsWith(prefix)).map((n) => n.slice(prefix.length))
      if (!wanted.length && names.includes(imp.local)) return result('import', [fileTarget(file)])
      const r = await commandIn(host, file, [...wanted, ...wanted.map((w) => `main ${w}`)], false)
      if (r.length) return result('import', r)
    }
  }
  for (const n of names) {
    const list = await host.lookup(n.split(' ').pop()!, path, (e) => (e.def.k === 'command' || e.def.k === 'alias') && n.endsWith(e.def.n))
    if (list.length) return { defs: [], candidates: candidates(list), via: 'index', kind: 'command', name: n }
  }
  return EMPTY
}

async function resolve(ctx: Ctx): Promise<LangResult> {
  const { node, name, host, path, analysis } = ctx
  const parent = node.parent
  const decl = parent && DECL_KIND[parent.type] ? parent : parent?.parent && DECL_KIND[parent.parent.type] ? parent.parent : null
  if (decl) {
    const dn = declName(decl)
    if (dn && dn.startIndex <= node.startIndex && node.endIndex <= dn.endIndex + 1) {
      const own = analysis.defs.find((d) => d.l === dn.startPosition.row && d.c === dn.startPosition.column)
      if (own) return result('file', [defTarget(path, own)], own.k)
    }
  }

  const use = [node, ...ancestors(node)].find((a) => a.type === 'decl_use')
  if (use) {
    const mod = field(use, 'module')
    const file = mod ? resolveModule(host, path, stringArg(mod) ?? '') : null
    if (mod && mod.startIndex <= node.startIndex && node.endIndex <= mod.endIndex) return file ? result('path', [fileTarget(file)]) : EMPTY
    if (file) {
      const r = await commandIn(host, file, [nameText(node)], false)
      if (r.length) return result('import', r)
    }
  }

  const cmdNode = [node, ...ancestors(node)].find((a) => a.type === 'command')
  if (cmdNode && (node.type === 'val_string' || node.parent?.type === 'val_string' || node.type === 'string_content')) {
    const src = sourceCall(cmdNode)
    if (src) {
      const file = resolveModule(host, path, src)
      if (file) return result('path', [fileTarget(file)])
    }
  }

  const words = commandWords(node.type === 'string_content' && node.parent ? node.parent : node)
  if (words) return resolveCommand(ctx, words.names)

  if (node.type === 'identifier' && parent?.type === 'val_variable') {
    const b = findVar(node, name)
    if (b) {
      const t = nodeTarget(path, b.node, b.kind)
      const top = analysis.defs.find((d) => d.l === t.line && d.c === t.col)
      return result(top ? 'file' : 'local', [t], b.kind, top ? undefined : t)
    }
    for (const imp of analysis.imports) {
      const file = resolveModule(host, path, imp.source)
      const a = file ? await host.analysis(file) : null
      const hit = a?.defs.find((d) => d.n === name && (d.k === 'const' || d.k === 'variable'))
      if (file && hit) return result('import', [defTarget(file, hit)])
    }
    const list = await host.lookup(name, path, (e) => e.def.k === 'const' || e.def.k === 'variable')
    return { defs: [], candidates: candidates(list), via: list.length ? 'index' : null, kind: 'variable' }
  }

  if (node.type === 'identifier' && (fieldOf(node) === 'var_name' || fieldOf(node) === 'param_name')) {
    const t = nodeTarget(path, node, fieldOf(node) === 'param_name' ? 'parameter' : 'variable')
    const top = analysis.defs.find((d) => d.l === t.line && d.c === t.col)
    return result(top ? 'file' : 'local', [t], t.kind, top ? undefined : t)
  }

  if (node.type === 'cmd_identifier') return resolveCommand(ctx, [name])
  return EMPTY
}

function localBinding(node: Node): Node | null {
  if (node.type !== 'identifier' || node.parent?.type !== 'val_variable') return null
  return findVar(node, node.text)?.node ?? null
}

function importedFiles(path: string, analysis: Analysis, host: Host): string[] {
  const out = new Set<string>()
  for (const i of analysis.imports) {
    const f = resolveModule(host, path, i.source)
    if (f) out.add(f)
  }
  out.delete(path)
  return [...out]
}

export const nu: LangModule = {
  family: 'nu',
  langs: ['nu'],
  identTypes: IDENTS,
  analyze,
  resolve,
  importedFiles,
  localBinding,
}
