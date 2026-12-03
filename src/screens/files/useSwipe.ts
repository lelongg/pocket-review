import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

const THRESHOLD = 72

export interface SwipeOptions {
  onPrev?: () => void
  onNext?: () => void
  onHint?: (dir: 'prev' | 'next' | null) => void
}

export function useSwipe(ref: RefObject<HTMLElement | null>, opts: SwipeOptions) {
  const optsRef = useRef(opts)
  useLayoutEffect(() => {
    optsRef.current = opts
  })

  useEffect(() => {
    const el = ref.current
    if (!el) return
    let sx = 0
    let sy = 0
    let dx = 0
    let active = false
    let lock: 'h' | 'v' | null = null
    let canPrev = false
    let canNext = false
    let hint: 'prev' | 'next' | null = null

    const setHint = (h: typeof hint) => {
      if (h === hint) return
      hint = h
      optsRef.current.onHint?.(h)
    }

    const reset = () => {
      el.style.transition = 'transform 0.2s ease-out'
      el.style.transform = ''
      setHint(null)
      active = false
      lock = null
    }

    const start = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      const target = e.target as HTMLElement
      if (target.closest('textarea, input, .composer, .no-swipe')) return
      const scroller = target.closest<HTMLElement>('.diff-nowrap .diff-scroll')
      const o = optsRef.current
      canPrev = !!o.onPrev && (!scroller || scroller.scrollLeft <= 1)
      canNext = !!o.onNext && (!scroller || scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 1)
      if (!canPrev && !canNext) return
      sx = e.touches[0].clientX
      sy = e.touches[0].clientY
      dx = 0
      lock = null
      active = true
      el.style.transition = ''
    }

    const move = (e: TouchEvent) => {
      if (!active) return
      const t = e.touches[0]
      dx = t.clientX - sx
      const dy = t.clientY - sy
      if (!lock) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return
        lock = Math.abs(dx) > Math.abs(dy) * 1.4 ? 'h' : 'v'
      }
      if (lock !== 'h') return
      const allowed = dx > 0 ? canPrev : canNext
      if (!allowed || window.getSelection()?.toString()) {
        el.style.transform = ''
        setHint(null)
        return
      }
      el.style.transform = `translateX(${Math.max(-120, Math.min(120, dx * 0.45))}px)`
      setHint(Math.abs(dx) > THRESHOLD ? (dx > 0 ? 'prev' : 'next') : null)
    }

    const end = () => {
      if (!active) return
      const go = lock === 'h' && Math.abs(dx) > THRESHOLD ? (dx > 0 && canPrev ? 'prev' : dx < 0 && canNext ? 'next' : null) : null
      reset()
      if (go === 'prev') optsRef.current.onPrev?.()
      if (go === 'next') optsRef.current.onNext?.()
    }

    el.addEventListener('touchstart', start, { passive: true })
    el.addEventListener('touchmove', move, { passive: true })
    el.addEventListener('touchend', end)
    el.addEventListener('touchcancel', reset)
    return () => {
      el.removeEventListener('touchstart', start)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', end)
      el.removeEventListener('touchcancel', reset)
    }
  }, [ref])
}
