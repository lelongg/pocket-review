import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { PrRef } from '../api/types'

export type Side = 'LEFT' | 'RIGHT'

export interface DraftComment {
  id: string
  path: string
  line: number
  side: Side
  startLine?: number
  startSide?: Side
  body: string
  createdAt?: number
}

export type NewDraft = Omit<DraftComment, 'id' | 'createdAt'>

export interface PendingReviewState {
  comments: DraftComment[]
  summary: string
}

const PREFIX = 'pocket-review.review:'
const EMPTY: PendingReviewState = { comments: [], summary: '' }
const cache = new Map<string, PendingReviewState>()
const listeners = new Map<string, Set<() => void>>()

export function reviewKey(ref: PrRef): string {
  return `${PREFIX}${ref.owner}/${ref.repo}#${ref.number}`.toLowerCase()
}

function load(key: string): PendingReviewState {
  const hit = cache.get(key)
  if (hit) return hit
  let state = EMPTY
  try {
    const raw = localStorage.getItem(key)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PendingReviewState>
      state = {
        comments: Array.isArray(parsed.comments) ? parsed.comments : [],
        summary: typeof parsed.summary === 'string' ? parsed.summary : '',
      }
    }
  } catch {
    state = EMPTY
  }
  cache.set(key, state)
  return state
}

function notify(key: string) {
  listeners.get(key)?.forEach((fn) => fn())
}

function save(key: string, state: PendingReviewState) {
  cache.set(key, state)
  try {
    if (!state.comments.length && !state.summary) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(state))
  } catch {
    void 0
  }
  notify(key)
}

function mutate(ref: PrRef, fn: (s: PendingReviewState) => PendingReviewState) {
  const key = reviewKey(ref)
  save(key, fn(load(key)))
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (!e.key?.startsWith(PREFIX)) return
    cache.delete(e.key)
    notify(e.key)
  })
}

function subscribe(key: string, fn: () => void) {
  let set = listeners.get(key)
  if (!set) listeners.set(key, (set = new Set()))
  set.add(fn)
  return () => {
    set.delete(fn)
  }
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

export function getPendingReview(ref: PrRef): PendingReviewState {
  return load(reviewKey(ref))
}

export function addDraft(ref: PrRef, draft: NewDraft): DraftComment {
  const comment: DraftComment = { ...draft, id: newId(), createdAt: Date.now() }
  mutate(ref, (s) => ({ ...s, comments: [...s.comments, comment] }))
  return comment
}

export function updateDraft(ref: PrRef, id: string, patch: Partial<NewDraft>) {
  mutate(ref, (s) => ({ ...s, comments: s.comments.map((c) => (c.id === id ? { ...c, ...patch } : c)) }))
}

export function removeDraft(ref: PrRef, id: string) {
  mutate(ref, (s) => ({ ...s, comments: s.comments.filter((c) => c.id !== id) }))
}

export function setReviewSummary(ref: PrRef, summary: string) {
  mutate(ref, (s) => ({ ...s, summary }))
}

export function clearPendingReview(ref: PrRef) {
  save(reviewKey(ref), EMPTY)
}

export function usePendingReview(ref: PrRef) {
  const key = reviewKey(ref)
  const sub = useCallback((fn: () => void) => subscribe(key, fn), [key])
  const snap = useCallback(() => load(key), [key])
  const state = useSyncExternalStore(sub, snap, snap)
  const { owner, repo, number } = ref
  return useMemo(() => {
    const r = { owner, repo, number }
    return {
      comments: state.comments,
      summary: state.summary,
      add: (draft: NewDraft) => addDraft(r, draft),
      update: (id: string, patch: Partial<NewDraft>) => updateDraft(r, id, patch),
      remove: (id: string) => removeDraft(r, id),
      setSummary: (summary: string) => setReviewSummary(r, summary),
      clear: () => clearPendingReview(r),
    }
  }, [state, owner, repo, number])
}
