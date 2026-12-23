import { useEffect, useState, type RefObject } from 'react'

const SETTLE_MS = 200

export interface SelectedLines {
  from: number
  to: number
}

function selectedLines(root: HTMLElement): SelectedLines | null {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null
  const range = sel.getRangeAt(0)
  if (!range.intersectsNode(root)) return null
  const hits: number[] = []
  for (const row of root.querySelectorAll<HTMLElement>('.dl[data-i]')) {
    const code = row.querySelector('.dl-code')
    if (!code || !range.intersectsNode(code) || getComputedStyle(row).visibility === 'hidden') continue
    const part = document.createRange()
    part.selectNodeContents(code)
    const empty = !part.toString()
    if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset)
    if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset)
    if (empty || part.toString()) hits.push(Number(row.dataset.i))
  }
  return hits.length ? { from: Math.min(...hits), to: Math.max(...hits) } : null
}

export function useSelectedLines(ref: RefObject<HTMLElement | null>): [SelectedLines | null, () => void] {
  const [lines, setLines] = useState<SelectedLines | null>(null)
  useEffect(() => {
    if (!window.matchMedia('(pointer: coarse)').matches) return
    let timer = 0
    const update = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const next = ref.current && selectedLines(ref.current)
        setLines((cur) => (cur?.from === next?.from && cur?.to === next?.to ? cur : (next ?? null)))
      }, SETTLE_MS)
    }
    document.addEventListener('selectionchange', update)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('selectionchange', update)
    }
  }, [ref])
  const clear = () => {
    window.getSelection()?.removeAllRanges()
    setLines(null)
  }
  return [lines, clear]
}
