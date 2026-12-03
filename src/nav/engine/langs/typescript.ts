import type { Node } from 'web-tree-sitter'
import type { LangId, SymbolKind } from '../../protocol.ts'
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
import { dirname, joinPath } from '../paths.ts'

const JS_TAGS = `
(function_declaration name: (identifier) @name) @definition.function
(generator_function_declaration name: (identifier) @name) @definition.function
(method_definition name: (_) @name) @definition.method
(variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression) (generator_function)]) @definition.function
(variable_declarator name: (identifier) @name) @definition.variable
(assignment_expression left: (member_expression property: (property_identifier) @name) right: [(arrow_function) (function_expression)]) @definition.function
(pair key: (property_identifier) @name value: [(arrow_function) (function_expression)]) @definition.method
`

const JS_ONLY_TAGS = `
(class_declaration name: (identifier) @name) @definition.class
(field_definition property: (property_identifier) @name) @definition.property
`

const TS_ONLY_TAGS = `
(class_declaration name: (type_identifier) @name) @definition.class
(abstract_class_declaration name: (type_identifier) @name) @definition.class
(interface_declaration name: (type_identifier) @name) @definition.interface
(type_alias_declaration name: (type_identifier) @name) @definition.type
(enum_declaration name: (identifier) @name) @definition.enum
(enum_body name: (property_identifier) @name) @definition.variant
(enum_assignment name: (property_identifier) @name) @definition.variant
(public_field_definition name: (property_identifier) @name) @definition.property
(method_signature name: (property_identifier) @name) @definition.method
(abstract_method_signature name: (property_identifier) @name) @definition.method
(property_signature name: (property_identifier) @name) @definition.property
(function_signature name: (identifier) @name) @definition.function
(internal_module name: (identifier) @name) @definition.namespace
(module name: (identifier) @name) @definition.namespace
`

const tagsFor = (lang: LangId) => (lang === 'javascript' ? JS_TAGS + JS_ONLY_TAGS : JS_TAGS + TS_ONLY_TAGS)

const FUNCTIONS = new Set([
  'function_declaration',
  'generator_function_declaration',
  'function_expression',
  'function',
  'generator_function',
  'arrow_function',
  'method_definition',
])

const CONTAINERS = new Set([
  'class_declaration',
  'abstract_class_declaration',
  'class',
  'interface_declaration',
  'enum_declaration',
  'internal_module',
  'module',
])

const DECLS = new Set([
  'function_declaration',
  'generator_function_declaration',
  'class_declaration',
  'abstract_class_declaration',
  'interface_declaration',
  'type_alias_declaration',
  'enum_declaration',
  'internal_module',
  'function_signature',
])

const IDENTS = new Set([
  'identifier',
  'type_identifier',
  'property_identifier',
  'shorthand_property_identifier',
  'shorthand_property_identifier_pattern',
  'private_property_identifier',
])

const EXTS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs']

function isLocal(node: Node): boolean {
  for (let n = node.parent; n; n = n.parent) if (FUNCTIONS.has(n.type)) return true
  return false
}

function containerName(def: Node): string | undefined {
  for (let n = def.parent; n; n = n.parent) {
    if (CONTAINERS.has(n.type)) return field(n, 'name')?.text
    if (n.type === 'object' && n.parent?.type === 'variable_declarator') return field(n.parent, 'name')?.text
    if (FUNCTIONS.has(n.type)) return undefined
  }
  return undefined
}

function isExported(def: Node): boolean {
  for (let n: Node | null = def; n; n = n.parent) {
    if (n.type === 'export_statement') return true
    if (n.type === 'program' || n.type === 'statement_block' || n.type === 'class_body') return false
  }
  return false
}

function unquote(s: string): string {
  return s.replace(/^['"`]|['"`]$/g, '')
}

function stringValue(node: Node | null): string | null {
  if (!node || node.type !== 'string') return null
  return unquote(node.text)
}

function importsOf(stmt: Node, out: ImportEntry[]) {
  const source = stringValue(field(stmt, 'source'))
  if (source === null) return
  const at = stmt.startPosition
  const push = (local: string, imported: string, kind: ImportEntry['kind'], node: Node) =>
    out.push({ local, imported, source, kind, l: node.startPosition.row, c: node.startPosition.column })
  if (stmt.type === 'import_statement') {
    const clause = namedKids(stmt).find((k) => k.type === 'import_clause')
    if (!clause) return
    for (const k of namedKids(clause)) {
      if (k.type === 'identifier') push(k.text, 'default', 'default', k)
      else if (k.type === 'namespace_import') {
        const id = namedKids(k).find((c) => c.type === 'identifier')
        if (id) push(id.text, '*', 'namespace', id)
      } else if (k.type === 'named_imports') {
        for (const spec of namedKids(k)) {
          if (spec.type !== 'import_specifier') continue
          const name = field(spec, 'name')
          const alias = field(spec, 'alias')
          if (name) push((alias ?? name).text, name.text, 'named', alias ?? name)
        }
      }
    }
    return
  }
  const clause = namedKids(stmt).find((k) => k.type === 'export_clause')
  const ns = namedKids(stmt).find((k) => k.type === 'namespace_export')
  if (clause) {
    for (const spec of namedKids(clause)) {
      if (spec.type !== 'export_specifier') continue
      const name = field(spec, 'name')
      const alias = field(spec, 'alias')
      if (name) push(unquote((alias ?? name).text), unquote(name.text), 'reexport', alias ?? name)
    }
  } else if (ns) {
    const id = namedKids(ns).find((c) => c.type === 'identifier' || c.type === 'string')
    if (id) push(unquote(id.text), '*', 'reexport-ns', id)
  } else {
    out.push({ local: '*', imported: '*', source, kind: 'reexport-all', l: at.row, c: at.column })
  }
}

function requireOf(decl: Node, out: ImportEntry[]) {
  const value = field(decl, 'value')
  if (value?.type !== 'call_expression' || field(value, 'function')?.text !== 'require') return
  const arg = namedKids(field(value, 'arguments') ?? value).find((k) => k.type === 'string')
  const source = stringValue(arg ?? null)
  const name = field(decl, 'name')
  if (source === null || !name) return
  if (name.type === 'identifier') {
    out.push({ local: name.text, imported: '*', source, kind: 'namespace', l: name.startPosition.row, c: name.startPosition.column })
  } else if (name.type === 'object_pattern') {
    for (const p of namedKids(name)) {
      if (p.type === 'shorthand_property_identifier_pattern') {
        out.push({ local: p.text, imported: p.text, source, kind: 'named', l: p.startPosition.row, c: p.startPosition.column })
      } else if (p.type === 'pair_pattern') {
        const key = field(p, 'key')
        const val = field(p, 'value')
        if (key && val?.type === 'identifier') {
          out.push({ local: val.text, imported: key.text, source, kind: 'named', l: val.startPosition.row, c: val.startPosition.column })
        }
      }
    }
  }
}

function analyze(root: Node, _path: string, lang: LangId) {
  const defs: DefEntry[] = []
  for (const t of runTags(root, tagsFor(lang))) {
    if (isLocal(t.def)) continue
    const container = containerName(t.def)
    const kind: SymbolKind = t.kind === 'function' && container && t.def.type !== 'function_declaration' ? 'method' : t.kind
    defs.push(tagDef(t, container, !container && isExported(t.def), kind))
  }
  const imports: ImportEntry[] = []
  const aliases: [string, string][] = []
  for (const stmt of namedKids(root)) {
    if (stmt.type === 'import_statement') importsOf(stmt, imports)
    else if (stmt.type === 'export_statement') {
      if (field(stmt, 'source')) importsOf(stmt, imports)
      else {
        const clause = namedKids(stmt).find((k) => k.type === 'export_clause')
        if (clause) {
          for (const spec of namedKids(clause)) {
            const name = field(spec, 'name')
            if (name) aliases.push([unquote((field(spec, 'alias') ?? name).text), name.text])
          }
        }
        const isDefault = kids(stmt).some((k) => k.type === 'default')
        if (isDefault) {
          const decl = field(stmt, 'declaration')
          const value = field(stmt, 'value')
          const named = decl ? field(decl, 'name') : null
          if (named) aliases.push(['default', named.text])
          else if (value?.type === 'identifier') aliases.push(['default', value.text])
          else {
            const at = (value ?? decl ?? stmt).startPosition
            defs.push({ n: 'default', k: 'variable', l: at.row, c: at.column, e: at.column + 7, x: 1 })
          }
        }
      }
    } else if (stmt.type === 'lexical_declaration' || stmt.type === 'variable_declaration') {
      for (const d of namedKids(stmt)) if (d.type === 'variable_declarator') requireOf(d, imports)
    }
  }
  return { defs, imports, aliases }
}

function patternNames(node: Node | null, out: Node[]) {
  if (!node) return
  switch (node.type) {
    case 'identifier':
    case 'shorthand_property_identifier_pattern':
      out.push(node)
      return
    case 'pair_pattern':
      patternNames(field(node, 'value'), out)
      return
    case 'assignment_pattern':
    case 'object_assignment_pattern':
      patternNames(field(node, 'left'), out)
      return
    case 'required_parameter':
    case 'optional_parameter':
      patternNames(field(node, 'pattern'), out)
      return
    case 'object_pattern':
    case 'array_pattern':
    case 'rest_pattern':
    case 'formal_parameters':
      for (const k of namedKids(node)) patternNames(k, out)
      return
  }
}

function typeParams(node: Node, out: Node[]) {
  const tp = field(node, 'type_parameters')
  if (!tp) return
  for (const p of namedKids(tp)) {
    const n = field(p, 'name')
    if (n) out.push(n)
  }
}

interface Binding {
  node: Node
  kind: SymbolKind
  imp?: ImportEntry
}

function declBindings(stmt: Node, out: Binding[], imports: ImportEntry[]) {
  if (stmt.type === 'export_statement') {
    const d = field(stmt, 'declaration')
    if (d) declBindings(d, out, imports)
    return
  }
  if (stmt.type === 'lexical_declaration' || stmt.type === 'variable_declaration') {
    for (const d of namedKids(stmt)) {
      if (d.type !== 'variable_declarator') continue
      const names: Node[] = []
      patternNames(field(d, 'name'), names)
      const v = field(d, 'value')
      const kind: SymbolKind = v && (v.type === 'arrow_function' || v.type === 'function_expression') ? 'function' : stmt.text.startsWith('const') ? 'const' : 'variable'
      for (const n of names) out.push({ node: n, kind, imp: imports.find((i) => i.l === n.startPosition.row && i.c === n.startPosition.column) })
    }
    return
  }
  if (stmt.type === 'expression_statement') {
    const inner = namedKids(stmt)[0]
    if (inner?.type === 'internal_module') declBindings(inner, out, imports)
    return
  }
  if (DECLS.has(stmt.type)) {
    const n = field(stmt, 'name')
    if (!n) return
    const kind: SymbolKind =
      stmt.type === 'interface_declaration'
        ? 'interface'
        : stmt.type === 'type_alias_declaration'
          ? 'type'
          : stmt.type === 'enum_declaration'
            ? 'enum'
            : stmt.type === 'internal_module'
              ? 'namespace'
              : stmt.type.includes('class')
                ? 'class'
                : 'function'
    out.push({ node: n, kind })
    return
  }
  if (stmt.type === 'import_statement') {
    const ids: Node[] = []
    const clause = namedKids(stmt).find((k) => k.type === 'import_clause')
    if (!clause) return
    for (const k of namedKids(clause)) {
      if (k.type === 'identifier') ids.push(k)
      else if (k.type === 'namespace_import') ids.push(...namedKids(k).filter((c) => c.type === 'identifier'))
      else if (k.type === 'named_imports') {
        for (const s of namedKids(k)) {
          const n = field(s, 'alias') ?? field(s, 'name')
          if (n) ids.push(n)
        }
      }
    }
    for (const n of ids) out.push({ node: n, kind: 'import', imp: imports.find((i) => i.l === n.startPosition.row && i.c === n.startPosition.column) })
  }
}

function bindingsIn(scope: Node, ref: Node, imports: ImportEntry[]): Binding[] {
  const out: Binding[] = []
  const params = (n: Node) => {
    const names: Node[] = []
    patternNames(field(n, 'parameters'), names)
    const single = field(n, 'parameter')
    if (single) patternNames(single, names)
    typeParams(n, names)
    for (const x of names) out.push({ node: x, kind: 'parameter' })
  }
  switch (scope.type) {
    case 'program':
    case 'statement_block':
    case 'switch_case':
    case 'switch_default':
      for (const s of namedKids(scope)) declBindings(s, out, imports)
      break
    case 'function_declaration':
    case 'generator_function_declaration':
    case 'method_definition':
    case 'arrow_function':
      params(scope)
      break
    case 'function_expression':
    case 'function':
    case 'generator_function': {
      params(scope)
      const n = field(scope, 'name')
      if (n) out.push({ node: n, kind: 'function' })
      break
    }
    case 'class':
    case 'class_declaration':
    case 'abstract_class_declaration': {
      const names: Node[] = []
      typeParams(scope, names)
      if (scope.type === 'class') {
        const n = field(scope, 'name')
        if (n) names.push(n)
      }
      for (const x of names) out.push({ node: x, kind: 'type' })
      break
    }
    case 'interface_declaration':
    case 'type_alias_declaration':
    case 'function_signature':
    case 'method_signature': {
      const names: Node[] = []
      typeParams(scope, names)
      for (const x of names) out.push({ node: x, kind: 'type' })
      break
    }
    case 'for_in_statement': {
      const names: Node[] = []
      patternNames(field(scope, 'left'), names)
      for (const x of names) out.push({ node: x, kind: 'variable' })
      break
    }
    case 'for_statement': {
      const init = field(scope, 'initializer')
      if (init) declBindings(init, out, imports)
      break
    }
    case 'catch_clause': {
      const names: Node[] = []
      patternNames(field(scope, 'parameter'), names)
      for (const x of names) out.push({ node: x, kind: 'variable' })
      break
    }
  }
  void ref
  return out
}

function findLocal(node: Node, name: string, imports: ImportEntry[]): Binding | null {
  for (const scope of ancestors(node)) {
    const hit = bindingsIn(scope, node, imports).find((b) => b.node.text === name)
    if (hit) return hit
  }
  return null
}

function resolveModule(host: Host, from: string, spec: string): string | null {
  let base: string | null = null
  if (spec.startsWith('.')) base = joinPath(dirname(from), spec)
  else if (spec.startsWith('@/') || spec.startsWith('~/')) {
    for (const root of ['src', '']) {
      const r = resolveModuleBase(host, joinPath(root, spec.slice(2)))
      if (r) return r
    }
    return null
  } else if (spec.startsWith('/')) base = spec.slice(1)
  return resolveModuleBase(host, base)
}

function resolveModuleBase(host: Host, base: string | null): string | null {
  if (base === null) return null
  const tries: string[] = []
  const m = base.match(/^(.*)\.(m?js|cjs|jsx)$/)
  if (m) tries.push(base, `${m[1]}.ts`, `${m[1]}.tsx`, `${m[1]}.d.ts`, `${m[1]}.mts`)
  else tries.push(base)
  for (const e of EXTS) tries.push(base + e)
  for (const e of EXTS) tries.push(`${base}/index${e}`)
  for (const t of tries) if (host.exists(t) && host.isIndexable(t)) return t
  return null
}

async function findExport(host: Host, path: string, name: string, depth = 0): Promise<Target[]> {
  if (depth > 6) return []
  const a = await host.analysis(path)
  if (!a) return []
  if (name === '*') return [fileTarget(path)]
  const alias = a.aliases?.find(([exp]) => exp === name)
  if (alias) {
    const local = alias[1]
    const imp = a.imports.find((i) => i.local === local && (i.kind === 'named' || i.kind === 'default' || i.kind === 'namespace'))
    if (imp) return followImport(host, path, imp, depth + 1)
    const d = a.defs.find((x) => x.n === local && !x.p)
    if (d) return [defTarget(path, d)]
  }
  const exported = a.defs.filter((d) => d.n === name && !d.p && d.x)
  if (exported.length) return exported.map((d) => defTarget(path, d))
  for (const r of a.imports) {
    if ((r.kind === 'reexport' || r.kind === 'reexport-ns') && r.local === name) {
      const target = resolveModule(host, path, r.source)
      if (!target) continue
      if (r.kind === 'reexport-ns') return [fileTarget(target)]
      const res = await findExport(host, target, r.imported, depth + 1)
      if (res.length) return res
    }
  }
  for (const r of a.imports) {
    if (r.kind !== 'reexport-all') continue
    const target = resolveModule(host, path, r.source)
    if (!target) continue
    const res = await findExport(host, target, name, depth + 1)
    if (res.length) return res
  }
  const loose = a.defs.filter((d) => d.n === name && !d.p)
  return loose.map((d) => defTarget(path, d))
}

async function followImport(host: Host, from: string, imp: ImportEntry, depth = 0): Promise<Target[]> {
  const target = resolveModule(host, from, imp.source)
  if (!target) return []
  if (imp.kind === 'namespace') return [fileTarget(target)]
  return findExport(host, target, imp.imported, depth)
}

function enclosingClass(node: Node): Node | null {
  for (const a of ancestors(node)) if (a.type === 'class_declaration' || a.type === 'class' || a.type === 'abstract_class_declaration') return a
  return null
}

const MEMBER_KINDS = new Set<SymbolKind>(['method', 'property', 'field', 'function', 'variant'])

function typeNameOf(node: Node | null): string | null {
  if (!node) return null
  if (node.type === 'type_annotation') return typeNameOf(namedKids(node)[0] ?? null)
  if (node.type === 'type_identifier' || node.type === 'identifier') return node.text
  if (node.type === 'generic_type') return typeNameOf(field(node, 'name') ?? namedKids(node)[0] ?? null)
  if (node.type === 'nested_type_identifier') return field(node, 'name')?.text ?? null
  if (node.type === 'array_type') return null
  return null
}

function bindingType(b: Binding): string | null {
  const p = b.node.parent
  if (!p) return null
  if (p.type === 'variable_declarator') {
    const t = typeNameOf(field(p, 'type'))
    if (t) return t
    const v = field(p, 'value')
    if (v?.type === 'new_expression') return typeNameOf(field(v, 'constructor'))
    if (v?.type === 'as_expression' || v?.type === 'satisfies_expression') return typeNameOf(namedKids(v)[1] ?? null)
    return null
  }
  if (p.type === 'required_parameter' || p.type === 'optional_parameter' || p.type === 'public_field_definition') return typeNameOf(field(p, 'type'))
  return null
}

async function membersOfType(ctx: Ctx, typeName: string, member: string, depth = 0): Promise<Target[]> {
  const { host, path, analysis } = ctx
  const here = analysis.defs.filter((d) => d.p === typeName && d.n === member)
  if (here.length) return here.map((d) => defTarget(path, d))
  const tb = findLocal(ctx.node, typeName, analysis.imports)
  if (tb?.imp && depth < 3) {
    const typeDefs = await followImport(host, path, tb.imp)
    for (const t of typeDefs) {
      const a = await host.analysis(t.path)
      const members = a?.defs.filter((d) => d.p === t.name && d.n === member) ?? []
      if (members.length) return members.map((d) => defTarget(t.path, d))
    }
  }
  const list = await host.lookup(member, path, (e) => e.def.p === typeName)
  return list.map((e) => defTarget(e.path, e.def))
}

async function memberLookup(ctx: Ctx, objectName: string | null): Promise<LangResult> {
  const { host, name, path } = ctx
  if (objectName) {
    const binding = findLocal(ctx.node, objectName, ctx.analysis.imports)
    if (binding?.imp?.kind === 'namespace') {
      const target = resolveModule(host, path, binding.imp.source)
      if (target) {
        const res = await findExport(host, target, name)
        if (res.length) return result('import', res)
      }
    }
    const typeName = binding && !binding.imp ? bindingType(binding) : objectName
    if (typeName) {
      const members = await membersOfType(ctx, typeName, name)
      if (members.length) return result('member', members)
    }
  }
  const list = await host.lookup(name, path, (e) => MEMBER_KINDS.has(e.def.k) || !!e.def.p)
  return { defs: [], candidates: candidates(list), via: list.length ? 'index' : null, kind: list[0]?.def.k }
}

async function resolve(ctx: Ctx): Promise<LangResult> {
  const { node, name, host, path, analysis } = ctx
  const parent = node.parent
  const f = fieldOf(node)

  if (node.type === 'string_fragment' && parent?.type === 'string') {
    const stmt = parent.parent
    if (stmt && (stmt.type === 'import_statement' || stmt.type === 'export_statement' || stmt.parent?.type === 'call_expression')) {
      const target = resolveModule(host, path, parent.text.slice(1, -1))
      return target ? result('path', [fileTarget(target)]) : EMPTY
    }
    return EMPTY
  }

  const own = analysis.defs.find((d) => d.l === node.startPosition.row && d.c === node.startPosition.column && d.n === name)
  if (own) return result('file', [defTarget(path, own)], own.k)

  if (parent?.type === 'import_specifier' || parent?.type === 'namespace_import' || parent?.type === 'import_clause') {
    const imp = analysis.imports.find((i) => i.local === name && i.kind !== 'reexport' && i.kind !== 'reexport-all')
    if (imp) {
      const res = await followImport(host, path, imp)
      if (res.length) return result('import', res)
    }
  }
  if (parent?.type === 'export_specifier') {
    const stmt = parent.parent?.parent
    const source = stmt ? stringValue(field(stmt, 'source')) : null
    const orig = field(parent, 'name')?.text ?? name
    if (source !== null) {
      const target = resolveModule(host, path, source)
      if (target) {
        const res = await findExport(host, target, orig)
        if (res.length) return result('import', res)
      }
    }
  }

  if ((node.type === 'property_identifier' || node.type === 'private_property_identifier') && parent?.type === 'member_expression' && f === 'property') {
    const obj = field(parent, 'object')
    if (obj?.type === 'this' || obj?.type === 'super') {
      const cls = enclosingClass(node)
      const clsName = cls ? field(cls, 'name')?.text : undefined
      if (clsName) {
        const members = analysis.defs.filter((d) => d.p === clsName && d.n === name)
        if (members.length) return result('member', members.map((d) => defTarget(path, d)))
      }
      return memberLookup(ctx, null)
    }
    return memberLookup(ctx, obj?.type === 'identifier' ? obj.text : null)
  }
  if (node.type === 'type_identifier' && parent?.type === 'nested_type_identifier' && f === 'name') {
    const mod = field(parent, 'module')
    return memberLookup(ctx, mod?.type === 'identifier' ? mod.text : null)
  }
  if (node.type === 'identifier' && parent?.type === 'nested_identifier' && f === 'property') {
    const obj = field(parent, 'object')
    return memberLookup(ctx, obj?.type === 'identifier' ? obj.text : null)
  }
  if (node.type === 'property_identifier' || node.type === 'private_property_identifier') {
    if (parent?.type === 'jsx_attribute') {
      const list = await host.lookup(name, path, (e) => e.def.k === 'property')
      return { defs: [], candidates: candidates(list), via: list.length ? 'index' : null, kind: 'property' }
    }
    return memberLookup(ctx, null)
  }

  const binding = findLocal(node, name, analysis.imports)
  if (binding) {
    if (binding.imp) {
      const res = await followImport(host, path, binding.imp)
      if (res.length) return result('import', res)
      return result('import', [nodeTarget(path, binding.node, 'import')], 'import')
    }
    const target = nodeTarget(path, binding.node, binding.kind)
    const top = analysis.defs.find((d) => d.l === target.line && d.c === target.col && d.n === name)
    if (top) return result('file', [defTarget(path, top)], top.k)
    return result('local', [target], binding.kind, target)
  }

  const list = await host.lookup(name, path, (e) => !e.def.p)
  return { defs: [], candidates: candidates(list), via: list.length ? 'index' : null, kind: list[0]?.def.k }
}

function localBinding(node: Node): Node | null {
  if (node.type !== 'identifier' && node.type !== 'type_identifier' && node.type !== 'shorthand_property_identifier') return null
  const p = node.parent
  if (p?.type === 'member_expression' && fieldOf(node) === 'property') return null
  const root = ancestors(node).pop() ?? node
  const imports: ImportEntry[] = []
  for (const s of namedKids(root)) if (s.type === 'import_statement') importsOf(s, imports)
  const b = findLocal(node, node.text, imports)
  return b ? b.node : null
}

function importedFiles(path: string, analysis: Analysis, host: Host): string[] {
  const out = new Set<string>()
  for (const i of analysis.imports) {
    const t = resolveModule(host, path, i.source)
    if (t) out.add(t)
  }
  return [...out]
}

export const typescript: LangModule = {
  family: 'ts',
  langs: ['typescript', 'tsx', 'javascript'],
  identTypes: IDENTS,
  analyze,
  resolve,
  importedFiles,
  localBinding,
}

