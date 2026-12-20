import { useCallback, useState } from 'react'
import { setCodePrefs, SPLIT_QUERY, useCodePrefs } from '../../lib/codePrefs'
import { useMediaQuery } from '../../lib/landscape'

export function useWrapPref(): [boolean, () => void] {
  const { wrap } = useCodePrefs()
  const toggle = useCallback(() => setCodePrefs({ wrap: !wrap }), [wrap])
  return [wrap, toggle]
}

export function useSplitPref(): boolean {
  const { layout, flip } = useCodePrefs()
  const wide = useMediaQuery(SPLIT_QUERY)
  return !flip && (layout === 'split' || (layout === 'auto' && wide))
}

export function useFlipPref(): boolean {
  return useCodePrefs().flip
}

const SIDE_KEY = 'pocket-review.files-sidebar'

export function useSidebarPref(): [boolean, () => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(SIDE_KEY) !== '0'
    } catch {
      return true
    }
  })
  const toggle = useCallback(
    () =>
      setOpen((o) => {
        try {
          localStorage.setItem(SIDE_KEY, o ? '0' : '1')
        } catch {
          return !o
        }
        return !o
      }),
    [],
  )
  return [open, toggle]
}

const COLLAPSED_KEY = 'pocket-review.collapsed-dirs'
const COLLAPSED_MAX = 50

type CollapsedStore = Record<string, { dirs: string[]; at: number }>

function readCollapsedStore(): CollapsedStore {
  try {
    const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '{}')
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

export function useCollapsedDirs(key: string): [Set<string>, (next: Set<string>) => void] {
  const [state, setState] = useState(() => ({ key, dirs: new Set(readCollapsedStore()[key]?.dirs ?? []) }))
  const dirs = state.key === key ? state.dirs : new Set(readCollapsedStore()[key]?.dirs ?? [])
  const set = useCallback(
    (next: Set<string>) => {
      setState({ key, dirs: next })
      try {
        const store = readCollapsedStore()
        if (next.size) store[key] = { dirs: [...next], at: Date.now() }
        else delete store[key]
        const kept = Object.entries(store)
          .sort((a, b) => b[1].at - a[1].at)
          .slice(0, COLLAPSED_MAX)
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(Object.fromEntries(kept)))
      } catch {
        return
      }
    },
    [key],
  )
  return [dirs, set]
}
