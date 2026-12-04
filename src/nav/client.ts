import type {
  ChangedFile,
  EngineStatus,
  IndexProgress,
  InitParams,
  PeekResult,
  RefTarget,
  References,
  Resolution,
  Side,
  TapRequest,
  WorkerRequest,
  WorkerResponse,
} from './protocol'

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void }
type Body = WorkerRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never

export class NavClient {
  private worker: Worker
  private seq = 0
  private pending = new Map<number, Pending>()
  private listeners = new Set<() => void>()
  progress: Partial<Record<Side, IndexProgress>> = {}
  engines: Record<string, EngineStatus> = {}

  constructor() {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'code-nav' })
    this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const msg = e.data
      if ('type' in msg) {
        if (msg.type === 'engine') this.engines = { ...this.engines, [msg.status.id]: msg.status }
        else this.progress = { ...this.progress, [msg.progress.side]: msg.progress }
        for (const l of this.listeners) l()
        return
      }
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (msg.ok) p.resolve(msg.result)
      else p.reject(new Error(msg.error))
    }
    this.worker.onerror = (e) => {
      for (const p of this.pending.values()) p.reject(new Error(e.message || 'Navigation worker failed'))
      this.pending.clear()
    }
  }

  private call<T>(body: Body): Promise<T> {
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.worker.postMessage({ ...body, id } as WorkerRequest)
    })
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private initKey = ''

  init(params: InitParams) {
    this.progress = {}
    const key = `${params.owner}/${params.repo}@${params.baseSha}..${params.headSha}`
    if (key !== this.initKey) this.engines = {}
    this.initKey = key
    return this.call<null>({ type: 'init', params })
  }

  changed(changed: ChangedFile[]) {
    return this.call<null>({ type: 'changed', changed })
  }

  resolve(tap: TapRequest) {
    return this.call<Resolution>({ type: 'resolve', tap })
  }

  references(target: RefTarget) {
    return this.call<References>({ type: 'references', target })
  }

  peek(side: Side, path: string, line: number, before: number, after: number) {
    return this.call<PeekResult>({ type: 'peek', side, path, line, before, after })
  }

  crawl(side: Side) {
    return this.call<IndexProgress>({ type: 'crawl', side })
  }
}

let shared: NavClient | null = null

export function navClient(): NavClient {
  shared ??= new NavClient()
  return shared
}
