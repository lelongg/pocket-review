import { useEffect, useLayoutEffect, useRef } from 'react'

export function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false
  if (t.isContentEditable) return true
  const tag = t.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag !== 'INPUT') return false
  const type = (t as HTMLInputElement).type
  return !['checkbox', 'radio', 'button', 'submit', 'reset'].includes(type)
}

export function sheetIsOpen(): boolean {
  return !!document.querySelector('.sheet-backdrop, .shortcuts-backdrop')
}

export function useHotkeys(map: Record<string, (e: KeyboardEvent) => void>, enabled = true) {
  const ref = useRef(map)
  useLayoutEffect(() => {
    ref.current = map
  })
  useEffect(() => {
    if (!enabled) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return
      if (isTypingTarget(e.target) || sheetIsOpen()) return
      const fn = ref.current[e.key]
      if (!fn) return
      e.preventDefault()
      fn(e)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [enabled])
}

export function scrollToNextChange(root: HTMLElement | null, dir: 1 | -1, offset: number) {
  if (!root) return
  const rows = Array.from(root.querySelectorAll<HTMLElement>('.dl-add, .dl-del'))
  const starts = rows.filter((r) => {
    const prev = r.previousElementSibling
    return !prev || !(prev.classList.contains('dl-add') || prev.classList.contains('dl-del'))
  })
  const line = offset + 32
  const tops = starts.map((r) => r.getBoundingClientRect().top)
  const target = dir > 0 ? starts.find((_, i) => tops[i] > line + 4) : [...starts].reverse().find((_, i) => tops[starts.length - 1 - i] < line - 4)
  if (!target) return false
  window.scrollTo({ top: window.scrollY + target.getBoundingClientRect().top - line })
  return true
}
