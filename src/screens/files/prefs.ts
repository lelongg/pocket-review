import { useCallback } from 'react'
import { setCodePrefs, useCodePrefs } from '../../lib/codePrefs'

export function useWrapPref(): [boolean, () => void] {
  const { wrap } = useCodePrefs()
  const toggle = useCallback(() => setCodePrefs({ wrap: !wrap }), [wrap])
  return [wrap, toggle]
}

export function useFlipPref(): boolean {
  return useCodePrefs().flip
}
