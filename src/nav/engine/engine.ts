import { Parser, type Language, type Node, type Tree } from 'web-tree-sitter'
import type {
  ChangedFile,
  IndexProgress,
  InitParams,
  LangId,
  Loc,
  PeekResult,
  RefGroup,
  RefHit,
  RefTarget,
  References,
  Resolution,
  Side,
  TapRequest,
  EngineStatus,
  WarmMode,
} from '../protocol.ts'
import { collectIdents, type Analysis, type Ctx, type Host, type IndexEntry, type LangModule, type Parsed, type Target } from './core.ts'
import { nix } from './langs/nix.ts'
import { nu } from './langs/nu.ts'
import { rust } from './langs/rust.ts'
import { typescript } from './langs/typescript.ts'
import { dirname, isIndexable, langForPath, sharedPrefixDepth } from './paths.ts'
import type { NavProvider, ProviderHost } from './provider.ts'
import type { NavStore } from './store.ts'

export const ENGINE_VERSION = 3

const MODULES: LangModule[] = [typescript, rust, nix, nu]

export function moduleFor(lang: LangId): LangModule {
  return MODULES.find((m) => m.langs.includes(lang))!
}

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export interface EngineDeps {
  fetchJson<T>(path: string): Promise<T>
  fetchText(path: string, accept: string): Promise<string>
  store: NavStore
  loadLanguage(lang: LangId): Promise<Language>
  onProgress?(p: IndexProgress): void
  onEngine?(s: EngineStatus): void
  maxFiles?: number
  concurrency?: number
}

interface TreeData {
  all: Set<string>
  blobs: Map<string, { sha: string; size: number }>
  files: Map<string, string>
}

interface GitTree {
  truncated?: boolean
  tree: { path: string; type: string; sha: string; size?: number }[]
}

interface ParsedEntry extends Parsed {
  tree: Tree
}

class SideState {
  sha = ''
  tree: TreeData | null = null
  treePromise: Promise<TreeData> | null = null
  byName = new Map<string, IndexEntry[]>()
  analyzed = new Map<string, Analysis>()
  pending = new Map<string, Promise<Analysis | null>>()
  queue: string[] = []
  queued = new Set<string>()
  done = 0
  active = 0
  full = false
  finished = false
  error: string | undefined
  idle: (() => void)[] = []
  side: Side
  constructor(side: Side) {
    this.side = side
  }
}

const MANIFESTS = ['Cargo.toml', 'package.json', 'flake.nix', 'tsconfig.json', 'deno.json']

export class NavEngine {
  private deps: EngineDeps
  private owner = ''
  private repo = ''
  private changed: ChangedFile[] = []
  private warmMode: WarmMode = 'off'
  private sides: Record<Side, SideState> = { LEFT: new SideState('LEFT'), RIGHT: new SideState('RIGHT') }
  private bySha = new Map<string, Analysis>()
  private sources = new Map<string, string>()
  private parsed = new Map<string, ParsedEntry>()
  private parser: Parser | null = null
  private languages = new Map<LangId, Promise<Language>>()
  private pkgRoots = new Map<string, string>()
  private progressTimer: ReturnType<typeof setTimeout> | null = null
  private providers: NavProvider[] = []
  private maxFiles: number
  private concurrency: number

  constructor(deps: EngineDeps) {
    this.deps = deps
    this.maxFiles = deps.maxFiles ?? 1500
    this.concurrency = deps.concurrency ?? 4
  }

  use(provider: NavProvider) {
    this.providers.push(provider)
  }

  init(p: InitParams) {
    const same = this.owner === p.owner && this.repo === p.repo && this.sides.RIGHT.sha === p.headSha && this.sides.LEFT.sha === p.baseSha
    this.changed = p.changed
    if (p.warm) this.warmMode = p.warm
    if (same) {
      this.warmProviders()
      return
    }
    this.owner = p.owner
    this.repo = p.repo
    this.sides = { LEFT: new SideState('LEFT'), RIGHT: new SideState('RIGHT') }
    this.sides.RIGHT.sha = p.headSha
    this.sides.LEFT.sha = p.baseSha
    this.pkgRoots.clear()
    for (const provider of this.providers) provider.init?.(p)
    this.warm('RIGHT')
    this.warmProviders()
  }

  private warmProviders() {
    if (this.warmMode === 'off' || !this.changed.length) return
    for (const provider of this.providers) provider.warm?.(this.warmMode, this.changed)
  }

  setChanged(changed: ChangedFile[]) {
    this.changed = changed
    for (const provider of this.providers) provider.setChanged?.(changed)
    this.warmProviders()
    for (const side of ['LEFT', 'RIGHT'] as Side[]) {
      const s = this.sides[side]
      if (s.tree) this.enqueue(s, this.changedPaths(side), true)
    }
  }

  private changedPaths(side: Side): string[] {
    const out: string[] = []
    for (const f of this.changed) {
      if (side === 'RIGHT' && f.status !== 'removed') out.push(f.filename)
      if (side === 'LEFT' && f.status !== 'added') out.push(f.previous_filename ?? f.filename)
    }
    return out
  }

  private async loadTree(side: Side): Promise<TreeData> {
    const s = this.sides[side]
    s.treePromise ??= (async () => {
      const key = `${this.owner}/${this.repo}@${s.sha}`
      let entries = await this.deps.store.get<[string, string, number][]>('tree', key)
      if (!entries) {
        const t = await this.deps.fetchJson<GitTree>(`/repos/${this.owner}/${this.repo}/git/trees/${s.sha}?recursive=1`)
        entries = t.tree.filter((e) => e.type === 'blob').map((e) => [e.path, e.sha, e.size ?? 0])
        await this.deps.store.put('tree', key, entries)
      }
      const data: TreeData = { all: new Set(), blobs: new Map(), files: new Map() }
      for (const [path, sha, size] of entries) {
        data.all.add(path)
        data.files.set(path, sha)
        if (isIndexable(path, size)) data.blobs.set(path, { sha, size })
      }
      s.tree = data
      return data
    })()
    try {
      return await s.treePromise
    } catch (e) {
      s.treePromise = null
      throw e
    }
  }

  private warm(side: Side) {
    const s = this.sides[side]
    this.loadTree(side)
      .then(() => this.enqueue(s, this.changedPaths(side), true))
      .catch((e) => {
        s.error = String((e as Error).message ?? e)
        this.emit(s, true)
      })
  }

  crawl(side: Side) {
    const s = this.sides[side]
    if (s.full) return
    s.full = true
    this.loadTree(side)
      .then((tree) => {
        const seeds = this.changedPaths(side)
        const dirs = new Set(seeds.map(dirname))
        const roots = new Set(seeds.map((p) => this.pkgRoot(side, p)))
        const rest = [...tree.blobs.keys()].filter((p) => !s.queued.has(p))
        const score = (p: string) => {
          if (dirs.has(dirname(p))) return 0
          if (roots.has(this.pkgRoot(side, p))) return 1
          let best = 0
          for (const seed of seeds) best = Math.max(best, sharedPrefixDepth(seed, p))
          return 10 - Math.min(best, 8)
        }
        rest.sort((a, b) => score(a) - score(b) || a.localeCompare(b))
        this.enqueue(s, rest, false)
        if (!s.queue.length && !s.active) this.finish(s)
      })
      .catch((e) => {
        s.error = String((e as Error).message ?? e)
        this.emit(s, true)
      })
  }

  private enqueue(s: SideState, paths: string[], front: boolean) {
    const fresh: string[] = []
    for (const p of paths) {
      if (s.queued.has(p) || !s.tree?.blobs.has(p)) continue
      if (s.queued.size + fresh.length >= this.maxFiles && !front) break
      fresh.push(p)
    }
    if (!fresh.length) return
    for (const p of fresh) s.queued.add(p)
    if (front) s.queue.unshift(...fresh)
    else s.queue.push(...fresh)
    s.finished = false
    this.pump(s)
    this.emit(s)
  }

  private pump(s: SideState) {
    while (s.active < this.concurrency && s.queue.length && !s.error) {
      const path = s.queue.shift()!
      s.active++
      this.analysisFor(s.side, path)
        .then((a) => {
          if (a && this.isChanged(s.side, path) && s.tree) {
            const host = this.host(s.side)
            this.enqueue(s, moduleFor(a.lang).importedFiles(path, a, host), true)
          }
        })
        .catch((e) => {
          if (e instanceof HttpError && (e.status === 403 || e.status === 429)) s.error = 'GitHub rate limit reached'
        })
        .finally(() => {
          s.active--
          s.done++
          this.emit(s)
          if (s.queue.length && !s.error) this.pump(s)
          else if (!s.active) this.finish(s)
        })
    }
  }

  private finish(s: SideState) {
    if (s.full) s.finished = true
    const waiters = s.idle
    s.idle = []
    for (const w of waiters) w()
    this.emit(s, true)
  }

  private isChanged(side: Side, path: string): boolean {
    return this.changedPaths(side).includes(path)
  }

  private emit(s: SideState, now = false) {
    const send = () => {
      this.progressTimer = null
      this.deps.onProgress?.({ side: s.side, indexed: s.done, total: s.queued.size, running: !!(s.active || s.queue.length), error: s.error })
    }
    if (now) {
      if (this.progressTimer) clearTimeout(this.progressTimer)
      send()
    } else if (!this.progressTimer) this.progressTimer = setTimeout(send, 200)
  }

  whenIdle(side: Side): Promise<void> {
    const s = this.sides[side]
    if (!s.active && !s.queue.length) return Promise.resolve()
    return new Promise((r) => s.idle.push(r))
  }

  progress(side: Side): IndexProgress {
    const s = this.sides[side]
    return { side, indexed: s.done, total: s.queued.size, running: !!(s.active || s.queue.length), error: s.error }
  }

  private pkgRoot(side: Side, path: string): string {
    const tree = this.sides[side].tree
    let dir = dirname(path)
    const start = dir
    const memo = this.pkgRoots.get(`${side}:${start}`)
    if (memo !== undefined) return memo
    for (;;) {
      if (tree && MANIFESTS.some((m) => tree.all.has(dir ? `${dir}/${m}` : m))) break
      if (!dir) break
      dir = dirname(dir)
    }
    this.pkgRoots.set(`${side}:${start}`, dir)
    return dir
  }

  private async language(lang: LangId): Promise<Language> {
    let p = this.languages.get(lang)
    if (!p) {
      p = this.deps.loadLanguage(lang)
      this.languages.set(lang, p)
      p.catch(() => this.languages.delete(lang))
    }
    return p
  }

  async source(side: Side, path: string): Promise<string | null> {
    const tree = await this.loadTree(side)
    const sha = tree.files.get(path)
    if (!sha) return null
    return this.blob(sha)
  }

  private async blob(sha: string): Promise<string> {
    const hit = this.sources.get(sha)
    if (hit !== undefined) {
      this.sources.delete(sha)
      this.sources.set(sha, hit)
      return hit
    }
    let text = await this.deps.store.get<string>('blob', sha)
    if (text === undefined) {
      text = await this.deps.fetchText(`/repos/${this.owner}/${this.repo}/git/blobs/${sha}`, 'application/vnd.github.raw+json')
      await this.deps.store.put('blob', sha, text)
    }
    this.sources.set(sha, text)
    if (this.sources.size > 96) this.sources.delete(this.sources.keys().next().value!)
    return text
  }

  private async parse(side: Side, path: string): Promise<ParsedEntry | null> {
    const lang = langForPath(path)
    if (!lang) return null
    const tree = await this.loadTree(side)
    const entry = tree.blobs.get(path)
    if (!entry) return null
    const hit = this.parsed.get(entry.sha)
    if (hit) return hit
    const [source, language] = await Promise.all([this.blob(entry.sha), this.language(lang)])
    const again = this.parsed.get(entry.sha)
    if (again) return again
    this.parser ??= new Parser()
    this.parser.setLanguage(language)
    const t = this.parser.parse(source)
    if (!t) return null
    const p: ParsedEntry = { tree: t, root: t.rootNode, source, lang }
    this.parsed.set(entry.sha, p)
    return p
  }

  private busy = 0

  private trimParsed() {
    if (this.busy) return
    while (this.parsed.size > 24) {
      const k = this.parsed.keys().next().value!
      this.parsed.get(k)?.tree.delete()
      this.parsed.delete(k)
    }
  }

  private async analysisFor(side: Side, path: string): Promise<Analysis | null> {
    const s = this.sides[side]
    const done = s.analyzed.get(path)
    if (done) return done
    const pending = s.pending.get(path)
    if (pending) return pending
    const p = (async () => {
      const tree = await this.loadTree(side)
      const entry = tree.blobs.get(path)
      const lang = langForPath(path)
      if (!entry || !lang) return null
      let a = this.bySha.get(entry.sha) ?? (await this.deps.store.get<Analysis>('analysis', `${ENGINE_VERSION}:${entry.sha}`))
      if (!a || a.v !== ENGINE_VERSION) {
        const cached = this.parsed.get(entry.sha)
        const [source, language] = await Promise.all([this.blob(entry.sha), this.language(lang)])
        let tree: Tree | null = null
        if (!cached) {
          this.parser ??= new Parser()
          this.parser.setLanguage(language)
          tree = this.parser.parse(source)
          if (!tree) return null
        }
        const root = cached?.root ?? tree!.rootNode
        const mod = moduleFor(lang)
        try {
          a = { v: ENGINE_VERSION, lang, ...mod.analyze(root, path, lang), idents: collectIdents(root, mod.identTypes, mod.identName) }
        } finally {
          tree?.delete()
        }
        await this.deps.store.put('analysis', `${ENGINE_VERSION}:${entry.sha}`, a)
      }
      this.bySha.set(entry.sha, a)
      this.addToIndex(s, path, a)
      return a
    })()
    s.pending.set(path, p)
    try {
      return await p
    } finally {
      s.pending.delete(path)
    }
  }

  private addToIndex(s: SideState, path: string, a: Analysis) {
    if (s.analyzed.has(path)) return
    s.analyzed.set(path, a)
    for (const def of a.defs) {
      let list = s.byName.get(def.n)
      if (!list) s.byName.set(def.n, (list = []))
      list.push({ path, def })
    }
  }

  private host(side: Side): Host {
    const s = this.sides[side]
    return {
      side,
      exists: (p) => !!s.tree?.all.has(p),
      isIndexable: (p) => !!s.tree?.blobs.has(p),
      paths: () => [...(s.tree?.all ?? [])],
      analysis: (p) => this.analysisFor(side, p),
      parse: (p) => this.parse(side, p),
      lookup: async (name, from, accept) => {
        const fam = moduleFor(langForPath(from) ?? 'typescript').family
        const list = (s.byName.get(name) ?? []).filter((e) => {
          const l = langForPath(e.path)
          return !!l && moduleFor(l).family === fam && (!accept || accept(e))
        })
        const dir = dirname(from)
        const root = this.pkgRoot(side, from)
        const score = (e: IndexEntry) => {
          if (e.path === from) return 0
          if (dirname(e.path) === dir) return 1
          if (this.pkgRoot(side, e.path) === root) return 2
          return 10 - Math.min(sharedPrefixDepth(from, e.path), 7)
        }
        return list.sort((a, b) => score(a) - score(b) || a.path.localeCompare(b.path) || a.def.l - b.def.l)
      },
    }
  }

  providerHost(): ProviderHost {
    return {
      side: (side) => ({
        exists: (p) => !!this.sides[side].tree?.all.has(p),
        paths: () => [...(this.sides[side].tree?.all ?? [])],
        source: (p) => this.source(side, p),
        analysis: (p) => this.analysisFor(side, p),
        parse: (p) => this.parse(side, p),
      }),
      status: (st) => this.deps.onEngine?.(st),
    }
  }

  private async snippet(side: Side, t: Target): Promise<Loc> {
    const src = t.kind === 'file' ? null : await this.source(side, t.path).catch(() => null)
    const lines: string[] = []
    if (src !== null) {
      const all = src.split('\n')
      for (let i = t.line; i < Math.min(all.length, t.line + 3); i++) {
        const l = all[i].replace(/\r$/, '')
        if (i > t.line && !l.trim()) break
        lines.push(l.length > 400 ? l.slice(0, 400) : l)
      }
    }
    return {
      side,
      path: t.path,
      line: t.line + 1,
      column: t.col,
      endColumn: t.endCol,
      name: t.name,
      kind: t.kind,
      container: t.container,
      snippet: { start: t.line + 1, lines },
    }
  }

  private nodeAt(root: Node, source: string, tap: TapRequest, mod: LangModule): Node | null {
    const row = tap.line - 1
    const lines = source.split('\n')
    const text = (lines[row] ?? '').replace(/\r$/, '')
    let col = tap.column
    if (tap.word && text.slice(col, col + tap.word.length) !== tap.word) {
      let best = -1
      for (let i = text.indexOf(tap.word); i >= 0; i = text.indexOf(tap.word, i + 1)) {
        if (best < 0 || Math.abs(i - tap.column) < Math.abs(best - tap.column)) best = i
        if (i <= tap.column && tap.column <= i + tap.word.length) {
          best = i
          break
        }
      }
      if (best >= 0) col = best
    }
    const point = { row, column: col }
    let n = root.descendantForPosition(point)
    if (!n) return null
    if (!mod.identTypes.has(n.type)) {
      const named = root.namedDescendantForPosition(point)
      if (named && (mod.identTypes.has(named.type) || named.childCount === 0)) n = named
    }
    return n
  }

  async resolve(tap: TapRequest): Promise<Resolution> {
    this.trimParsed()
    this.busy++
    try {
      return await this.resolveInner(tap)
    } finally {
      this.busy--
    }
  }

  private async resolveInner(tap: TapRequest): Promise<Resolution> {
    const lang = langForPath(tap.path)
    if (!lang) throw new Error('Unsupported language')
    for (const p of this.providers) {
      if (!p.handles(lang)) continue
      const r = await p.definition(tap, lang)
      if (r) return r
    }
    const side = tap.side
    const s = this.sides[side]
    if (!s.treePromise) this.warm(side)
    await this.loadTree(side)
    const mod = moduleFor(lang)
    const parsed = await this.parse(side, tap.path)
    if (!parsed) throw new Error('File not available at this revision')
    await this.analysisFor(side, tap.path)
    this.crawl(side)
    const node = this.nodeAt(parsed.root, parsed.source, tap, mod)
    const analysis = await this.analysisFor(side, tap.path)
    const base = { name: tap.word, lang, target: { name: tap.word, side, lang, at: { path: tap.path, line: tap.line, column: tap.column } } }
    if (!node || !analysis) return { ...base, precise: false, via: null, definitions: [], candidates: [], partial: !s.finished }
    const ctx: Ctx = { side, path: tap.path, lang, root: parsed.root, node, name: node.childCount === 0 && node.text ? node.text : tap.word, analysis, host: this.host(side) }
    if (ctx.name.length > 120 || /\s/.test(ctx.name.trim())) ctx.name = tap.word
    let r = await mod.resolve(ctx)
    if (!r.defs.length && !r.candidates.length && !s.finished && s.full) {
      await Promise.race([this.whenIdle(side), new Promise((res) => setTimeout(res, 2500))])
      r = await mod.resolve(ctx)
    }
    const name = r.name ?? ctx.name
    const definitions = await Promise.all(r.defs.map((t) => this.snippet(side, t)))
    const cands = await Promise.all(r.candidates.slice(0, 30).map((t) => this.snippet(side, t)))
    const target: RefTarget = { name: definitions[0]?.kind === 'file' ? ctx.name : name, side, lang, at: { path: tap.path, line: tap.line, column: tap.column } }
    if (r.local) target.local = { path: r.local.path, line: r.local.line + 1, column: r.local.col }
    return {
      name,
      kind: r.kind ?? definitions[0]?.kind ?? cands[0]?.kind,
      lang,
      precise: definitions.length > 0,
      via: r.via,
      definitions,
      candidates: cands,
      partial: !s.finished && (r.via === 'index' || !definitions.length),
      target,
    }
  }

  async references(target: RefTarget): Promise<References> {
    this.trimParsed()
    this.busy++
    try {
      return await this.referencesInner(target)
    } finally {
      this.busy--
    }
  }

  private async referencesInner(target: RefTarget): Promise<References> {
    for (const p of this.providers) {
      if (!p.handles(target.lang) || !p.references) continue
      const r = await p.references(target)
      if (r) return r
    }
    const side = target.side
    const s = this.sides[side]
    await this.loadTree(side)
    const family = moduleFor(target.lang).family
    const words = target.name.split(' ')
    const key = words[0]
    const groups: RefGroup[] = []
    let total = 0
    let truncated = false
    const MAX = 400
    const local = target.local
    const paths = local ? [local.path] : [...s.analyzed.keys()]
    const changed = new Set(this.changedPaths(side))
    paths.sort((a, b) => Number(changed.has(b)) - Number(changed.has(a)) || a.localeCompare(b))
    if (local) await this.analysisFor(side, local.path)
    for (const path of paths) {
      const a = s.analyzed.get(path)
      if (!a || moduleFor(a.lang).family !== family) continue
      const pos = a.idents[key]
      if (!pos?.length) continue
      const src = await this.source(side, path)
      if (src === null) continue
      const lines = src.split('\n')
      let parsed: ParsedEntry | null = null
      if (local) parsed = await this.parse(side, path)
      const hits: RefHit[] = []
      for (let i = 0; i < pos.length; i += 2) {
        const line = pos[i]
        const col = pos[i + 1]
        const text = (lines[line] ?? '').replace(/\r$/, '')
        if (words.length > 1 && !text.slice(col).startsWith(target.name)) continue
        const isDef = local ? line + 1 === local.line && col === local.column : a.defs.some((d) => d.l === line && d.c === col && d.n === words[words.length - 1])
        if (local && parsed && !isDef) {
          const n = parsed.root.descendantForPosition({ row: line, column: col })
          const b = n ? moduleFor(a.lang).localBinding(n) : null
          if (!b || b.startPosition.row + 1 !== local.line || b.startPosition.column !== local.column) continue
        }
        if (total >= MAX) {
          truncated = true
          break
        }
        total++
        hits.push({ line: line + 1, column: col, endColumn: col + target.name.length, text: text.length > 300 ? text.slice(0, 300) : text, isDefinition: isDef })
      }
      if (hits.length) groups.push({ path, hits })
      if (truncated) break
    }
    return { groups, total, truncated, partial: !local && !s.finished }
  }

  async peek(side: Side, path: string, line: number, before: number, after: number): Promise<PeekResult> {
    for (const p of this.providers) {
      const r = await p.peek?.(side, path, line, before, after).catch(() => null)
      if (r) return r
    }
    await this.loadTree(side)
    const src = await this.source(side, path)
    if (src === null) throw new Error('File not available')
    const lines = src.split('\n').map((l) => l.replace(/\r$/, ''))
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
    const start = Math.max(1, line - before)
    const end = Math.min(lines.length, line + after)
    return { path, side, lang: langForPath(path), start, lines: lines.slice(start - 1, end), total: lines.length }
  }
}
