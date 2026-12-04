import { useCallback, useEffect, useState } from 'react'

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

const FLIP_KEY = 'pocket-review.diff-flip'
const FLIP_EVENT = 'pocket-review:diff-flip'

function readFlip(): boolean {
  try {
    return localStorage.getItem(FLIP_KEY) === '1'
  } catch {
    return false
  }
}

export function setFlipPref(on: boolean) {
  try {
    localStorage.setItem(FLIP_KEY, on ? '1' : '0')
  } catch {
    void 0
  }
  window.dispatchEvent(new Event(FLIP_EVENT))
}

export function useFlipPref(): boolean {
  const [flip, setFlip] = useState(readFlip)
  useEffect(() => {
    const update = () => setFlip(readFlip())
    window.addEventListener(FLIP_EVENT, update)
    window.addEventListener('storage', update)
    return () => {
      window.removeEventListener(FLIP_EVENT, update)
      window.removeEventListener('storage', update)
    }
  }, [])
  return flip
}
