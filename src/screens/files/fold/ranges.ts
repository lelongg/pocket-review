export interface FoldRange {
  start: number
  hideTo: number
}

export const MIN_HIDDEN = 3

export class FoldCollector {
  private best = new Map<number, number>()

  add(start: number, hideTo: number) {
    if (hideTo - start < MIN_HIDDEN) return
    const cur = this.best.get(start)
    if (cur == null || hideTo > cur) this.best.set(start, hideTo)
  }

  ranges(): FoldRange[] {
    return [...this.best].sort((a, b) => a[0] - b[0]).map(([start, hideTo]) => ({ start, hideTo }))
  }
}

const CLOSER_ONLY = /^[\s)\]}>'"`;,]*$/

export function closerOnly(prefix: string): boolean {
  return CLOSER_ONLY.test(prefix)
}
