import { useCallback, useState } from 'react'

const WRAP_KEY = 'pocket-review.diff-wrap'

function readWrap(): boolean {
  try {
    return localStorage.getItem(WRAP_KEY) !== '0'
  } catch {
    return true
  }
}

export function useWrapPref(): [boolean, () => void] {
  const [wrap, setWrap] = useState(readWrap)
  const toggle = useCallback(() => {
    setWrap((w) => {
      try {
        localStorage.setItem(WRAP_KEY, w ? '0' : '1')
      } catch {
        void 0
      }
      return !w
    })
  }, [])
  return [wrap, toggle]
}
