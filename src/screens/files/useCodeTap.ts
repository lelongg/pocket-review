import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { CodeTap } from '../../nav'
import { identifierPattern } from './syntax/languages'

const LONG_PRESS_MS = 450

interface Caret {
  node: Node
  offset: number
}

function caretAt(x: number, y: number): Caret | null {
  const d = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y)
    return p ? { node: p.offsetNode, offset: p.offset } : null
  }
  if (d.caretRangeFromPoint) {
    const r = d.caretRangeFromPoint(x, y)
    return r ? { node: r.startContainer, offset: r.startOffset } : null
  }
  return null
}

function rangeFor(root: HTMLElement, start: number, end: number): Range | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let pos = 0
  let started = false
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const len = n.textContent?.length ?? 0
    if (!started && start <= pos + len) {
      range.setStart(n, start - pos)
      started = true
    }
    if (started && end <= pos + len) {
      range.setEnd(n, end - pos)
      return range
    }
    pos += len
  }
  return null
}

export function wordAt(code: HTMLElement, x: number, y: number, ident: RegExp) {
  const caret = caretAt(x, y)
  if (!caret || !code.contains(caret.node)) return null
  const pre = document.createRange()
  pre.setStart(code, 0)
  pre.setEnd(caret.node, caret.offset)
  const text = code.textContent ?? ''
  let i = pre.toString().length
  if (!ident.test(text[i] ?? '')) {
    if (!ident.test(text[i - 1] ?? '')) return null
    i--
  }
  let s = i
  let e = i + 1
  while (s > 0 && ident.test(text[s - 1])) s--
  while (e < text.length && ident.test(text[e])) e++
  const word = text.slice(s, e)
  if (!/[A-Za-z_$]/.test(word)) return null
  const range = rangeFor(code, s, e)
  if (!range) return null
  const inside = Array.from(range.getClientRects()).some(
    (r) => x >= r.left - 3 && x <= r.right + 3 && y >= r.top - 3 && y <= r.bottom + 3,
  )
  return inside ? { start: s, word, range } : null
}

let flashTimer = 0

function highlights() {
  const css = globalThis.CSS as (typeof CSS & { highlights?: Map<string, unknown> }) | undefined
  const H = (globalThis as { Highlight?: new (...r: Range[]) => unknown }).Highlight
  return css?.highlights && H ? { css: css as typeof css & { highlights: Map<string, unknown> }, H } : null
}

function setHover(range: Range | null) {
  const h = highlights()
  if (!h) return
  if (range) h.css.highlights.set('code-hover', new h.H(range))
  else h.css.highlights.delete('code-hover')
}

function flash(range: Range) {
  const h = highlights()
  if (!h) return
  const { css, H } = h
  css.highlights.set('code-tap', new H(range))
  window.clearTimeout(flashTimer)
  flashTimer = window.setTimeout(() => css.highlights?.delete('code-tap'), 900)
}

export function useCodeTap(
  ref: RefObject<HTMLElement | null>,
  path: string,
  onCodeTap: ((tap: CodeTap) => boolean) | undefined,
) {
  const cbRef = useRef(onCodeTap)
  useLayoutEffect(() => {
    cbRef.current = onCodeTap
  })

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ident = identifierPattern(path)
    let selectedAtDown = false
    const hasSelection = () => {
      const s = window.getSelection()
      return !!s && !s.isCollapsed && s.toString().length > 0
    }
    let downAt = 0
    const down = (e: PointerEvent) => {
      selectedAtDown = hasSelection()
      downAt = e.pointerType === 'touch' ? e.timeStamp : 0
    }
    const click = (e: MouseEvent) => {
      const cb = cbRef.current
      if (!cb || e.defaultPrevented || selectedAtDown || hasSelection() || (downAt && e.timeStamp - downAt > LONG_PRESS_MS)) return
      const code = (e.target as Element | null)?.closest?.<HTMLElement>('.dl-code')
      const row = code?.parentElement
      if (!code || !row) return
      const right = !!row.dataset.n && !row.classList.contains('dl-del')
      const line = Number(right ? row.dataset.n : row.dataset.o)
      if (!line) return
      const hit = wordAt(code, e.clientX, e.clientY, ident)
      if (!hit) return
      if (cb({ path, side: right ? 'RIGHT' : 'LEFT', line, column: hit.start, word: hit.word })) flash(hit.range)
    }
    let frame = 0
    let hovered = ''
    const clearHover = () => {
      if (!hovered) return
      hovered = ''
      setHover(null)
      el.classList.remove('is-word-hover')
    }
    const move = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.buttons) return clearHover()
      const { clientX, clientY, target } = e
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!cbRef.current) return clearHover()
        const code = (target as Element | null)?.closest?.<HTMLElement>('.dl-code')
        const hit = code ? wordAt(code, clientX, clientY, ident) : null
        if (!hit) return clearHover()
        const key = `${code!.parentElement?.dataset.i}:${hit.start}`
        if (key === hovered) return
        hovered = key
        setHover(hit.range)
        el.classList.add('is-word-hover')
      })
    }
    el.addEventListener('pointerdown', down, { passive: true })
    el.addEventListener('click', click)
    el.addEventListener('pointermove', move, { passive: true })
    el.addEventListener('pointerleave', clearHover)
    return () => {
      cancelAnimationFrame(frame)
      clearHover()
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('click', click)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerleave', clearHover)
    }
  }, [ref, path])
}
