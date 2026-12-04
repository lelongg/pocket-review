import { Language, Parser } from 'web-tree-sitter'
import runtimeUrl from 'web-tree-sitter/web-tree-sitter.wasm?url'
import { HttpError, NavEngine } from './engine/engine.ts'
import { idbStore } from './engine/store.ts'
import javascriptUrl from './grammars/tree-sitter-javascript.wasm?url'
import nixUrl from './grammars/tree-sitter-nix.wasm?url'
import nuUrl from './grammars/tree-sitter-nu.wasm?url'
import rustUrl from './grammars/tree-sitter-rust.wasm?url'
import tsxUrl from './grammars/tree-sitter-tsx.wasm?url'
import typescriptUrl from './grammars/tree-sitter-typescript.wasm?url'
import type { LangId, WorkerRequest, WorkerResponse } from './protocol.ts'
import { typescriptProvider } from './ts/provider.ts'
import { GlancerProvider } from './rust/glancer.ts'
import { extractTarGz } from './rust/archive.ts'
import { LspProvider } from './engine/lsp-provider.ts'
import { lspCached, lspSupported, startLspServer } from './lsp/index.ts'

const GRAMMARS: Record<LangId, string> = {
  typescript: typescriptUrl,
  tsx: tsxUrl,
  javascript: javascriptUrl,
  rust: rustUrl,
  nix: nixUrl,
  nu: nuUrl,
}

const API = 'https://api.github.com'

function appUrl(path: string): string {
  const loc = self.location
  const i = loc.pathname.lastIndexOf('/assets/')
  return new URL((i >= 0 ? loc.pathname.slice(0, i + 1) : '/') + path, loc.origin).href
}
let token: string | null = null
let ready: Promise<void> | null = null

const post = (msg: WorkerResponse) => (self as unknown as Worker).postMessage(msg)

async function request(path: string, accept: string): Promise<Response> {
  const res = await fetch(API + path, {
    headers: {
      Accept: accept,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
  if (!res.ok) {
    let message = res.statusText || `HTTP ${res.status}`
    try {
      message = (await res.json()).message ?? message
    } catch {
      void 0
    }
    throw new HttpError(res.status, message)
  }
  return res
}

const engine = new NavEngine({
  fetchJson: async (path) => (await request(path, 'application/vnd.github+json')).json(),
  fetchText: async (path, accept) => (await request(path, accept)).text(),
  store: idbStore(),
  loadLanguage: async (lang) => {
    ready ??= Parser.init({ locateFile: () => runtimeUrl })
    await ready
    return Language.load(GRAMMARS[lang])
  },
  onProgress: (progress) => post({ type: 'progress', progress }),
  onEngine: (status) => post({ type: 'engine', status }),
})

engine.use(typescriptProvider(engine.providerHost()))
engine.use(
  new GlancerProvider({
    host: engine.providerHost(),
    log: (msg) => console.debug(msg),
    archive: async (owner, repo, sha, keep, onBytes) => {
      const res = await fetch(appUrl(`api/tarball?repo=${encodeURIComponent(`${owner}/${repo}`)}&sha=${sha}`), {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      if (!res.ok || !res.body) throw new Error(`repository archive unavailable (HTTP ${res.status})`)
      return extractTarGz(res.body, keep, onBytes)
    },
  }),
)

engine.use(new LspProvider(engine.providerHost(), { supported: lspSupported, start: startLspServer, cached: lspCached }))

async function handle(req: WorkerRequest): Promise<unknown> {
  switch (req.type) {
    case 'init':
      token = req.params.token
      engine.init(req.params)
      return null
    case 'changed':
      engine.setChanged(req.changed)
      return null
    case 'resolve':
      return engine.resolve(req.tap)
    case 'references':
      return engine.references(req.target)
    case 'peek':
      return engine.peek(req.side, req.path, req.line, req.before, req.after)
    case 'crawl':
      engine.crawl(req.side)
      return engine.progress(req.side)
  }
}

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const req = e.data
  handle(req).then(
    (result) => post({ id: req.id, ok: true, result }),
    (err) => post({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) }),
  )
}
