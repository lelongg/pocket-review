import type { ChangedFile, InitParams, WarmMode, LangId, Loc, RefGroup, RefTarget, References, Resolution, Side, SymbolKind, TapRequest } from '../protocol.ts'
import type { Analysis } from './core.ts'
import { dirname, joinPath, langForPath } from './paths.ts'
import type { NavProvider, ProviderHost } from './provider.ts'
import { statusReporter, type StageProgress, type StatusReporter } from './status.ts'

export interface LspConnectionLike {
  request(method: string, params: unknown): Promise<unknown>
  notify(method: string, params: unknown): void
  writeFile(path: string, text: string): Promise<void> | void
  exited: Promise<unknown>
  dispose(): void
}

export interface LspServerSpecLike {
  id: string
  bundles: { name: string; mount: string }[]
  cmd: string
  args: string[]
  env?: Record<string, string>
  cwd?: string
  files?: Record<string, string>
  memoryMiB?: number
}

export interface LspHostLike {
  supported(): Promise<boolean>
  start(spec: LspServerSpecLike, opts?: { onProgress?: (p: StageProgress) => void }): Promise<LspConnectionLike>
  cached?(bundles: string[]): Promise<boolean>
}

interface ServerDef {
  name: string
  label: string
  languageId: string
  spec: Omit<LspServerSpecLike, 'id' | 'cwd'>
  defaultKind: SymbolKind
}

export const LSP_SERVERS: Partial<Record<LangId, ServerDef>> = {
  nix: {
    name: 'nil',
    label: 'nil',
    languageId: 'nix',
    defaultKind: 'variable',
    spec: {
      bundles: [{ name: 'nil', mount: '/nix/store' }],
      cmd: '/nix/store/2la230qyx28jvwbr35slg40n7535klmh-nil-2026-07-23/bin/nil',
      args: [],
      env: { HOME: '/tmp' },
    },
  },
  nu: {
    name: 'nu',
    label: 'nu --lsp',
    languageId: 'nushell',
    defaultKind: 'command',
    spec: {
      bundles: [{ name: 'nu', mount: '/nix/store' }],
      cmd: '/nix/store/iw4b4npfv7p7pqj5h6dn1gjfgg2ayi5b-nushell-0.117.0/bin/nu',
      args: ['--lsp', '--no-config-file'],
      env: { HOME: '/tmp' },
    },
  },
}

const WS = '/ws'
const FIRST_WAIT_MS = 2500
const REQUEST_TIMEOUT_MS = 10000
const MAX_IMPORTS = 40
const MAX_REF_FILES = 200

interface Position {
  line: number
  character: number
}
interface Range {
  start: Position
  end: Position
}
interface Location {
  uri: string
  range: Range
}
interface LocationLink {
  targetUri: string
  targetRange: Range
  targetSelectionRange?: Range
}

interface Session {
  conn: LspConnectionLike
  written: Set<string>
  writing: Map<string, Promise<boolean>>
  opened: Set<string>
  allWritten: boolean
}

class RequestError extends Error {
  code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMEOUT> {
  return Promise.race([p, new Promise<typeof TIMEOUT>((r) => setTimeout(() => r(TIMEOUT), ms))])
}
const TIMEOUT = Symbol('timeout')

function rootUri(side: Side) {
  return `file://${WS}/${side}`
}

function uriFor(side: Side, path: string) {
  return `${rootUri(side)}/${path.split('/').map(encodeURIComponent).join('/')}`
}

function pathFromUri(side: Side, uri: string): string | null {
  const prefix = `${rootUri(side)}/`
  if (!uri.startsWith(prefix)) return null
  return uri.slice(prefix.length).split('/').map(decodeURIComponent).join('/')
}

function errorCode(e: unknown): number | undefined {
  if (e instanceof RequestError) return e.code
  if (e && typeof e === 'object' && 'code' in e && typeof (e as { code: unknown }).code === 'number') return (e as { code: number }).code
  return undefined
}

function tapColumn(text: string, tap: TapRequest): number {
  if (!tap.word || text.slice(tap.column, tap.column + tap.word.length) === tap.word) return tap.column
  let best = -1
  for (let i = text.indexOf(tap.word); i >= 0; i = text.indexOf(tap.word, i + 1)) {
    if (i <= tap.column && tap.column <= i + tap.word.length) return i
    if (best < 0 || Math.abs(i - tap.column) < Math.abs(best - tap.column)) best = i
  }
  return best >= 0 ? best : tap.column
}

function toLocations(result: unknown): Location[] {
  if (!result) return []
  const list = Array.isArray(result) ? result : [result]
  const out: Location[] = []
  for (const item of list as (Location | LocationLink)[]) {
    if ('targetUri' in item) out.push({ uri: item.targetUri, range: item.targetSelectionRange ?? item.targetRange })
    else if ('uri' in item) out.push(item)
  }
  return out
}

function hoverText(contents: unknown): string {
  if (!contents) return ''
  if (typeof contents === 'string') return contents
  if (Array.isArray(contents)) return contents.map(hoverText).filter(Boolean).join('\n\n')
  if (typeof contents === 'object' && 'value' in contents) {
    const c = contents as { value: string; language?: string }
    return c.language ? '```' + c.language + '\n' + c.value + '\n```' : c.value
  }
  return ''
}

function snap(text: string, column: number, name: string): number {
  if (!name || text.startsWith(name, column)) return column
  let best = -1
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
    if (best < 0 || Math.abs(i - column) < Math.abs(best - column)) best = i
  }
  return best >= 0 ? best : column
}

function lines(src: string): string[] {
  return src.split('\n').map((l) => l.replace(/\r$/, ''))
}

export class LspProvider implements NavProvider {
  id = 'lsp'
  private host: ProviderHost
  private lsp: LspHostLike
  private sessions = new Map<string, Promise<Session | null>>()
  private failed = new Set<LangId>()
  private supported: Promise<boolean> | null = null
  private defsByTarget = new Map<string, Loc[]>()
  private repoKey = ''
  private warming = new Set<string>()
  private reporters = new Map<LangId, StatusReporter>()

  constructor(host: ProviderHost, lsp: LspHostLike) {
    this.host = host
    this.lsp = lsp
  }

  private reporter(lang: LangId): StatusReporter {
    let r = this.reporters.get(lang)
    if (!r) {
      r = statusReporter(this.host, `lsp-${lang}`, LSP_SERVERS[lang]!.label, [lang])
      this.reporters.set(lang, r)
    }
    return r
  }

  warm(mode: WarmMode, changed: ChangedFile[]) {
    for (const lang of Object.keys(LSP_SERVERS) as LangId[]) {
      const def = LSP_SERVERS[lang]!
      const first = changed.find((f) => f.status !== 'removed' && langForPath(f.filename) === lang)
      const repo = this.repoKey
      const key = `${repo}:${lang}`
      if (!first || this.failed.has(lang) || this.warming.has(key) || this.sessions.has(`${lang}:RIGHT`)) continue
      this.warming.add(key)
      void (async () => {
        if (mode === 'cached' && !(await this.lsp.cached?.(def.spec.bundles.map((b) => b.name)))) return
        if (this.repoKey !== repo || this.sessions.has(`${lang}:RIGHT`)) return
        const session = await this.session(lang, 'RIGHT')
        if (session) await this.prepare(session, 'RIGHT', lang, first.filename)
      })()
        .catch(() => undefined)
        .finally(() => this.warming.delete(key))
    }
  }

  init(p: InitParams) {
    const key = `${p.owner}/${p.repo}@${p.baseSha}..${p.headSha}`
    if (key === this.repoKey) return
    this.repoKey = key
    const old = [...this.sessions.values()]
    this.sessions.clear()
    this.defsByTarget.clear()
    for (const s of old) s.then((session) => session?.conn.dispose()).catch(() => undefined)
  }

  handles(lang: LangId): boolean {
    return !!LSP_SERVERS[lang] && !this.failed.has(lang)
  }

  private session(lang: LangId, side: Side): Promise<Session | null> {
    const key = `${lang}:${side}`
    let s = this.sessions.get(key)
    if (!s) {
      s = this.startSession(lang, side)
      this.sessions.set(key, s)
      s.then((session) => {
        if (!session) return
        session.conn.exited.then(
          () => this.sessions.delete(key),
          () => this.sessions.delete(key),
        )
      })
    }
    return s
  }

  private async startSession(lang: LangId, side: Side): Promise<Session | null> {
    const def = LSP_SERVERS[lang]
    if (!def) return null
    try {
      this.supported ??= this.lsp.supported().catch(() => false)
      if (!(await this.supported)) {
        this.failed.add(lang)
        return null
      }
      const status = this.reporter(lang)
      status.set('starting')
      const conn = await this.lsp.start(
        { ...def.spec, id: `${def.name}-${side}`, cwd: `${WS}/${side}`, files: { [`${side}/.keep`]: '' } },
        { onProgress: (p) => status.progress(p) },
      )
      await conn.request('initialize', {
        processId: null,
        rootUri: rootUri(side),
        workspaceFolders: [{ uri: rootUri(side), name: side }],
        capabilities: {
          general: { positionEncodings: ['utf-16'] },
          textDocument: { definition: { linkSupport: true }, references: {} },
        },
      })
      conn.notify('initialized', {})
      status.set('ready')
      return { conn, written: new Set(), writing: new Map(), opened: new Set(), allWritten: false }
    } catch (e) {
      console.warn(`[nav] ${def.name} unavailable, using tree-sitter navigation`, e)
      this.failed.add(lang)
      this.reporter(lang).set('failed')
      return null
    }
  }

  private async ready(lang: LangId, side: Side, wait: number): Promise<Session | null> {
    const r = await withTimeout(this.session(lang, side), wait)
    return r === TIMEOUT ? null : r
  }

  private writeFile(session: Session, side: Side, path: string): Promise<boolean> {
    if (session.written.has(path)) return Promise.resolve(true)
    let p = session.writing.get(path)
    if (!p) {
      p = (async () => {
        const src = await this.host.side(side).source(path).catch(() => null)
        if (src === null) return false
        await session.conn.writeFile(`${side}/${path}`, src)
        session.written.add(path)
        return true
      })()
      session.writing.set(path, p)
    }
    return p
  }

  private importsOf(path: string, analysis: Analysis | null, side: Side): string[] {
    if (!analysis) return []
    const h = this.host.side(side)
    const out: string[] = []
    const specs = [...(analysis.files ?? []), ...analysis.imports.map((i) => i.source)]
    for (const spec of specs) {
      if (!spec || /^[a-z]+:/i.test(spec) || spec.startsWith('<')) continue
      const base = joinPath(dirname(path), spec.replace(/^\.\//, ''))
      if (!base) continue
      for (const cand of [base, `${base}/default.nix`, `${base}/mod.nu`, `${base}.nu`]) {
        if (h.exists(cand)) {
          out.push(cand)
          break
        }
      }
    }
    return out
  }

  private async prepare(session: Session, side: Side, lang: LangId, path: string): Promise<string | null> {
    const h = this.host.side(side)
    const src = await h.source(path).catch(() => null)
    if (src === null) return null
    if (!session.written.has(path)) {
      await session.conn.writeFile(`${side}/${path}`, src)
      session.written.add(path)
    }
    const seen = new Set([path])
    let frontier = [path]
    for (let depth = 0; depth < 2 && frontier.length && seen.size < MAX_IMPORTS; depth++) {
      const next: string[] = []
      for (const p of frontier) {
        const analysis = await h.analysis(p).catch(() => null)
        for (const dep of this.importsOf(p, analysis, side)) {
          if (seen.has(dep) || seen.size >= MAX_IMPORTS) continue
          seen.add(dep)
          next.push(dep)
        }
      }
      await Promise.all(next.map((p) => this.writeFile(session, side, p)))
      frontier = next
    }
    if (!session.opened.has(path)) {
      session.conn.notify('textDocument/didOpen', {
        textDocument: { uri: uriFor(side, path), languageId: LSP_SERVERS[lang]!.languageId, version: 1, text: src },
      })
      session.opened.add(path)
    }
    return src
  }

  private async writeAll(session: Session, side: Side, lang: LangId) {
    if (session.allWritten) return
    const paths = this.host
      .side(side)
      .paths()
      .filter((p) => langForPath(p) === lang)
      .slice(0, MAX_REF_FILES)
    const queue = [...paths]
    const workers = Array.from({ length: 6 }, async () => {
      for (let p = queue.shift(); p; p = queue.shift()) await this.writeFile(session, side, p)
    })
    await Promise.all(workers)
    session.allWritten = true
  }

  private async call(session: Session, method: string, params: unknown): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await withTimeout(session.conn.request(method, params), REQUEST_TIMEOUT_MS)
        if (r === TIMEOUT) throw new Error(`${method} timed out`)
        return r
      } catch (e) {
        const code = errorCode(e)
        if (attempt < 3 && (code === -32800 || code === -32801 || code === -32802)) continue
        throw e
      }
    }
  }

  private async toLoc(side: Side, lang: LangId, l: Location, fallbackName: string): Promise<Loc | null> {
    const path = pathFromUri(side, l.uri)
    if (!path) return null
    const h = this.host.side(side)
    const src = await h.source(path).catch(() => null)
    const all = src === null ? [] : lines(src)
    const line = l.range.start.line
    const raw = l.range.start.character
    const col = snap(all[line] ?? '', raw, fallbackName)
    const analysis = await h.analysis(path).catch(() => null)
    const def = analysis?.defs.find((d) => d.l === line && d.c <= col + 1 && col <= d.e) ?? analysis?.defs.find((d) => d.l === line)
    const snippet: string[] = []
    for (let i = line; i < Math.min(all.length, line + 3); i++) {
      if (i > line && !all[i].trim()) break
      snippet.push(all[i].length > 400 ? all[i].slice(0, 400) : all[i])
    }
    const endColumn = col !== raw || l.range.end.line !== line ? col + fallbackName.length : l.range.end.character
    return {
      side,
      path,
      line: line + 1,
      column: def && def.l === line ? def.c : col,
      endColumn: def && def.l === line ? def.e : endColumn,
      name: def?.n ?? fallbackName,
      kind: def?.k ?? LSP_SERVERS[lang]!.defaultKind,
      container: def?.p,
      snippet: { start: line + 1, lines: snippet },
    }
  }

  async definition(tap: TapRequest, lang: LangId): Promise<Resolution | null> {
    const session = await this.ready(lang, tap.side, FIRST_WAIT_MS)
    if (!session) return null
    try {
      const src = await this.prepare(session, tap.side, lang, tap.path)
      if (src === null) return null
      const text = lines(src)[tap.line - 1] ?? ''
      const character = tapColumn(text, tap)
      const result = await this.call(session, 'textDocument/definition', {
        textDocument: { uri: uriFor(tap.side, tap.path) },
        position: { line: tap.line - 1, character },
      })
      const locs = (await Promise.all(toLocations(result).map((l) => this.toLoc(tap.side, lang, l, tap.word)))).filter((l): l is Loc => !!l)
      if (!locs.length) return null
      const hover = await this.hover(session, tap, character).catch(() => undefined)
      const at = { path: tap.path, line: tap.line, column: character }
      const target: RefTarget = { name: tap.word, side: tap.side, lang, at }
      this.defsByTarget.set(`${tap.side}:${at.path}:${at.line}:${at.column}`, locs)
      return {
        name: tap.word,
        kind: locs[0].kind,
        lang,
        precise: true,
        via: 'lsp',
        definitions: locs,
        candidates: [],
        partial: false,
        target,
        ...(hover ? { hover } : {}),
      }
    } catch (e) {
      console.warn(`[nav] ${LSP_SERVERS[lang]!.name} definition failed`, e)
      return null
    }
  }

  private async hover(session: Session, tap: TapRequest, character: number): Promise<{ signature: string; docs?: string } | undefined> {
    const r = (await this.call(session, 'textDocument/hover', {
      textDocument: { uri: uriFor(tap.side, tap.path) },
      position: { line: tap.line - 1, character },
    })) as { contents?: unknown } | null
    const text = hoverText(r?.contents).trim()
    if (!text) return undefined
    const block = /```[\w-]*\n([\s\S]*?)```/.exec(text)
    const signature = (block ? block[1] : text.split('\n')[0]).trim()
    const docs = (block ? text.replace(block[0], '') : text.split('\n').slice(1).join('\n')).replace(/^\s*---\s*$/gm, '').replace(/^#+ Usage\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
    if (!signature) return undefined
    return docs ? { signature, docs } : { signature }
  }

  async references(target: RefTarget): Promise<References | null> {
    const at = target.at
    if (!at || !LSP_SERVERS[target.lang]) return null
    const session = await this.ready(target.lang, target.side, 0)
    if (!session) return null
    try {
      await this.prepare(session, target.side, target.lang, at.path)
      await this.writeAll(session, target.side, target.lang)
      const result = await this.call(session, 'textDocument/references', {
        textDocument: { uri: uriFor(target.side, at.path) },
        position: { line: at.line - 1, character: at.column },
        context: { includeDeclaration: true },
      })
      const defs = this.defsByTarget.get(`${target.side}:${at.path}:${at.line}:${at.column}`) ?? []
      const hits = new Map<string, Map<string, { line: number; column: number; endColumn: number; isDefinition: boolean }>>()
      const add = (path: string, line: number, column: number, endColumn: number, isDefinition: boolean) => {
        let m = hits.get(path)
        if (!m) hits.set(path, (m = new Map()))
        const key = `${line}:${column}`
        const prev = m.get(key)
        m.set(key, { line, column, endColumn, isDefinition: isDefinition || !!prev?.isDefinition })
      }
      for (const d of defs) add(d.path, d.line, d.column, d.endColumn, true)
      const sources = new Map<string, string[]>()
      const textOf = async (path: string) => {
        let all = sources.get(path)
        if (!all) {
          const src = await this.host.side(target.side).source(path).catch(() => null)
          sources.set(path, (all = src === null ? [] : lines(src)))
        }
        return all
      }
      for (const l of toLocations(result)) {
        const path = pathFromUri(target.side, l.uri)
        if (!path) continue
        const line = l.range.start.line + 1
        const raw = l.range.start.character
        const column = snap((await textOf(path))[line - 1] ?? '', raw, target.name)
        const endColumn = column !== raw || l.range.end.line !== l.range.start.line ? column + target.name.length : l.range.end.character
        add(path, line, column, endColumn, defs.some((d) => d.path === path && d.line === line && d.column === column))
      }
      const groups: RefGroup[] = []
      let total = 0
      for (const [path, m] of hits) {
        const all = await textOf(path)
        const list = [...m.values()].sort((a, b) => a.line - b.line || a.column - b.column)
        total += list.length
        groups.push({
          path,
          hits: list.map((h) => {
            const t = all[h.line - 1] ?? ''
            return { ...h, text: t.length > 300 ? t.slice(0, 300) : t }
          }),
        })
      }
      groups.sort((a, b) => Number(b.path === at.path) - Number(a.path === at.path) || a.path.localeCompare(b.path))
      return { groups, total, truncated: false, partial: false }
    } catch (e) {
      console.warn(`[nav] ${LSP_SERVERS[target.lang]!.name} references failed`, e)
      return null
    }
  }
}
