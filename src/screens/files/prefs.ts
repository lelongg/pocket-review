import { useCallback, useState } from 'react'
import { setCodePrefs, SPLIT_QUERY, useCodePrefs } from '../../lib/codePrefs'
import { useMediaQuery } from '../../lib/landscape'

export function useWrapPref(): [boolean, () => void] {
  const { wrap } = useCodePrefs()
  const toggle = useCallback(() => setCodePrefs({ wrap: !wrap }), [wrap])
  return [wrap, toggle]
}

export function useSplitPref(): boolean {
  const { layout } = useCodePrefs()
  const wide = useMediaQuery(SPLIT_QUERY)
  return layout === 'split' || (layout === 'auto' && wide)
}

export function useFlipPref(): boolean {
  const split = useSplitPref()
  return useCodePrefs().flip && !split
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
