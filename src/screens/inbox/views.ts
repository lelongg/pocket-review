import { useCallback, useEffect, useState } from 'react'
import type { SectionId } from '../../api/inbox'
import { DEFAULT_FILTERS, type InboxFilters } from './filters'

export interface InboxView {
  id: string
  name: string
  base: SectionId
  filters: InboxFilters
}

const KEY = 'pocket-review.inbox-views'

function load(): InboxView[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return []
    return (JSON.parse(raw) as InboxView[]).map((v) => ({ ...v, filters: { ...DEFAULT_FILTERS, ...v.filters } }))
  } catch {
    return []
  }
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
  const remove = useCallback((id: string) => setViews((cur) => cur.filter((v) => v.id !== id)), [])
  const move = useCallback(
    (id: string, dir: -1 | 1) =>
      setViews((cur) => {
        const i = cur.findIndex((v) => v.id === id)
        const j = i + dir
        if (i < 0 || j < 0 || j >= cur.length) return cur
        const next = [...cur]
        ;[next[i], next[j]] = [next[j], next[i]]
        return next
      }),
    [],
  )
  return { views, add, update, remove, move }
}
