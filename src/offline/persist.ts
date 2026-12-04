import { hashKey, notifyManager, onlineManager, type Query, type QueryClient, type QueryFunction, type QueryFunctionContext, type QueryKey } from '@tanstack/react-query'
import { clear, DATA, get, getAll, META, write } from './idb'

interface Meta {
  buster: string
  size: number
  updatedAt: number
  usedAt: number
}

interface Entry {
  buster: string
  key: QueryKey
  updatedAt: number
  data: unknown
}

const SCHEMA = 'v1'
const MAX_AGE = 14 * 24 * 60 * 60_000
const MAX_BUDGET = 200 * 1024 * 1024
const MIN_BUDGET = 20 * 1024 * 1024
const TOUCH_MS = 60 * 60_000
const WRITE_DELAY = 400
const SKIP = new Set(['rate-limit'])

let buster = ''
let budget = MAX_BUDGET
let writesSincePrune = 0
const restoring = new Set<string>()
const pending = new Map<string, number>()

function hash(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

function persistable(query: Query): boolean {
  if (query.meta?.persist === false) return false
  const head = query.queryKey[0]
  return !(typeof head === 'string' && SKIP.has(head))
}

function sizeOf(data: unknown): number {
  try {
    return (JSON.stringify(data)?.length ?? 0) * 2
  } catch {
    return 0
  }
}

async function persist(query: Query) {
  const { data, dataUpdatedAt, status } = query.state
  if (status !== 'success' || data === undefined) return
  const now = Date.now()
  const meta: Meta = { buster, size: sizeOf(data), updatedAt: dataUpdatedAt || now, usedAt: now }
  const entry: Entry = { buster, key: query.queryKey, updatedAt: meta.updatedAt, data }
  try {
    await write([
      { store: DATA, key: query.queryHash, value: entry },
      { store: META, key: query.queryHash, value: meta },
    ])
  } catch {
    budget = Math.max(MIN_BUDGET, Math.floor(budget / 2))
    await prune().catch(() => undefined)
    return
  }
  if (++writesSincePrune >= 40) {
    writesSincePrune = 0
    void prune().catch(() => undefined)
  }
}

function schedulePersist(query: Query) {
  const h = query.queryHash
  window.clearTimeout(pending.get(h))
  pending.set(
    h,
    window.setTimeout(() => {
      pending.delete(h)
      void persist(query)
    }, WRITE_DELAY),
  )
}

async function restore(query: Query): Promise<Entry | undefined> {
  try {
    const entry = await get<Entry>(DATA, query.queryHash)
    if (!entry || entry.buster !== buster || Date.now() - entry.updatedAt > MAX_AGE) return undefined
    const meta = await get<Meta>(META, query.queryHash)
    if (meta && Date.now() - meta.usedAt > TOUCH_MS) {
      void write([{ store: META, key: query.queryHash, value: { ...meta, usedAt: Date.now() } }]).catch(() => undefined)
    }
    return entry
  } catch {
    return undefined
  }
}

export async function persister<T>(queryFn: QueryFunction<T, QueryKey, never>, ctx: QueryFunctionContext<QueryKey>, query: Query): Promise<T> {
  if (query.state.data === undefined && buster && persistable(query)) {
    const entry = await restore(query)
    if (entry) {
      restoring.add(query.queryHash)
      notifyManager.schedule(() => {
        query.setState({ dataUpdatedAt: entry.updatedAt })
        restoring.delete(query.queryHash)
        if (onlineManager.isOnline() && query.observers.some((o) => o.options.enabled !== false) && query.isStale()) {
          void query.fetch().catch(() => undefined)
        }
      })
      return entry.data as T
    }
  }
  return queryFn(ctx)
}

export async function isPersisted(key: QueryKey): Promise<boolean> {
  if (!buster) return false
  try {
    const meta = await get<Meta>(META, hashKey(key))
    return !!meta && meta.buster === buster && Date.now() - meta.updatedAt <= MAX_AGE
  } catch {
    return false
  }
}

export async function prune(): Promise<void> {
  const metas = await getAll<Meta>(META)
  const now = Date.now()
  const drop: string[] = []
  const keep: [string, Meta][] = []
  for (const [k, m] of metas) {
    if (!m || m.buster !== buster || now - m.updatedAt > MAX_AGE) drop.push(k)
    else keep.push([k, m])
  }
  let total = keep.reduce((n, [, m]) => n + m.size, 0)
  if (total > budget) {
    keep.sort((a, b) => a[1].usedAt - b[1].usedAt)
    const target = budget * 0.8
    for (const [k, m] of keep) {
      if (total <= target) break
      drop.push(k)
      total -= m.size
    }
  }
  if (!drop.length) return
  await write(drop.flatMap((key) => [
    { store: DATA, key },
    { store: META, key },
  ]))
}

export function clearPersisted(): Promise<void> {
  return clear([DATA, META]).catch(() => undefined)
}

async function sizeBudget() {
  try {
    const est = await navigator.storage?.estimate?.()
    if (est?.quota) budget = Math.max(MIN_BUDGET, Math.min(MAX_BUDGET, Math.floor(est.quota * 0.3)))
  } catch {
    budget = MAX_BUDGET
  }
}

export function startPersistence(qc: QueryClient, token: string | null) {
  if (!token) {
    buster = ''
    void clearPersisted()
    return
  }
  buster = `${SCHEMA}:${hash(token)}`
  qc.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'success') {
      const q = event.query
      if (!restoring.has(q.queryHash) && persistable(q)) schedulePersist(q)
    } else if (event.type === 'removed' && pending.has(event.query.queryHash)) {
      window.clearTimeout(pending.get(event.query.queryHash))
      pending.delete(event.query.queryHash)
      void persist(event.query)
    }
  })
  void navigator.storage?.persist?.().catch(() => false)
  window.setTimeout(() => void sizeBudget().then(prune).catch(() => undefined), 3000)
}
