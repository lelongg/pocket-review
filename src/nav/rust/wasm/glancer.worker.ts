import { Directory } from '@bjorn3/browser_wasi_shim'
import { fetchBundle } from '../../lsp/bundles.ts'
import { gunzip, packFiles, readTar } from '../../lsp/tar.ts'
import { child, instantiate, readFile, walk, writeFile, type GlancerInstance } from './runtime.ts'
import type { WorkerEvent, WorkerRequest } from './protocol.ts'

type Rpc = { id?: number | string; method?: string; params?: unknown }
type Range = { start: { line: number; character: number }; end: { line: number; character: number } }
type Location = { path: string; range: Range }
type HoverBlock = { path?: string | null; signature?: string | null; type?: string | null; docs?: string | null }

const SYSROOT_LIBRARY = '/sysroot/lib/rustlib/src/rust/library'
const post = (ev: WorkerEvent, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(ev, transfer)

const rg = new Directory(new Map())
const sysroot = new Directory(new Map())
const stderr: string[] = []
let glancer: GlancerInstance | null = null
let loaded = false

function log(line: string) {
  stderr.push(line)
  if (stderr.length > 400) stderr.splice(0, stderr.length - 400)
}

function untar(root: Directory, tar: Uint8Array, copy: boolean, strip = '') {
  for (const e of readTar(tar, '/')) {
    if (e.type !== 'file') continue
    const path = strip && e.path.startsWith(strip) ? e.path.slice(strip.length) : e.path
    writeFile(root, path, copy ? e.data.slice() : e.data)
  }
}

function mount(path: string): [Directory, string] | null {
  if (path.startsWith('/rg/')) return [rg, path.slice(4)]
  if (path.startsWith('/sysroot/')) return [sysroot, path.slice(9)]
  return null
}

const uri = (path: string) => 'file://' + path.split('/').map(encodeURIComponent).join('/')
const fromUri = (u: string) => decodeURIComponent(u.replace(/^file:\/\//, ''))

function hover(blocks: HoverBlock[]): string {
  return blocks
    .map((b) => {
      const parts: string[] = []
      const decl = b.path && b.signature ? `${b.path}\n\n${b.signature}` : (b.path ?? b.signature)
      if (decl) parts.push('```rust\n' + decl + '\n```')
      if (b.type) parts.push('```text\nType: ' + b.type + '\n```')
      if (b.docs) parts.push(b.docs)
      return parts.join('\n\n')
    })
    .filter(Boolean)
    .join('\n\n---\n\n')
}

function notify(method: string, params: unknown) {
  post({ t: 'msg', msg: { jsonrpc: '2.0', method, params } })
}

function index() {
  if (!glancer || loaded) return
  notify('$/progress', { token: 'rust-glancer/index', value: { kind: 'begin', title: 'Indexing', message: 'indexing the workspace' } })
  notify('rust-glancer/activeWorkspaceChanged', { state: 'indexing', root: '/rg/work' })
  const meta = readFile(rg, 'meta/cargo-metadata.json')
  const cfg = readFile(rg, 'meta/rustc-cfg.txt')
  if (!meta) {
    notify('rust-glancer/activeWorkspaceChanged', { state: 'failed', error: 'no cargo metadata' })
    return
  }
  const t0 = performance.now()
  try {
    const metadata = JSON.parse(new TextDecoder().decode(meta)) as { packages: { name: string; targets: { name: string; src_path: string }[] }[] }
    for (const pkg of metadata.packages) {
      pkg.targets = pkg.targets.filter((t) => {
        const m = mount(t.src_path)
        const ok = !!m && readFile(m[0], m[1]) !== null
        if (!ok) log(`skipping target ${pkg.name}::${t.name}: ${t.src_path} is missing`)
        return ok
      })
    }
    const files = [...walk(rg)].length
    post({ t: 'note', text: `indexing ${metadata.packages.filter((p) => !p.name.startsWith('pocket-review-pad-')).length} packages, ${files} files, ${(glancer.memoryBytes() / 1048576).toFixed(0)} MiB before indexing` })
    const result = glancer.call<{ stats: string }>({
      method: 'load',
      metadata,
      cfg: cfg ? new TextDecoder().decode(cfg) : '',
      sysroot: SYSROOT_LIBRARY,
      reuseCache: true,
    })
    loaded = true
    log(`indexed in ${Math.round(performance.now() - t0)} ms, ${(glancer.memoryBytes() / 1048576).toFixed(0)} MiB: ${result.stats}`)
    notify('$/progress', { token: 'rust-glancer/index', value: { kind: 'end' } })
    notify('rust-glancer/activeWorkspaceChanged', { state: 'ready', root: '/rg/work' })
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    const last = stderr.filter((l) => l.trim()).pop()
    const oom = /unreachable|memory|allocation/i.test(`${message} ${last ?? ''}`)
    const error = `${oom ? `ran out of memory at ${(glancer.memoryBytes() / 1048576).toFixed(0)} MiB` : message}${last && !oom ? `: ${last}` : ''}`
    log(`indexing failed: ${message} ${last ?? ''}`)
    notify('rust-glancer/activeWorkspaceChanged', { state: 'failed', error })
  }
}

function query(method: string, params: unknown): unknown {
  const p = params as { textDocument?: { uri: string }; position?: { line: number; character: number }; context?: { includeDeclaration?: boolean } }
  if (!p.textDocument || !p.position || !glancer || !loaded) return null
  const at = { path: fromUri(p.textDocument.uri), line: p.position.line, character: p.position.character }
  const toLsp = (locs: Location[] | null) => (locs ?? []).map((l) => ({ uri: uri(l.path), range: l.range }))
  switch (method) {
    case 'textDocument/definition':
      return toLsp(glancer.call<Location[] | null>({ method: 'definition', ...at }))
    case 'textDocument/references':
      return toLsp(glancer.call<Location[] | null>({ method: 'references', ...at, includeDeclaration: p.context?.includeDeclaration ?? true }))
    case 'textDocument/hover': {
      const h = glancer.call<{ blocks: HoverBlock[] } | null>({ method: 'hover', ...at })
      const value = h ? hover(h.blocks) : ''
      return value ? { contents: { kind: 'markdown', value } } : null
    }
  }
  return null
}

function onRpc(msg: Rpc) {
  if (msg.method === undefined) return
  if (msg.id === undefined) {
    if (msg.method === 'initialized') setTimeout(index, 0)
    return
  }
  const reply = (body: Record<string, unknown>) => post({ t: 'msg', msg: { jsonrpc: '2.0', id: msg.id, ...body } })
  try {
    if (msg.method === 'initialize') reply({ result: { capabilities: { definitionProvider: true, hoverProvider: true, referencesProvider: true }, serverInfo: { name: 'rust-glancer (wasm)' } } })
    else if (msg.method === 'shutdown') reply({ result: null })
    else reply({ result: query(msg.method, msg.params) })
  } catch (e) {
    reply({ error: { code: -32603, message: e instanceof Error ? e.message : String(e) } })
  }
}

async function start(req: Extract<WorkerRequest, { t: 'start' }>) {
  const fetchOne = (name: string) => fetchBundle(req.base, name, (loaded, total) => post({ t: 'progress', progress: { stage: 'download', name, loaded, total } }))
  const [engine, std, stdIndex] = await Promise.all(req.bundles.map(fetchOne))
  post({ t: 'progress', progress: { stage: 'unpack' } })
  let wasm: Uint8Array | null = null
  for (const e of readTar(await gunzip(engine), '/')) if (e.type === 'file' && e.path.endsWith('.wasm')) wasm = e.data
  if (!wasm) throw new Error('rust-glancer.wasm missing from its bundle')
  post({ t: 'note', text: 'unpacking the standard library' })
  untar(sysroot, await gunzip(std), false)
  post({ t: 'note', text: 'unpacking the standard library index' })
  untar(rg, await gunzip(stdIndex), true)
  if (req.cached) {
    post({ t: 'note', text: 'unpacking the saved project index' })
    untar(rg, await gunzip(req.cached), true)
  }
  post({ t: 'note', text: `loading ${Object.keys(req.writes).length} project and dependency files` })
  for (const [path, data] of Object.entries(req.writes)) {
    const m = mount(path)
    if (m) writeFile(m[0], m[1], data)
  }
  post({ t: 'progress', progress: { stage: 'boot' } })
  post({ t: 'note', text: 'compiling Rust Glancer' })
  const module = await WebAssembly.compile(wasm as BufferSource)
  glancer = await instantiate(module, { '/rg': rg, '/sysroot': sysroot }, log)
  post({ t: 'started' })
}

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const req = e.data
  switch (req.t) {
    case 'start':
      start(req).catch((err) => post({ t: 'failed', error: err instanceof Error ? err.message : String(err) }))
      return
    case 'lsp':
      onRpc(req.msg as Rpc)
      return
    case 'read': {
      const m = mount(req.path)
      const data = m ? readFile(m[0], m[1]) : null
      post({ t: 'reply', rid: req.rid, result: data ? data.slice() : null })
      return
    }
    case 'stderr':
      post({ t: 'reply', rid: req.rid, result: stderr.join('\n') })
      return
    case 'pack': {
      const target = child(rg, 'work/target', false)
      if (!(target instanceof Directory)) {
        post({ t: 'reply', rid: req.rid, result: null })
        return
      }
      const tar = packFiles((function* () {
        for (const [path, data] of walk(target, 'work/target')) yield [path, data] as [string, Uint8Array]
      })())
      post({ t: 'reply', rid: req.rid, result: tar }, [tar.buffer as ArrayBuffer])
      return
    }
  }
}
