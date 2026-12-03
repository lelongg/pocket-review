import { useEffect, useState } from 'react'

export type Highlighter = typeof import('./highlight')

let loaded: Highlighter | null = null
let pending: Promise<Highlighter> | null = null

export function useHighlighter(): Highlighter | null {
  const [hl, setHl] = useState<Highlighter | null>(loaded)
  useEffect(() => {
    if (hl) return
    let alive = true
    pending ??= import('./highlight').then((m) => (loaded = m))
    pending.then((m) => alive && setHl(m)).catch(() => undefined)
    return () => {
      alive = false
    }
  }, [hl])
  return hl
}
