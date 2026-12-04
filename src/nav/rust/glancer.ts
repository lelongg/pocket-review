import type { NavProvider, ProviderHost } from '../engine/provider.ts'
import { lspBase, lspCached } from '../lsp/index.ts'
import { GLANCER_BUNDLES, glancerProblems, startGlancerWasm, type GlancerConnection } from './wasm/client.ts'
import { statusReporter, type StatusReporter } from '../engine/status.ts'
import { planWorkspace } from './cargo.ts'
import type { ChangedFile, InitParams, WarmMode, LangId, Loc, PeekResult, RefGroup, RefTarget, References, Resolution, Side, SymbolKind, TapRequest } from '../protocol.ts'

export interface GlancerDeps {
  host: ProviderHost
  log?(msg: string): void
  archive?(owner: string, repo: string, sha: string, keep: (path: string) => boolean, onBytes: (n: number) => void): Promise<Map<string, string>>
}

interface Session {
  key: string
  root: string
  conn: GlancerConnection
  ready: Promise<boolean>
  isReady: boolean
  opened: Set<string>
}

type LspPosition = { line: number; character: number }
type LspRange = { start: LspPosition; end: LspPosition }
type LspLocation = { uri: string; range: LspRange } | { targetUri: string; targetSelectionRange: LspRange; targetRange: LspRange }

const WORK = '/rg/work/'
const SYSROOT = '/sysroot/lib/rustlib/src/rust/library/'
const DEPS = '/rg/deps/'
const INDEX_CACHE = 'rust-project-index-wasm'
const CRATE_CACHE = 'crates'
const FIRST_WAIT_MS = 1500
const READY_TIMEOUT_MS = 300000
const MAX_SOURCES = 4000
const ARCHIVE_ABOVE = 150

export function sourceBudget(deviceMemory: number | undefined): number {
  const gb = deviceMemory ?? 4
  return (gb >= 8 ? 96 : gb >= 4 ? 48 : 24) * 1048576
}

export function guestToPath(guest: string, root = ''): string {
  if (guest.startsWith(WORK)) return (root ? root + '/' : '') + guest.slice(WORK.length)
  if (guest.startsWith(SYSROOT)) return '@std/' + guest.slice(SYSROOT.length)
  if (guest.startsWith(DEPS)) return '@crates/' + guest.slice(DEPS.length)
  return '@guest' + guest
}

export function pathToGuest(path: string, root = ''): string {
  if (path.startsWith('@std/')) return SYSROOT + path.slice(5)
  if (path.startsWith('@crates/')) return DEPS + path.slice(8)
  if (path.startsWith('@guest/')) return path.slice(6)
  return WORK + (root && path.startsWith(root + '/') ? path.slice(root.length + 1) : path)
}

async function gzip(data: Uint8Array): Promise<ArrayBuffer> {
  return new Response(new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
}

async function openCache(name: string): Promise<Cache | null> {
  try {
    return await caches.open(name)
  } catch {
    return null
  }
}

async function fetchCrate(name: string, version: string): Promise<Uint8Array> {
  const url = `https://static.crates.io/crates/${name}/${name}-${version}.crate`
  const cache = await openCache(CRATE_CACHE)
  const hit = await cache?.match(url)
  if (hit) return new Uint8Array(await hit.arrayBuffer())
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${name} ${version}: HTTP ${res.status}`)
  const data = new Uint8Array(await res.arrayBuffer())
  await cache?.put(url, new Response(data.slice() as BlobPart)).catch(() => undefined)
  return data
}

async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++])
    }),
  )
}

const isExternal = (path: string) => path.startsWith('@')

function uriToGuest(uri: string): string {
  return decodeURIComponent(uri.replace(/^file:\/\//, ''))
}

function guestUri(guest: string): string {
  return 'file://' + guest.split('/').map(encodeURIComponent).join('/')
}

const DECL_KIND: Record<string, SymbolKind> = {
  fn: 'function',
  struct: 'struct',
  enum: 'enum',
  union: 'struct',
  trait: 'trait',
  type: 'type',
  const: 'const',
  static: 'static',
  mod: 'module',
  'macro_rules!': 'macro',
  crate: 'module',
}

function kindFromLine(text: string, col: number, name: string): SymbolKind {
  const before = text.slice(0, col)
  const decl = /(fn|struct|enum|union|trait|type|const|static|mod|macro_rules!|crate)\s+$/.exec(before)
  if (decl) return decl[1] === 'fn' && /^\s/.test(text) ? 'method' : DECL_KIND[decl[1]]
  if (/\b(let|mut|ref)\s+$/.test(before) || /\|\s*$/.test(before)) return 'variable'
  const after = text.slice(col + name.length)
  if (/^\s*:(?!:)/.test(after)) return /^\s*(pub(\([^)]*\))?\s+)?$/.test(before) ? 'field' : 'parameter'
  if (/^[A-Z]/.test(name)) return 'variant'
  return 'variable'
}

function hoverText(h: unknown): { path?: string; signature: string; docs?: string } | undefined {
  const c = (h as { contents?: unknown } | null)?.contents
  let md = ''
  if (typeof c === 'string') md = c
  else if (Array.isArray(c)) md = c.map((x) => (typeof x === 'string' ? x : (x as { value: string }).value)).join('\n\n')
  else if (c && typeof c === 'object') md = (c as { value: string }).value ?? ''
  if (!md.trim()) return undefined
  const fence = /```\w*\n([\s\S]*?)```/.exec(md)
  if (!fence) return { signature: md.trim().split('\n')[0], docs: md.trim().split('\n').slice(1).join('\n').trim() || undefined }
  const decl = fence[1].trim()
  const split = /^([\w:<>]+(?:::[\w<>]+)+)\n\n([\s\S]+)$/.exec(decl)
  const docs = (md.slice(0, fence.index) + md.slice(fence.index + fence[0].length)).replace(/^\s*---\s*$/gm, '').trim()
  return { path: split?.[1], signature: split ? split[2].trim() : decl, docs: docs || undefined }
}

export class GlancerProvider implements NavProvider {
  id = 'rust-glancer'
  private deps: GlancerDeps
  private owner = ''
  private repo = ''
  private headSha = ''
  private changed: ChangedFile[] = []
  private session: Promise<Session | null> | null = null
  private sessionKey = ''
  private current: Session | null = null
  private disabled = new Set<string>()
  private excluded: string[] = []
  private texts = new Map<string, string>()
  private warmKey = ''
  private warming = false
  private status: StatusReporter

  constructor(deps: GlancerDeps) {
    this.deps = deps
    this.status = statusReporter(deps.host, this.id, 'Rust Glancer', ['rust'])
  }

  handles(lang: LangId): boolean {
    return lang === 'rust'
  }

  init(p: InitParams) {
    this.changed = p.changed
    if (p.owner === this.owner && p.repo === this.repo && p.headSha === this.headSha) return
    this.owner = p.owner
    this.repo = p.repo
    this.headSha = p.headSha
    this.texts.clear()
    this.excluded = []
    const old = this.session
    this.session = null
    this.sessionKey = ''
    this.current = null
    void old?.then((s) => s?.conn.dispose())
  }

  setChanged(changed: ChangedFile[]) {
    this.changed = changed
  }

  warm(mode: WarmMode, changed: ChangedFile[]) {
    this.changed = changed
    const first = changed.find((f) => f.status !== 'removed' && f.filename.endsWith('.rs'))
    const key = `${this.owner}/${this.repo}@${this.headSha}`
    if (!first || !this.headSha || this.warming || this.warmKey === key || this.session) return
    this.warming = true
    void (async () => {
      if (glancerProblems().length) return
      if (mode === 'cached') {
        const root = this.rootFor(await this.waitForTree(), first.filename)
        if (root === null) return
        const index = await (await openCache(INDEX_CACHE))?.match(this.indexKey(root))
        if (!index || !(await lspCached(GLANCER_BUNDLES))) return
      }
      if (`${this.owner}/${this.repo}@${this.headSha}` !== key || this.session) return
      this.warmKey = key
      this.log(`warming for ${first.filename} (${mode})`)
      await this.ensure(first.filename)
    })()
      .catch(() => undefined)
      .finally(() => (this.warming = false))
  }

  private log(msg: string) {
    this.deps.log?.(`[rust-glancer] ${msg}`)
  }

  private async waitForTree(): Promise<string[]> {
    const side = this.deps.host.side('RIGHT')
    for (let i = 0; i < 120; i++) {
      const paths = side.paths()
      if (paths.length) return paths
      await new Promise((r) => setTimeout(r, 250))
    }
    return []
  }

  private rootFor(paths: string[], file: string): string | null {
    const set = new Set(paths)
    const parts = file.split('/')
    for (let i = 0; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/')
      if (set.has(dir ? `${dir}/Cargo.toml` : 'Cargo.toml')) return dir
    }
    return null
  }

  private indexKey(root: string) {
    return `https://pocket-review.invalid/${INDEX_CACHE}/${this.owner}/${this.repo}/${root || '.'}`
  }

  private async saveIndex(session: Session) {
    if (this.current !== session) return
    try {
      const tar = await session.conn.pack()
      if (!tar || tar.length < 1024) return
      const cache = await openCache(INDEX_CACHE)
      if (!cache) return
      const keys = (await cache.keys()).filter((k) => !k.url.includes('?duration='))
      const key = this.indexKey(session.root)
      for (const k of keys.filter((k) => k.url !== key).slice(0, Math.max(0, keys.length - 4))) {
        await cache.delete(k)
        for (const d of ['warm', 'cold']) await cache.delete(`${k.url}?duration=${d}`)
      }
      await cache.put(key, new Response(await gzip(tar)))
    } catch (e) {
      this.log(`index not saved: ${e instanceof Error ? e.message : e}`)
    }
  }

  private async loadDuration(key: string): Promise<number | undefined> {
    const hit = await (await openCache(INDEX_CACHE))?.match(key).catch(() => undefined)
    const ms = hit ? Number(await hit.text()) : NaN
    return Number.isFinite(ms) && ms > 0 ? ms : undefined
  }

  private async saveDuration(key: string, ms: number) {
    await (await openCache(INDEX_CACHE))?.put(key, new Response(String(ms))).catch(() => undefined)
  }

  private async prepare(root: string, paths: string[], file: string, t0: number): Promise<Record<string, Uint8Array>> {
    const encoder = new TextEncoder()
    const side = this.deps.host.side('RIGHT')
    const prefix = root ? root + '/' : ''
    const wanted = (p: string) =>
      p.startsWith(prefix) && (p.endsWith('.rs') || p.endsWith('/Cargo.toml') || p === prefix + 'Cargo.toml' || p === prefix + 'Cargo.lock') && !/(^|\/)target\//.test(p.slice(prefix.length))
    const sources = paths.filter((p) => wanted(p) && !p.endsWith('Cargo.lock'))
    let files: Map<string, string> | null = null
    if (sources.length > ARCHIVE_ABOVE && this.deps.archive) {
      this.status.note('starting', 'downloading the repository')
      files = await this.deps
        .archive(this.owner, this.repo, this.headSha, wanted, (n) => this.status.note('starting', `downloading the repository, ${(n / 1048576).toFixed(0)} MB`))
        .catch((e) => {
          this.log(`archive unavailable: ${e instanceof Error ? e.message : e}`)
          return null
        })
      if (files) this.log(`archive: ${files.size} files in ${Date.now() - t0} ms`)
    }
    const read = (p: string) => (files?.has(p) ? Promise.resolve(files.get(p)!) : side.source(p).catch(() => null))
    this.status.note('starting', 'reading the workspace')
    const crates = new Map<string, Promise<Uint8Array>>()
    const crate = (name: string, version: string) => {
      const k = `${name}@${version}`
      let hit = crates.get(k)
      if (!hit) crates.set(k, (hit = fetchCrate(name, version)))
      return hit
    }
    const plan = async (focus: string[]) => {
      const p = await planWorkspace({ root, paths, read, fetchCrate: crate, focus, onCrates: (done, total) => this.status.note('starting', `downloading crates ${done}/${total}`) })
      const dirs = p.memberDirs.map((m) => ({ prefix: m.dir ? m.dir + '/' : '', included: m.included })).sort((a, b) => b.prefix.length - a.prefix.length)
      let bytes = 0
      for (const [path, d] of Object.entries(p.writes)) if (path.endsWith('.rs')) bytes += typeof d === 'string' ? d.length : d.byteLength
      for (const path of sources) if (path.endsWith('.rs') && (dirs.find((d) => path.startsWith(d.prefix))?.included ?? true)) bytes += files?.get(path)?.length ?? 8192
      return { plan: p, dirs, bytes }
    }
    const touched = this.changed.filter((f) => f.status !== 'removed' && f.filename.endsWith('.rs')).map((f) => f.filename)
    const budget = sourceBudget((navigator as { deviceMemory?: number }).deviceMemory)
    let chosen = await plan([file, ...touched])
    if (chosen.bytes > budget && chosen.plan.focused > 1) {
      const memberOf = (f: string) => chosen.dirs.find((d) => f.startsWith(d.prefix))?.prefix ?? ''
      const counts = new Map<string, string[]>()
      for (const f of touched) counts.set(memberOf(f), [...(counts.get(memberOf(f)) ?? []), f])
      counts.delete(memberOf(file))
      const ranked = [...counts.values()].sort((a, b) => b.length - a.length)
      const all = chosen
      let lo = 0
      let hi = ranked.length - 1
      let best = await plan([file])
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2)
        const attempt = await plan([file, ...ranked.slice(0, mid).flat()])
        if (attempt.bytes <= budget) {
          best = attempt
          lo = mid
        } else hi = mid - 1
      }
      this.log(`the ${all.plan.focused} members touched by the pull request need ${(all.bytes / 1048576).toFixed(0)} MB of sources, over the ${(budget / 1048576).toFixed(0)} MB budget: indexing ${best.plan.focused} of them (${(best.bytes / 1048576).toFixed(0)} MB), starting from ${file}`)
      chosen = best
    }
    const { plan: workspace, dirs } = chosen
    if (workspace.missing.length) this.log(`unavailable crates: ${workspace.missing.join(', ')}`)
    if (workspace.focused < workspace.members) this.log(`indexing ${workspace.focused} of ${workspace.members} workspace members, with their dependencies`)
    this.excluded = dirs.filter((d) => !d.included && d.prefix).map((d) => d.prefix)
    const metadata = workspace.metadata as { packages: { name: string; targets: { name: string; src_path: string }[] }[] }
    const roots = new Set(metadata.packages.flatMap((p) => p.targets.map((t) => t.src_path)).filter((p) => p.startsWith(WORK)).map((p) => prefix + p.slice(WORK.length)))
    const inMember = sources.filter((p) => dirs.find((d) => p.startsWith(d.prefix))?.included ?? true)
    const included = [...new Set([...inMember.filter((p) => roots.has(p)), ...inMember.filter((p) => !roots.has(p)).slice(0, MAX_SOURCES)])]
    if (inMember.length > MAX_SOURCES) this.log(`loading ${included.length} of ${inMember.length} source files`)
    const writes: Record<string, Uint8Array> = {}
    const own = (d: string | Uint8Array) => (typeof d === 'string' ? encoder.encode(d) : d.byteOffset === 0 && d.byteLength === d.buffer.byteLength ? d : d.slice())
    for (const [p, d] of Object.entries(workspace.writes)) writes[p] = own(d)
    let loaded = 0
    await pool(included, 8, async (p) => {
      const text = await read(p)
      if (text !== null) writes[WORK + p.slice(prefix.length)] = encoder.encode(text)
      if (++loaded % 20 === 0) this.status.note('starting', `loading included ${loaded}/${included.length}`)
    })
    for (const pkg of metadata.packages) {
      pkg.targets = pkg.targets.filter((t) => {
        const ok = !t.src_path.startsWith(WORK) || writes[t.src_path] !== undefined
        if (!ok) this.log(`skipping target ${pkg.name}::${t.name}: ${t.src_path} could not be read`)
        return ok
      })
    }
    writes['/rg/meta/cargo-metadata.json'] = encoder.encode(JSON.stringify(metadata))
    this.status.note('starting', 'starting the server')
    this.log(`workspace ready in ${Date.now() - t0} ms: ${included.length} files, ${Object.keys(workspace.writes).length} dependency files`)
    return writes
  }

  private async start(root: string, key: string, paths: string[], file: string): Promise<Session | null> {
    const problems = glancerProblems()
    if (problems.length) {
      this.disabled.add(key)
      this.status.set('failed', problems.join(', '))
      return null
    }
    const t0 = Date.now()
    this.status.set('starting')
    const writes = await this.prepare(root, paths, file, t0)
    if (this.sessionKey !== key) return null
    const cached = await (await openCache(INDEX_CACHE))?.match(this.indexKey(root))
    const conn = await startGlancerWasm({ base: lspBase(), writes, cached: cached ? await cached.arrayBuffer() : undefined }, {
      onProgress: (pr) => {
        if (this.sessionKey === key) this.status.progress(pr)
        if (pr.stage !== 'download') this.log(`${pr.stage} ${Date.now() - t0} ms`)
      },
      onNote: (text) => this.log(text),
    })
    let markReady!: (ok: boolean) => void
    const session: Session = { key, root, conn, ready: new Promise((r) => (markReady = r)), isReady: false, opened: new Set() }
    let phase = ''
    let percent: number | undefined
    let indexingSince = 0
    const durationKey = `${this.indexKey(root)}?duration=${cached ? 'warm' : 'cold'}`
    const previous = await this.loadDuration(durationKey)
    const clock = (ms: number) => {
      const secs = Math.round(ms / 1000)
      return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`
    }
    const showIndexing = () => {
      if (this.current !== session || session.isReady || !indexingSince) return
      const spent = Date.now() - indexingSince
      const estimate = percent === undefined && previous ? Math.min(95, Math.round((spent / previous) * 100)) : undefined
      const parts = [
        percent !== undefined ? `${percent}%` : estimate !== undefined ? `about ${estimate}%` : phase,
        previous ? `${clock(spent)} of about ${clock(previous)}` : clock(spent),
      ]
      this.status.note('indexing', parts.filter(Boolean).join(', '), percent ?? estimate)
    }
    const ticker = setInterval(showIndexing, 1000)
    const timer = setTimeout(() => markReady(false), READY_TIMEOUT_MS)
    let lastMessage = ''
    conn.onNotification((method, params) => {
      if (method === 'window/logMessage' || method === 'window/showMessage') {
        const m = params as { type?: number; message?: string }
        if (m?.message) this.log(`message ${m.type} ${m.message.slice(0, 400)}`)
        if (m?.message && (m.type ?? 4) <= 2) lastMessage = m.message.split('\n')[0].slice(0, 200)
        return
      }
      if (method === '$/progress') {
        const v = (params as { value?: { kind?: string; title?: string; message?: string; percentage?: number } })?.value
        if (v?.kind === 'begin') phase = v.message ?? v.title ?? phase
        else if (v?.kind === 'report' && v.message) phase = v.message
        if (typeof v?.percentage === 'number') percent = Math.round(v.percentage)
        indexingSince ||= Date.now()
        showIndexing()
        return
      }
      if (method !== 'rust-glancer/activeWorkspaceChanged') return
      const state = (params as { state?: string })?.state
      if (!state) return
      this.log(`workspace ${JSON.stringify(params).slice(0, 400)} ${Date.now() - t0} ms`)
      if (state !== 'ready') {
        if (/fail|error/i.test(state)) {
          clearInterval(ticker)
          const p = params as Record<string, unknown>
          const why = ['error', 'message', 'reason', 'detail'].map((k) => p[k]).find((v) => typeof v === 'string' && v) as string | undefined
          const rest = JSON.stringify(Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'state')))
          void conn
            .stderr()
            .catch(() => '')
            .then((err) => {
              const line = err.trim().split('\n').filter((l) => /error|fail|panic/i.test(l)).pop() ?? err.trim().split('\n').pop()
              if (line) this.log(`stderr tail ${err.slice(-1500)}`)
              const fallback = rest !== '{}' && rest !== JSON.stringify({ root: '/rg/work' }) ? `${state} ${rest.slice(0, 200)}` : state
              if (this.current === session) this.status.set('failed', why?.split('\n')[0].slice(0, 200) || lastMessage || line?.slice(0, 240) || fallback)
            })
          return
        }
        indexingSince ||= Date.now()
        showIndexing()
        return
      }
      if (session.isReady) return
      clearTimeout(timer)
      clearInterval(ticker)
      session.isReady = true
      markReady(true)
      if (this.current === session) this.status.set('ready')
      this.log(`ready ${Date.now() - t0} ms after start`)
      void conn.stderr().then((err) => err.split('\n').filter((l) => /^(indexed in|skipped|the saved index|files )/.test(l)).forEach((l) => this.log(l)))
      if (indexingSince) void this.saveDuration(durationKey, Date.now() - indexingSince)
      setTimeout(() => void this.saveIndex(session), 5000)
      setTimeout(() => void this.saveIndex(session), 180000)
    })
    void conn.exited.then((e) => {
      clearTimeout(timer)
      clearInterval(ticker)
      markReady(false)
      this.log(`exited ${e.code ?? ''} ${e.stderr.slice(-400)}`)
      if (this.current === session) {
        this.current = null
        this.session = null
        this.disabled.add(key)
        const last = e.stderr.trim().split('\n').pop()?.slice(0, 160)
        this.status.set('failed', `exited${e.code !== null ? ` with code ${e.code}` : ''}${last ? `: ${last}` : ''}`)
      }
    })
    const rootUri = guestUri('/rg/work')
    await conn.request('initialize', {
      processId: null,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: 'work' }],
      capabilities: {
        window: { workDoneProgress: true },
        textDocument: { hover: { contentFormat: ['markdown', 'plaintext'] }, definition: { linkSupport: true } },
      },
    })
    conn.notify('initialized', {})
    if (this.sessionKey !== key) {
      conn.dispose()
      return null
    }
    this.current = session
    if (session.isReady) this.status.set('ready')
    else {
      indexingSince ||= Date.now()
      showIndexing()
    }
    await this.open(session, file).catch(() => undefined)
    return session
  }

  private async ensure(file: string): Promise<Session | null> {
    if (!this.headSha || isExternal(file)) return this.session ?? null
    const paths = await this.waitForTree()
    const root = this.rootFor(paths, file)
    if (root === null) {
      this.status.set('failed', paths.length ? 'no Cargo.toml above this file' : 'repository tree not loaded')
      return null
    }
    const base = `${this.owner}/${this.repo}@${this.headSha}:${root}`
    const outside = this.excluded.filter((d) => file.startsWith(d)).sort((a, b) => b.length - a.length)[0]
    const key = outside ? `${base}#${outside}` : this.sessionKey === base || this.sessionKey.startsWith(base + '#') ? this.sessionKey : base
    if (this.disabled.has(key)) return null
    if (this.sessionKey !== key) {
      const old = this.session
      this.sessionKey = key
      this.current = null
      this.texts.clear()
      void old?.then((s) => s?.conn.dispose())
      this.session = this.start(root, key, paths, file).catch((e) => {
        this.log(`start failed: ${e instanceof Error ? e.message : e}`)
        this.disabled.add(key)
        if (this.sessionKey === key) this.status.set('failed', e instanceof Error ? e.message : String(e))
        if (this.sessionKey === key) this.session = null
        return null
      })
    }
    return this.session
  }

  private async readySession(file: string, waitMs: number): Promise<Session | null> {
    const pending = this.ensure(file)
    const s = await Promise.race([pending, new Promise<null>((r) => setTimeout(() => r(null), waitMs))])
    if (!s) return null
    if (s.isReady) return s
    const ok = await Promise.race([s.ready, new Promise<boolean>((r) => setTimeout(() => r(false), waitMs))])
    return ok ? s : null
  }

  private async text(path: string): Promise<string | null> {
    const hit = this.texts.get(path)
    if (hit !== undefined) return hit
    let text: string | null = null
    if (isExternal(path)) {
      const s = this.current
      const bytes = s ? await s.conn.readFile(pathToGuest(path, s.root)) : null
      text = bytes ? new TextDecoder().decode(bytes) : null
    } else {
      text = await this.deps.host.side('RIGHT').source(path).catch(() => null)
    }
    if (text !== null) {
      if (this.texts.size > 200) this.texts.clear()
      this.texts.set(path, text)
    }
    return text
  }

  private async open(s: Session, path: string): Promise<string> {
    const guest = pathToGuest(path, s.root)
    const uri = guestUri(guest)
    if (!s.opened.has(uri)) {
      const text = await this.text(path)
      if (text === null) throw new Error('File not available')
      s.opened.add(uri)
      s.conn.notify('textDocument/didOpen', { textDocument: { uri, languageId: 'rust', version: 1, text } })
    }
    return uri
  }

  private async toLoc(loc: LspLocation, name: string): Promise<Loc> {
    const uri = 'targetUri' in loc ? loc.targetUri : loc.uri
    const range = 'targetUri' in loc ? loc.targetSelectionRange : loc.range
    const path = guestToPath(uriToGuest(uri), this.current?.root ?? '')
    const text = await this.text(path)
    const all = text?.split('\n') ?? []
    const line = range.start.line
    const lines: string[] = []
    for (let i = line; i < Math.min(all.length, line + 3); i++) {
      const l = all[i].replace(/\r$/, '')
      if (i > line && !l.trim()) break
      lines.push(l.length > 400 ? l.slice(0, 400) : l)
    }
    const first = (all[line] ?? '').replace(/\r$/, '')
    const word = first.slice(range.start.character, range.end.line === line ? range.end.character : undefined) || name
    return {
      side: 'RIGHT',
      path,
      line: line + 1,
      column: range.start.character,
      endColumn: range.end.line === line ? range.end.character : range.start.character + word.length,
      name: word,
      kind: kindFromLine(first, range.start.character, word),
      snippet: { start: line + 1, lines },
    }
  }

  async definition(tap: TapRequest, lang: LangId): Promise<Resolution | null> {
    if (tap.side !== 'RIGHT' || !this.headSha) return null
    const s = await this.readySession(tap.path, this.current?.isReady ? 0 : FIRST_WAIT_MS)
    if (!s) return null
    try {
      const uri = await this.open(s, tap.path)
      const position = { line: tap.line - 1, character: tap.column }
      const params = { textDocument: { uri }, position }
      const [defs, hover] = await Promise.all([
        s.conn.request<LspLocation | LspLocation[] | null>('textDocument/definition', params, { timeoutMs: 15000 }),
        s.conn.request<unknown>('textDocument/hover', params, { timeoutMs: 4000 }).catch(() => null),
      ])
      const list = defs ? (Array.isArray(defs) ? defs : [defs]) : []
      if (!list.length) return null
      const definitions = await Promise.all(list.slice(0, 20).map((d) => this.toLoc(d, tap.word)))
      const name = definitions[0]?.name || tap.word
      const target: RefTarget = { name, side: 'RIGHT', lang, at: { path: tap.path, line: tap.line, column: tap.column } }
      return {
        name,
        kind: definitions[0]?.kind,
        lang,
        precise: true,
        via: 'lsp',
        definitions,
        candidates: [],
        partial: false,
        target,
        hover: hoverText(hover),
      }
    } catch (e) {
      this.log(`definition failed: ${e instanceof Error ? e.message : e}`)
      return null
    }
  }

  async references(target: RefTarget): Promise<References | null> {
    if (target.side !== 'RIGHT' || !target.at || target.lang !== 'rust') return null
    const s = this.current?.isReady ? this.current : null
    if (!s) return null
    try {
      const uri = await this.open(s, target.at.path)
      const refs = await s.conn.request<{ uri: string; range: LspRange }[] | null>(
        'textDocument/references',
        { textDocument: { uri }, position: { line: target.at.line - 1, character: target.at.column }, context: { includeDeclaration: true } },
        { timeoutMs: 30000 },
      )
      if (!refs) return null
      const MAX = 400
      const byPath = new Map<string, { uri: string; range: LspRange }[]>()
      for (const r of refs.slice(0, MAX)) {
        const path = guestToPath(uriToGuest(r.uri), s.root)
        const list = byPath.get(path) ?? []
        list.push(r)
        byPath.set(path, list)
      }
      const changed = new Set(this.changed.map((f) => f.filename))
      const paths = [...byPath.keys()].sort((a, b) => Number(isExternal(a)) - Number(isExternal(b)) || Number(changed.has(b)) - Number(changed.has(a)) || a.localeCompare(b))
      const groups: RefGroup[] = []
      for (const path of paths) {
        const text = await this.text(path)
        const lines = text?.split('\n') ?? []
        const hits = byPath
          .get(path)!
          .sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character)
          .map((r) => {
            const l = (lines[r.range.start.line] ?? '').replace(/\r$/, '')
            return {
              line: r.range.start.line + 1,
              column: r.range.start.character,
              endColumn: r.range.end.line === r.range.start.line ? r.range.end.character : r.range.start.character + target.name.length,
              text: l.length > 300 ? l.slice(0, 300) : l,
              isDefinition: false,
            }
          })
        groups.push({ path, hits })
      }
      return { groups, total: Math.min(refs.length, MAX), truncated: refs.length > MAX, partial: false }
    } catch (e) {
      this.log(`references failed: ${e instanceof Error ? e.message : e}`)
      return null
    }
  }

  async peek(side: Side, path: string, line: number, before: number, after: number): Promise<PeekResult | null> {
    if (!isExternal(path)) return null
    const text = await this.text(path)
    if (text === null) throw new Error('File not available')
    const lines = text.split('\n').map((l) => l.replace(/\r$/, ''))
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
    const start = Math.max(1, line - before)
    const end = Math.min(lines.length, line + after)
    return { path, side, lang: 'rust', start, lines: lines.slice(start - 1, end), total: lines.length }
  }
}
