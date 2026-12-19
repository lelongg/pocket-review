export type Rest = <T>(path: string, init?: { accept?: string; text?: boolean }) => Promise<T>

export interface Store {
  get<T>(key: string): Promise<T | undefined>
  set(key: string, value: unknown): Promise<void>
}

let restImpl: Rest | null = null
let store: Store | null = null

export function configureSource(rest: Rest, s: Store) {
  restImpl = rest
  store = s
}

export function rest<T>(path: string, init?: { accept?: string; text?: boolean }): Promise<T> {
  const impl = restImpl
  if (!impl) throw new Error('flow source is not configured')
  return gate.run(() => impl<T>(path, init))
}

export class Gate {
  private active = 0
  private waiting: (() => void)[] = []
  calls = 0
  private size: number
  constructor(size: number) {
    this.size = size
  }
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.size) await new Promise<void>((r) => this.waiting.push(r))
    this.active++
    this.calls++
    try {
      return await fn()
    } finally {
      this.active--
      this.waiting.shift()?.()
    }
  }
}

export const gate = new Gate(12)

const memory = new Map<string, Promise<unknown>>()

export function cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const hit = memory.get(key)
  if (hit) return hit as Promise<T>
  const p = (async () => {
    const stored = store ? await store.get<T>(key).catch(() => undefined) : undefined
    if (stored !== undefined) return stored
    const value = await fn()
    if (store) await store.set(key, value).catch(() => undefined)
    return value
  })()
  memory.set(key, p)
  p.catch(() => memory.delete(key))
  return p
}

export function fresh<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const hit = memory.get(key)
  if (hit) return hit as Promise<T>
  const p = fn()
  memory.set(key, p)
  p.catch(() => memory.delete(key))
  return p
}

export function forgetFresh() {
  for (const key of [...memory.keys()]) if (key.startsWith('fresh:')) memory.delete(key)
}

export interface RestCommit {
  sha: string
  parents: { sha: string }[]
  commit: { message: string; committer: { date: string } | null; author: { date: string } | null }
}

export interface Commit {
  sha: string
  parents: string[]
  subject: string
  time: number
}

export const toCommit = (c: RestCommit): Commit => ({
  sha: c.sha,
  parents: c.parents.map((p) => p.sha),
  subject: c.commit.message.split('\n')[0],
  time: Date.parse(c.commit.committer?.date ?? c.commit.author?.date ?? '') / 1000,
})

export async function pages<T>(path: string, max: number, stop?: (batch: T[]) => boolean): Promise<T[]> {
  const out: T[] = []
  const sep = path.includes('?') ? '&' : '?'
  for (let page = 1; page <= max; page++) {
    const batch = await rest<T[]>(`${path}${sep}per_page=100&page=${page}`)
    out.push(...batch)
    if (batch.length < 100 || stop?.(batch)) break
  }
  return out
}
