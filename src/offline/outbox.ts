import { onlineManager, type QueryClient } from '@tanstack/react-query'
import { useMemo, useSyncExternalStore } from 'react'
import { GitHubError, rest, restAll } from '../api/client'
import { setThreadResolved, type ReviewThread } from '../api/pull'
import type { PrRef, PullFile } from '../api/types'
import { sendViewed } from '../api/viewed'
import { isNetworkError, reportNetworkError } from './network'

export type OutboxKind = 'issue-comment' | 'reply' | 'review-comment' | 'review' | 'viewed' | 'thread'

export interface ViewedMark {
  viewed: boolean
  sha?: string
}

export interface RestoreComment {
  path: string
  line: number
  side: 'LEFT' | 'RIGHT'
  startLine?: number
  startSide?: 'LEFT' | 'RIGHT'
  body: string
}

export interface OutboxRequest {
  kind: OutboxKind
  ref: PrRef
  path: string
  body: Record<string, unknown>
  text: string
  event?: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'
  restore?: { comments?: RestoreComment[]; summary?: string }
  viewed?: { pullId: string; marks: Record<string, ViewedMark> }
  thread?: { id: string; resolved: boolean }
}

export interface OutboxItem extends OutboxRequest {
  id: string
  createdAt: number
  author: string | null
  state: 'queued' | 'sending' | 'failed'
  sendingAt?: number
  uncertain?: boolean
  error?: string
  outdated?: boolean
}

const KEY = 'pocket-review.outbox'
const LOCK = 'pocket-review.outbox'
const STALE_SENDING = 2 * 60_000
const SKEW = 2 * 60_000

let items: OutboxItem[] = read()
const listeners = new Set<() => void>()
const inFlight = new Set<string>()
let client: QueryClient | null = null
let flushing = false
let again = false

function read(): OutboxItem[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function commit(next: OutboxItem[]) {
  items = next
  try {
    if (items.length) localStorage.setItem(KEY, JSON.stringify(items))
    else localStorage.removeItem(KEY)
  } catch {
    void 0
  }
  listeners.forEach((fn) => fn())
}

function patch(id: string, p: Partial<OutboxItem>) {
  items = read()
  commit(items.map((i) => (i.id === id ? { ...i, ...p } : i)))
}

function drop(id: string) {
  items = read()
  commit(items.filter((i) => i.id !== id))
}

const samePull = (a: PrRef, b: PrRef) =>
  a.number === b.number && `${a.owner}/${a.repo}`.toLowerCase() === `${b.owner}/${b.repo}`.toLowerCase()

function withoutSuperseded(list: OutboxItem[], req: OutboxRequest): OutboxItem[] {
  if (req.thread) return list.filter((i) => i.state === 'sending' || i.thread?.id !== req.thread!.id)
  if (!req.viewed) return list
  const paths = req.viewed.marks
  return list.flatMap((i) => {
    if (!i.viewed || i.state === 'sending' || !samePull(i.ref, req.ref)) return [i]
    const marks = Object.fromEntries(Object.entries(i.viewed.marks).filter(([p]) => !(p in paths)))
    return Object.keys(marks).length ? [{ ...i, viewed: { ...i.viewed, marks } }] : []
  })
}

function enqueue(item: OutboxItem) {
  const list = withoutSuperseded(read(), item)
  const same = item.viewed && list.find((i) => i.viewed && i.state === 'queued' && i.author === item.author && samePull(i.ref, item.ref))
  if (!item.viewed || !same?.viewed) return commit([...list, item])
  const viewed = { ...item.viewed, marks: { ...same.viewed.marks, ...item.viewed.marks } }
  commit(list.map((i) => (i === same ? { ...i, createdAt: item.createdAt, viewed } : i)))
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks
  return locks ? locks.request(LOCK, fn) : fn()
}

function viewerLogin(): string | null {
  const v = client?.getQueryData<{ login: string }>(['viewer'])
  return v?.login ?? null
}

async function ensureAuthor(item: OutboxItem): Promise<string> {
  if (item.author) return item.author
  const me = viewerLogin() ?? (await rest<{ login: string }>('/user')).login
  patch(item.id, { author: me })
  return me
}

const REVIEW_STATE = { COMMENT: 'COMMENTED', APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED' } as const

async function alreadyPosted(item: OutboxItem): Promise<boolean> {
  const author = (await ensureAuthor(item)).toLowerCase()
  const { owner, repo, number } = item.ref
  const after = item.createdAt - SKEW
  const since = new Date(after).toISOString()
  const mine = (login: string | undefined, at: string | null | undefined, body: string | null | undefined) =>
    login?.toLowerCase() === author && !!at && Date.parse(at) >= after && (body ?? '') === (item.body.body ?? '')
  if (item.kind === 'issue-comment') {
    const list = await restAll<{ user: { login: string } | null; created_at: string; body: string }>(
      `/repos/${owner}/${repo}/issues/${number}/comments?since=${encodeURIComponent(since)}`,
      5,
    )
    return list.some((c) => mine(c.user?.login, c.created_at, c.body))
  }
  if (item.kind === 'reply' || item.kind === 'review-comment') {
    const list = await restAll<{ user: { login: string } | null; created_at: string; body: string; path: string }>(
      `/repos/${owner}/${repo}/pulls/${number}/comments?since=${encodeURIComponent(since)}`,
      10,
    )
    return list.some((c) => mine(c.user?.login, c.created_at, c.body) && (item.kind === 'reply' || c.path === item.body.path))
  }
  const reviews = await restAll<{ user: { login: string } | null; submitted_at?: string | null; body: string | null; state: string }>(
    `/repos/${owner}/${repo}/pulls/${number}/reviews`,
    5,
  )
  const state = REVIEW_STATE[item.event ?? 'COMMENT']
  return reviews.some((r) => r.state === state && mine(r.user?.login, r.submitted_at, r.body))
}

async function send<T>(item: OutboxRequest): Promise<T> {
  if (item.thread) return (await setThreadResolved(item.thread.id, item.thread.resolved)) as T
  if (!item.viewed) return rest<T>(item.path, { method: 'POST', body: item.body })
  const { pullId, marks } = item.viewed
  for (const viewed of [true, false]) {
    const paths = Object.keys(marks).filter((p) => marks[p].viewed === viewed)
    if (paths.length) await sendViewed(pullId, paths, viewed)
  }
  return undefined as T
}

async function splitOutdated(item: OutboxItem) {
  const current: Record<string, ViewedMark> = {}
  const outdated: Record<string, ViewedMark> = {}
  if (!item.viewed) return { current, outdated }
  const { owner, repo, number } = item.ref
  const files = await restAll<PullFile>(`/repos/${owner}/${repo}/pulls/${number}/files`, 30)
  const shas = new Map(files.map((f) => [f.filename, f.sha]))
  for (const [path, mark] of Object.entries(item.viewed.marks)) {
    if (!shas.has(path)) continue
    if (mark.viewed && mark.sha && mark.sha !== shas.get(path)) outdated[path] = mark
    else current[path] = mark
  }
  return { current, outdated }
}

function applyToCache(item: OutboxRequest) {
  const key = ['pull', item.ref.owner, item.ref.repo, item.ref.number]
  if (item.viewed) client?.setQueryData<ViewedStates>([...key, 'viewed'], (m) => m && withPendingViewed(m, [item]))
  if (item.thread) client?.setQueryData<ReviewThread[]>([...key, 'review-threads'], (t) => t && withPendingThreads(t, [item]))
}

async function deliverViewed(item: OutboxItem) {
  const { current, outdated } = await splitOutdated(item)
  const sent = { ...item, viewed: { ...item.viewed!, marks: current } }
  await send(sent)
  applyToCache(sent)
  const n = Object.keys(outdated).length
  if (!n) return drop(item.id)
  patch(item.id, {
    state: 'failed',
    outdated: true,
    error: `${n === 1 ? 'this file has' : 'these files have'} changed since you viewed ${n === 1 ? 'it' : 'them'}, so not marked as viewed`,
    viewed: { ...item.viewed!, marks: outdated },
  })
}

function retryable(e: unknown): boolean {
  return isNetworkError(e) || (e instanceof GitHubError && (e.status >= 500 || e.status === 429))
}

function refresh(ref: PrRef) {
  void client?.invalidateQueries({ queryKey: ['pull', ref.owner, ref.repo, ref.number] })
}

async function deliver(item: OutboxItem): Promise<'sent' | 'retry' | 'failed'> {
  const me = viewerLogin()
  if (item.author && me && item.author.toLowerCase() !== me.toLowerCase()) {
    patch(item.id, { state: 'failed', error: `Written while signed in as ${item.author}` })
    return 'failed'
  }
  inFlight.add(item.id)
  try {
    if (!item.viewed && !item.thread && (item.uncertain || item.state === 'sending')) {
      if (await alreadyPosted(item)) {
        drop(item.id)
        refresh(item.ref)
        return 'sent'
      }
    }
    patch(item.id, { state: 'sending', sendingAt: Date.now(), uncertain: false, error: undefined })
    if (item.viewed) await deliverViewed(item)
    else {
      await send(item)
      applyToCache(item)
      drop(item.id)
    }
    refresh(item.ref)
    return 'sent'
  } catch (e) {
    if (retryable(e)) {
      if (isNetworkError(e)) reportNetworkError()
      const current = items.find((i) => i.id === item.id)
      patch(item.id, { state: 'queued', uncertain: current?.state === 'sending' || !!item.uncertain })
      return 'retry'
    }
    patch(item.id, { state: 'failed', uncertain: false, error: e instanceof Error ? e.message : String(e) })
    return 'failed'
  } finally {
    inFlight.delete(item.id)
  }
}

function due(i: OutboxItem): boolean {
  if (i.state === 'queued') return true
  return i.state === 'sending' && !inFlight.has(i.id) && Date.now() - (i.sendingAt ?? 0) > STALE_SENDING
}

export async function flushOutbox(): Promise<void> {
  if (flushing) {
    again = true
    return
  }
  flushing = true
  try {
    do {
      again = false
      await withLock(async () => {
        items = read()
        for (const item of [...items].sort((a, b) => a.createdAt - b.createdAt)) {
          if (!onlineManager.isOnline()) return
          const fresh = items.find((i) => i.id === item.id)
          if (!fresh || !due(fresh)) continue
          if ((await deliver(fresh)) === 'retry') return
        }
      })
    } while (again && onlineManager.isOnline())
  } finally {
    flushing = false
  }
}

export type SubmitResult<T> = { queued: false; result: T } | { queued: true }

export async function submit<T = unknown>(req: OutboxRequest): Promise<SubmitResult<T>> {
  const item: OutboxItem = { ...req, id: newId(), createdAt: Date.now(), author: viewerLogin(), state: 'queued' }
  if (!onlineManager.isOnline()) {
    enqueue(item)
    return { queued: true }
  }
  return withLock(async () => {
    commit([...withoutSuperseded(read(), item), { ...item, state: 'sending', sendingAt: Date.now() }])
    inFlight.add(item.id)
    try {
      const result = await send<T>(req)
      applyToCache(req)
      drop(item.id)
      return { queued: false as const, result }
    } catch (e) {
      if (retryable(e)) {
        if (isNetworkError(e)) reportNetworkError()
        patch(item.id, { state: 'queued', uncertain: true })
        return { queued: true as const }
      }
      drop(item.id)
      throw e
    } finally {
      inFlight.delete(item.id)
    }
  })
}

export function retryItem(id: string) {
  patch(id, { state: 'queued', error: undefined })
  void flushOutbox()
}

export function discardItem(id: string) {
  drop(id)
}

export function startOutbox(qc: QueryClient) {
  client = qc
  onlineManager.subscribe((online) => {
    if (online) void flushOutbox()
  })
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY) return
    items = read()
    listeners.forEach((fn) => fn())
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void flushOutbox()
  })
  window.setTimeout(() => void flushOutbox(), 1000)
}

const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
const snapshot = () => items

export function useOutbox(): OutboxItem[] {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

type ViewedStates = Record<string, 'VIEWED' | 'UNVIEWED' | 'DISMISSED'>

function withPendingViewed(states: ViewedStates, pending: OutboxRequest[]): ViewedStates {
  const next = { ...states }
  for (const i of pending)
    for (const [path, mark] of Object.entries(i.viewed?.marks ?? {})) next[path] = mark.viewed ? 'VIEWED' : 'UNVIEWED'
  return next
}

function withPendingThreads(threads: ReviewThread[], pending: OutboxRequest[]): ReviewThread[] {
  const resolved = new Map(pending.flatMap((i) => (i.thread ? [[i.thread.id, i.thread.resolved] as const] : [])))
  return threads.map((t) => {
    const r = resolved.get(t.id)
    return r === undefined ? t : { ...t, isResolved: r, viewerCanResolve: !r, viewerCanUnresolve: r }
  })
}

function usePending(ref: PrRef, kind: 'viewed' | 'thread'): OutboxItem[] {
  const all = useOutbox()
  const { owner, repo, number } = ref
  return useMemo(
    () =>
      all
        .filter((i) => i.kind === kind && i.state !== 'failed' && samePull(i.ref, { owner, repo, number }))
        .sort((a, b) => a.createdAt - b.createdAt),
    [all, kind, owner, repo, number],
  )
}

export function usePendingViewed(ref: PrRef, states: ViewedStates | undefined): ViewedStates | undefined {
  const pending = usePending(ref, 'viewed')
  return useMemo(() => (pending.length ? withPendingViewed(states ?? {}, pending) : states), [states, pending])
}

export function usePendingThreads(ref: PrRef, threads: ReviewThread[] | undefined): ReviewThread[] | undefined {
  const pending = usePending(ref, 'thread')
  return useMemo(() => (threads && pending.length ? withPendingThreads(threads, pending) : threads), [threads, pending])
}
