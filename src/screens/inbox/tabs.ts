import { useEffect, useState } from 'react'

export interface TabLayout {
  order: string[]
  hidden: string[]
}

const KEY = 'pocket-review.inbox-tabs'

function load(): TabLayout {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { order: [], hidden: [] }
    const v = JSON.parse(raw) as Partial<TabLayout>
    return { order: v.order ?? [], hidden: v.hidden ?? [] }
  } catch {
    return { order: [], hidden: [] }
  }
}

export function useTabLayout() {
  const [layout, setLayout] = useState<TabLayout>(load)
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(layout))
    } catch {
      return
    }
  }, [layout])
  return [layout, setLayout] as const
}

export function orderTabs<T extends { id: string }>(tabs: T[], order: string[]): T[] {
  const rank = new Map(order.map((id, i) => [id, i]))
  return tabs
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (rank.get(a.t.id) ?? order.length + a.i) - (rank.get(b.t.id) ?? order.length + b.i))
    .map(({ t }) => t)
}
