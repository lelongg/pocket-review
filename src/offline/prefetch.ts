import { onlineManager, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import type { InboxPull } from '../api/inbox'
import { commitsQuery, issueCommentsQuery, pullQuery, reviewsQuery, reviewThreadsQuery, type FullPull } from '../api/pull'
import type { PrRef, PullFile } from '../api/types'
import { filesQuery, reviewCommentsQuery, viewedQuery } from '../screens/files/api'
import { contentOptions, fileSources } from '../screens/files/content'
import { isPersisted } from './persist'

const SEEN_KEY = 'pocket-review.prefetched'
const MAX_PULLS = 12
const MAX_FILES = 80
const MAX_FILE_CHANGES = 4000
const CONCURRENCY = 3

type Seen = Record<string, string>

function loadSeen(): Seen {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}') as Seen
  } catch {
    return {}
  }
}

function saveSeen(seen: Seen) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen))
  } catch {
    void 0
  }
}

function saveData(): boolean {
  const c = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection
  return !!c?.saveData || c?.effectiveType === '2g' || c?.effectiveType === 'slow-2g'
}

function refOf(p: InboxPull): PrRef {
  const [owner, repo] = p.repository.nameWithOwner.split('/')
  return { owner, repo, number: p.number }
}

async function pool<T>(items: T[], fn: (item: T) => Promise<unknown>) {
  let i = 0
  const run = async () => {
    while (i < items.length && onlineManager.isOnline()) {
      const item = items[i++]
      await fn(item).catch(() => undefined)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, run))
}

function fresh<T>(qc: QueryClient, opts: { queryKey: QueryKey; queryFn: () => Promise<T> }) {
  return qc.fetchQuery({ ...opts, persister: undefined, staleTime: 0 })
}

async function warmBlob(qc: QueryClient, opts: ReturnType<typeof contentOptions>) {
  if (qc.getQueryData(opts.queryKey) !== undefined || (await isPersisted(opts.queryKey))) return
  await qc.fetchQuery({ ...opts, persister: undefined })
}

async function warmPull(qc: QueryClient, ref: PrRef, withContent: boolean) {
  const [pr, files] = await Promise.all([fresh(qc, pullQuery(ref)) as Promise<FullPull>, fresh(qc, filesQuery(ref)) as Promise<PullFile[]>])
  await Promise.all([
    fresh(qc, reviewCommentsQuery(ref)),
    fresh(qc, reviewThreadsQuery(ref)),
    fresh(qc, issueCommentsQuery(ref)),
    fresh(qc, reviewsQuery(ref)),
    fresh(qc, commitsQuery(ref)),
    fresh(qc, viewedQuery(ref)),
  ].map((p) => p.catch(() => undefined)))
  if (withContent && pr.state === 'open') await warmContents(qc, pr, files.slice(0, MAX_FILES))
}

async function warmContents(qc: QueryClient, pr: FullPull, files: PullFile[], onProgress?: (done: number, total: number) => void) {
  const blobs: ReturnType<typeof contentOptions>[] = []
  for (const f of files) {
    if (!f.patch || f.changes > MAX_FILE_CHANGES) continue
    const { head, base } = fileSources(pr, f)
    if (head) blobs.push(contentOptions(head))
    if (base && f.deletions > 0) blobs.push(contentOptions(base))
  }
  let done = 0
  let failed = 0
  await pool(blobs, async (b) => {
    try {
      await warmBlob(qc, b)
    } catch {
      failed++
    }
    onProgress?.(++done, blobs.length)
  })
  return failed + blobs.length - done
}

const PERSIST_DELAY = 1000

export type SaveState = { state: 'idle' | 'error' | 'saved' } | { state: 'saving'; done: number; total: number }

export function useSavePull(ref: PrRef): [SaveState, () => Promise<void>] {
  const qc = useQueryClient()
  const [state, setState] = useState<SaveState>({ state: 'idle' })
  const save = useCallback(async () => {
    setState({ state: 'saving', done: 0, total: 0 })
    try {
      const [pr, files] = await Promise.all([
        fresh(qc, pullQuery(ref)) as Promise<FullPull>,
        fresh(qc, filesQuery(ref)) as Promise<PullFile[]>,
        fresh(qc, reviewCommentsQuery(ref)),
        fresh(qc, reviewThreadsQuery(ref)),
        fresh(qc, issueCommentsQuery(ref)),
        fresh(qc, reviewsQuery(ref)),
        fresh(qc, commitsQuery(ref)),
        fresh(qc, viewedQuery(ref)),
      ])
      const missing = await warmContents(qc, pr, files, (done, total) => setState({ state: 'saving', done, total }))
      await new Promise((r) => window.setTimeout(r, PERSIST_DELAY))
      setState({ state: missing ? 'error' : 'saved' })
    } catch {
      setState({ state: 'error' })
    }
  }, [qc, ref])
  return [state, save]
}

let running = false

export async function prefetchPulls(qc: QueryClient, pulls: InboxPull[]) {
  if (running || !onlineManager.isOnline()) return
  running = true
  try {
    const seen = loadSeen()
    const withContent = !saveData()
    const todo = pulls.filter((p) => p.state === 'OPEN').slice(0, MAX_PULLS)
    for (const p of todo) {
      if (!onlineManager.isOnline()) break
      const id = `${p.repository.nameWithOwner}#${p.number}`.toLowerCase()
      if (seen[id] === p.updatedAt) continue
      try {
        await warmPull(qc, refOf(p), withContent)
        seen[id] = p.updatedAt
        saveSeen(seen)
      } catch {
        continue
      }
    }
    const keep = new Set(todo.map((p) => `${p.repository.nameWithOwner}#${p.number}`.toLowerCase()))
    for (const id of Object.keys(seen)) if (!keep.has(id)) delete seen[id]
    saveSeen(seen)
  } finally {
    running = false
  }
}

export function usePrefetchPulls(toReview: InboxPull[] | undefined, own: InboxPull[] | undefined) {
  const qc = useQueryClient()
  useEffect(() => {
    const pulls = [...new Map([...(toReview ?? []), ...(own ?? [])].map((p) => [p.id, p])).values()]
    if (!pulls.length) return
    const t = window.setTimeout(() => void prefetchPulls(qc, pulls), 1500)
    return () => window.clearTimeout(t)
  }, [qc, toReview, own])
}

export function usePrefetchOpened(ref: PrRef, headSha: string | undefined) {
  const qc = useQueryClient()
  useEffect(() => {
    if (!headSha) return
    const t = window.setTimeout(() => {
      if (onlineManager.isOnline()) void warmPull(qc, ref, !saveData()).catch(() => undefined)
    }, 1500)
    return () => window.clearTimeout(t)
  }, [qc, ref, headSha])
}
