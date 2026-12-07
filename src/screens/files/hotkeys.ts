import type { RefObject } from 'react'
import { scrollToNextChange, useHotkeys } from '../../lib/hotkeys'

function readerTop(root: HTMLElement | null): number {
  const head = root?.querySelector('.reader-head')
  return head ? head.getBoundingClientRect().bottom : 0
}

export function useFilesHotkeys(o: {
  enabled: boolean
  reading: boolean
  onPrev: () => void
  onNext: () => void
  onViewedNext: () => void
  onToggleViewed: () => void
  onList: () => void
  onReview: () => void
  onWrap: () => void
  rootRef: RefObject<HTMLElement | null>
}) {
  const change = (dir: 1 | -1) => {
    const root = o.rootRef.current
    if (!scrollToNextChange(root?.querySelector('.reader-body') as HTMLElement | null, dir, readerTop(root))) {
      if (dir > 0) o.onNext()
    }
  }
  const focusFilter = () => o.rootRef.current?.querySelector<HTMLInputElement>('.flist-search input')?.focus()
  useHotkeys(
    {
      j: o.onNext,
      k: o.onPrev,
      ']': o.onNext,
      '[': o.onPrev,
      n: () => change(1),
      p: () => change(-1),
      v: o.onViewedNext,
      x: o.onToggleViewed,
      b: o.onList,
      r: o.onReview,
      w: o.onWrap,
      '/': focusFilter,
      f: focusFilter,
    },
    o.enabled,
  )
}
