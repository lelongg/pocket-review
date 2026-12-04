import { useCallback, useEffect, useState } from 'react'
import { DEFAULT_FILTERS, normalizeFilters, type InboxFilters } from './filters'

export interface InboxView {
  id: string
  name: string
  filters: InboxFilters
  hidden?: boolean
}

export const DEFAULT_VIEWS: InboxView[] = [
  { id: 'review', name: 'To review', filters: { ...DEFAULT_FILTERS, me: 'review' } },
  { id: 'mine', name: 'Mine', filters: { ...DEFAULT_FILTERS, me: 'author' } },
  { id: 'involved', name: 'Involved', filters: { ...DEFAULT_FILTERS, me: 'others' } },
  { id: 'recent', name: 'Recent', filters: { ...DEFAULT_FILTERS, me: 'involved', state: 'all' } },
]

const KEY = 'pocket-review.inbox-tabs-v2'
const OLD_VIEWS = 'pocket-review.inbox-views'
const OLD_FILTERS = 'pocket-review.inbox-filters'
const OLD_LAYOUT = 'pocket-review.inbox-tabs'

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function migrate(): InboxView[] {
  const loose = read<Partial<InboxFilters>>(OLD_FILTERS)
  const old = read<{ id: string; name: string; base: string; filters: Partial<InboxFilters> }[]>(OLD_VIEWS) ?? []
  const layout = read<{ order?: string[]; hidden?: string[] }>(OLD_LAYOUT)
  const base = (id: string) => DEFAULT_VIEWS.find((d) => d.id === id) ?? DEFAULT_VIEWS[0]
  const list: InboxView[] = [
    ...DEFAULT_VIEWS.map((d) => ({ ...d, filters: { ...normalizeFilters({ ...loose, text: '' }), me: d.filters.me, state: d.filters.state } })),
    ...old.map((v) => ({ id: v.id, name: v.name, filters: { ...normalizeFilters(v.filters), me: base(v.base).filters.me, state: base(v.base).filters.state } })),
  ]
  const order = layout?.order ?? []
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length)
  return list
    .map((v, i) => ({ v, i }))
    .sort((a, b) => rank(a.v.id) - rank(b.v.id) || a.i - b.i)
    .map(({ v }) => ({ ...v, hidden: layout?.hidden?.includes(v.id) || undefined }))
}

function load(): InboxView[] {
  const stored = read<InboxView[]>(KEY)
  if (stored) return stored.map((v) => ({ ...v, filters: normalizeFilters(v.filters) }))
  return migrate()
}

export function useInboxViews() {
  const [views, setViews] = useState<InboxView[]>(load)
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(views))
    } catch {
      return
    }
  }, [views])
  const add = useCallback((v: Omit<InboxView, 'id'>) => {
    const id = `v${Date.now().toString(36)}`
    setViews((cur) => [...cur, { ...v, id }])
    return id
  }, [])
  const update = useCallback((id: string, patch: Partial<InboxView>) => setViews((cur) => cur.map((v) => (v.id === id ? { ...v, ...patch } : v))), [])
  const remove = useCallback((id: string) => setViews((cur) => (cur.length > 1 ? cur.filter((v) => v.id !== id) : cur)), [])
  const restoreDefaults = useCallback(
    () =>
      setViews((cur) => [
        ...DEFAULT_VIEWS.filter((d) => !cur.some((v) => v.id === d.id)),
        ...cur.map((v) => (DEFAULT_VIEWS.some((d) => d.id === v.id) ? { ...v, hidden: undefined } : v)),
      ]),
    [],
  )
  return { views, setViews, add, update, remove, restoreDefaults }
}

const DRAFTS = 'pocket-review.inbox-drafts'

export function useDrafts() {
  const [drafts, setDrafts] = useState<Record<string, InboxFilters>>(() => {
    const raw = read<Record<string, Partial<InboxFilters>>>(DRAFTS) ?? {}
    return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, normalizeFilters(v)]))
  })
  useEffect(() => {
    try {
      localStorage.setItem(DRAFTS, JSON.stringify(drafts))
    } catch {
      return
    }
  }, [drafts])
  return [drafts, setDrafts] as const
}
