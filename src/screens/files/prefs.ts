import { useCallback } from 'react'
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
