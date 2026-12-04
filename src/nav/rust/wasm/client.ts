import type { LspConnection, LspExit, LspProgress } from '../../lsp/types.ts'
import type { WorkerEvent, WorkerRequest } from './protocol.ts'

export const GLANCER_BUNDLES = ['rust-glancer-wasm', 'rust-std', 'rust-std-index-wasm']

export interface GlancerConnection extends LspConnection {
  pack(): Promise<Uint8Array | null>
}

type Ask = WorkerRequest extends infer R ? (R extends { rid: number } ? Omit<R, 'rid'> : never) : never

type Rpc = { id?: number; method?: string; params?: unknown; result?: unknown; error?: { message: string; code?: number } }

export function glancerProblems(): string[] {
  if (typeof WebAssembly === 'undefined') return ['this browser lacks WebAssembly']
  if (typeof DecompressionStream === 'undefined') return ['this browser lacks DecompressionStream']
  return []
}

export function startGlancerWasm(
  opts: { base: string; writes: Record<string, string | Uint8Array>; cached?: ArrayBuffer },
  hooks: { onProgress?: (p: LspProgress) => void; onNote?: (text: string) => void } = {},
): Promise<GlancerConnection> {
  const worker = new Worker(new URL('./glancer.worker.ts', import.meta.url), { type: 'module', name: 'rust-glancer' })
  const send = (req: WorkerRequest, transfer: Transferable[] = []) => worker.postMessage(req, transfer)
  let seq = 0
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer?: ReturnType<typeof setTimeout> }>()
  const replies = new Map<number, (v: unknown) => void>()
  const listeners = new Set<(method: string, params: unknown) => void>()
  let ended = false
  let lastNote = ''
  let heard = false
  let exitResolve!: (e: LspExit) => void
  const exited = new Promise<LspExit>((r) => (exitResolve = r))
  const ask = <T>(req: Ask): Promise<T> => {
    if (ended) return Promise.reject(new Error('Rust Glancer is not running'))
    const rid = ++seq
    return new Promise<T>((resolve) => {
      replies.set(rid, resolve as (v: unknown) => void)
      send({ ...req, rid } as WorkerRequest)
    })
  }
  const end = (exit: LspExit) => {
    if (ended) return
    ended = true
    for (const p of pending.values()) {
      if (p.timer) clearTimeout(p.timer)
      p.reject(new Error(exit.stderr || 'Rust Glancer stopped'))
    }
    pending.clear()
    for (const r of replies.values()) r(null)
    replies.clear()
    worker.terminate()
    exitResolve(exit)
  }

  return new Promise<GlancerConnection>((resolve, reject) => {
    const conn: GlancerConnection = {
      request<T>(method: string, params: unknown, ropts: { timeoutMs?: number } = {}) {
        if (ended) return Promise.reject(new Error('Rust Glancer is not running'))
        const id = ++seq
        return new Promise<T>((res, rej) => {
          const entry: { resolve: (v: unknown) => void; reject: (e: Error) => void; timer?: ReturnType<typeof setTimeout> } = { resolve: res as (v: unknown) => void, reject: rej }
          if (ropts.timeoutMs) {
            entry.timer = setTimeout(() => {
              pending.delete(id)
              rej(new Error(`${method} timed out`))
            }, ropts.timeoutMs)
          }
          pending.set(id, entry)
          send({ t: 'lsp', msg: { jsonrpc: '2.0', id, method, params } })
        })
      },
      notify(method, params) {
        if (!ended) send({ t: 'lsp', msg: { jsonrpc: '2.0', method, params } })
      },
      onNotification(fn) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
      onRequest() {},
      async writeFile() {},
      readFile: (path) => ask<Uint8Array | null>({ t: 'read', path }),
      stderr: () => ask<string | null>({ t: 'stderr' }).then((s) => s ?? ''),
      pack: () => ask<Uint8Array | null>({ t: 'pack' }),
      exited,
      dispose() {
        end({ code: null, stderr: '' })
      },
    }

    worker.onmessage = (e: MessageEvent<WorkerEvent>) => {
      const ev = e.data
      heard = true
      switch (ev.t) {
        case 'progress':
          if (ev.progress.stage === 'download') lastNote = `downloading ${ev.progress.name}${ev.progress.loaded ? ` (${(ev.progress.loaded / 1048576).toFixed(0)}${ev.progress.total ? ` of ${(ev.progress.total / 1048576).toFixed(0)}` : ''} MB)` : ''}`
          hooks.onProgress?.(ev.progress)
          return
        case 'note':
          lastNote = ev.text
          hooks.onNote?.(ev.text)
          return
        case 'started':
          hooks.onProgress?.({ stage: 'ready' })
          resolve(conn)
          return
        case 'failed':
          end({ code: null, stderr: ev.error })
          reject(new Error(ev.error))
          return
        case 'reply': {
          const r = replies.get(ev.rid)
          replies.delete(ev.rid)
          r?.(ev.result)
          return
        }
        case 'msg': {
          const m = ev.msg as Rpc
          if (m.method !== undefined) {
            for (const l of listeners) l(m.method, m.params)
            return
          }
          const p = typeof m.id === 'number' ? pending.get(m.id) : undefined
          if (!p) return
          pending.delete(m.id as number)
          if (p.timer) clearTimeout(p.timer)
          if (m.error) p.reject(new Error(m.error.message))
          else p.resolve(m.result)
        }
      }
    }
    worker.onerror = (e) => {
      e.preventDefault()
      const error = e.message
        ? `${e.message}${lastNote ? ` while ${lastNote}` : ''}`
        : !heard
          ? 'its code could not be loaded, the app was probably updated in the meantime: reload the page'
          : `the browser stopped Rust Glancer while ${lastNote || 'starting'}, most likely out of memory`
      end({ code: null, stderr: error })
      reject(new Error(error))
    }
    const transfer = new Set<ArrayBuffer>()
    for (const d of Object.values(opts.writes)) if (typeof d !== 'string' && d.buffer instanceof ArrayBuffer && d.byteOffset === 0 && d.byteLength === d.buffer.byteLength) transfer.add(d.buffer)
    if (opts.cached) transfer.add(opts.cached)
    send({ t: 'start', base: opts.base, bundles: GLANCER_BUNDLES, writes: opts.writes, cached: opts.cached }, [...transfer])
  })
}
