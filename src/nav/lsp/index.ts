import { bundlesCached } from './bundles'
import type { HostEvent, HostRequest, LspConnection, LspExit, LspProgress, LspServerSpec } from './types'

export type { BundleRef, LspConnection, LspExit, LspProgress, LspServerSpec } from './types'

type Ask = HostRequest extends infer R ? (R extends { rid: number } ? Omit<R, 'rid'> : never) : never

type Rpc = { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { message: string; code?: number; data?: unknown } }

class Host {
  private worker = new Worker(new URL('./host.worker.ts', import.meta.url), { type: 'module', name: 'lsp-host' })
  private seq = 0
  private replies = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private sessions = new Map<number, (e: HostEvent) => void>()

  constructor() {
    this.worker.onmessage = (e: MessageEvent<HostEvent>) => {
      const ev = e.data
      if (ev.t === 'reply') {
        const r = this.replies.get(ev.rid)
        this.replies.delete(ev.rid)
        if (ev.ok) r?.resolve(ev.result)
        else r?.reject(new Error(ev.error ?? 'Language server host error'))
        return
      }
      this.sessions.get(ev.sid)?.(ev)
    }
    this.worker.onerror = (e) => {
      const err = new Error(e.message || 'Language server host crashed')
      for (const r of this.replies.values()) r.reject(err)
      this.replies.clear()
      for (const s of this.sessions.values()) s({ t: 'failed', sid: -1, error: err.message })
    }
  }

  ask<T>(req: Ask, transfer: Transferable[] = []): Promise<T> {
    const rid = ++this.seq
    return new Promise<T>((resolve, reject) => {
      this.replies.set(rid, { resolve: resolve as (v: unknown) => void, reject })
      this.worker.postMessage({ ...req, rid }, transfer)
    })
  }

  session(handler: (e: HostEvent) => void): number {
    const sid = ++this.seq
    this.sessions.set(sid, handler)
    return sid
  }

  end(sid: number) {
    this.sessions.delete(sid)
  }

  send(req: HostRequest, transfer: Transferable[] = []) {
    this.worker.postMessage(req, transfer)
  }
}

let host: Host | null = null
const getHost = () => (host ??= new Host())

let problems: Promise<string[]> | null = null

export function lspProblems(): Promise<string[]> {
  if (typeof WebAssembly === 'undefined' || !('Suspending' in WebAssembly)) return Promise.resolve(['this browser lacks WebAssembly JSPI'])
  problems ??= getHost()
    .ask<string[]>({ t: 'support' })
    .catch((e: Error) => [e.message || 'language server host failed'])
  return problems
}

export function lspSupported(): Promise<boolean> {
  return lspProblems().then((p) => !p.length)
}

export function lspExec(cmd: string, args: string[]): Promise<{ stdout: Uint8Array; stderr: Uint8Array; exitCode: number | null }> {
  return getHost().ask({ t: 'exec', cmd, args })
}

export function lspPack(path: string): Promise<Uint8Array | null> {
  return getHost().ask({ t: 'pack', path })
}

export function lspBase(): string {
  const loc = self.location
  const i = loc.pathname.lastIndexOf('/assets/')
  const root = i >= 0 ? loc.pathname.slice(0, i + 1) : '/'
  return new URL(root + 'lsp/', loc.origin).href
}

export function lspCached(names: string[]): Promise<boolean> {
  return bundlesCached(lspBase(), names)
}

export function startLspServer(spec: LspServerSpec, opts: { onProgress?: (p: LspProgress) => void } = {}): Promise<LspConnection> {
  const h = getHost()
  let nextId = 0
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer?: ReturnType<typeof setTimeout> }>()
  const listeners = new Set<(method: string, params: unknown) => void>()
  const handlers = new Map<string, (params: unknown) => unknown>()
  let exitResolve!: (e: LspExit) => void
  const exited = new Promise<LspExit>((r) => (exitResolve = r))
  let ended = false

  const failAll = (err: Error) => {
    for (const p of pending.values()) {
      if (p.timer) clearTimeout(p.timer)
      p.reject(err)
    }
    pending.clear()
  }

  return new Promise<LspConnection>((resolve, reject) => {
    const sid = h.session((ev) => {
      switch (ev.t) {
        case 'progress':
          opts.onProgress?.(ev.progress)
          return
        case 'failed':
          ended = true
          h.end(sid)
          failAll(new Error(ev.error))
          exitResolve({ code: null, stderr: ev.error })
          reject(new Error(ev.error))
          return
        case 'started':
          opts.onProgress?.({ stage: 'ready' })
          resolve(conn)
          return
        case 'exit':
          ended = true
          h.end(sid)
          failAll(new Error(`Language server ${spec.id} exited${ev.exit.code !== null ? ` (${ev.exit.code})` : ''}`))
          exitResolve(ev.exit)
          return
        case 'msg': {
          const m = ev.msg as Rpc
          if (m.method !== undefined && m.id !== undefined) {
            const fn = handlers.get(m.method)
            Promise.resolve(fn ? fn(m.params) : null).then(
              (result) => h.send({ t: 'send', sid, msg: { jsonrpc: '2.0', id: m.id, result: result ?? null } }),
              (e) => h.send({ t: 'send', sid, msg: { jsonrpc: '2.0', id: m.id, error: { code: -32603, message: String(e) } } }),
            )
            return
          }
          if (m.method !== undefined) {
            for (const l of listeners) l(m.method, m.params)
            return
          }
          const p = typeof m.id === 'number' ? pending.get(m.id) : undefined
          if (!p) return
          pending.delete(m.id as number)
          if (p.timer) clearTimeout(p.timer)
          if (m.error) p.reject(Object.assign(new Error(m.error.message), { code: m.error.code, data: m.error.data }))
          else p.resolve(m.result)
          return
        }
      }
    })

    const conn: LspConnection = {
      request<T>(method: string, params: unknown, ropts: { timeoutMs?: number } = {}) {
        if (ended) return Promise.reject(new Error(`Language server ${spec.id} is not running`))
        const id = ++nextId
        return new Promise<T>((res, rej) => {
          const entry: { resolve: (v: unknown) => void; reject: (e: Error) => void; timer?: ReturnType<typeof setTimeout> } = {
            resolve: res as (v: unknown) => void,
            reject: rej,
          }
          if (ropts.timeoutMs) {
            entry.timer = setTimeout(() => {
              pending.delete(id)
              h.send({ t: 'send', sid, msg: { jsonrpc: '2.0', method: '$/cancelRequest', params: { id } } })
              rej(new Error(`${method} timed out`))
            }, ropts.timeoutMs)
          }
          pending.set(id, entry)
          h.send({ t: 'send', sid, msg: { jsonrpc: '2.0', id, method, params } })
        })
      },
      notify(method, params) {
        if (!ended) h.send({ t: 'send', sid, msg: { jsonrpc: '2.0', method, params } })
      },
      onNotification(fn) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
      onRequest(method, fn) {
        handlers.set(method, fn)
      },
      writeFile(path, data) {
        return h.ask<void>({ t: 'write', path, data })
      },
      readFile(path) {
        return h.ask<Uint8Array | null>({ t: 'read', path })
      },
      stderr() {
        return h.ask<string>({ t: 'stderr', sid })
      },
      exited,
      dispose() {
        if (ended) return
        ended = true
        h.send({ t: 'stop', sid })
        failAll(new Error(`Language server ${spec.id} stopped`))
      },
    }

    const transfer = (spec.archives ?? []).flatMap((a) => (a.data ? [a.data] : []))
    h.send({ t: 'start', sid, spec, base: lspBase() }, transfer)
  })
}
