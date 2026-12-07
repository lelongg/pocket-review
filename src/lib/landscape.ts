import { useEffect, useState } from 'react'

export const SHORT_LANDSCAPE = '(orientation: landscape) and (max-height: 540px)'

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const update = () => setMatches(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [query])
  return matches
}

export function useHideOnScroll(enabled: boolean, threshold: number) {
  const [hidden, setHidden] = useState(false)
  useEffect(() => {
    if (!enabled) return
    let last = window.scrollY
    let travel = 0
    const onScroll = () => {
      const y = window.scrollY
      const dy = y - last
      last = y
      if (y <= threshold) {
        travel = 0
        setHidden(false)
        return
      }
      travel = Math.sign(dy) === Math.sign(travel) ? travel + dy : dy
      if (travel > 12) setHidden(true)
      else if (travel < -24) setHidden(false)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [enabled, threshold])
  return enabled && hidden
}

export const WIDE = '(min-width: 1024px)'
