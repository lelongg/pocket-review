import type { DiffLine, Hunk } from '../patch.ts'
import type { FoldRange } from './ranges.ts'

export type Primary = 'new' | 'old'

export function linePositions(hunks: Hunk[], count: number, primary: Primary): Float64Array {
  const pos = new Float64Array(count)
  for (const h of hunks) {
    let prev = (primary === 'new' ? h.newFirst : h.oldFirst) - 1
    for (const l of h.lines) {
      const n = primary === 'new' ? l.newNo : l.oldNo
      if (n != null) {
        pos[l.index] = n
        prev = n
      } else pos[l.index] = prev + 0.5
    }
  }
  return pos
}

export function primaryLine(line: DiffLine, primary: Primary): number | null {
  return primary === 'new' ? (line.kind === 'del' ? null : line.newNo) : line.kind === 'add' ? null : line.oldNo
}

export function covers(r: FoldRange, pos: number): boolean {
  return pos > r.start && pos < r.hideTo + 1
}

export class Folding {
  readonly outer: FoldRange[]
  private starts: Map<number, FoldRange>

  constructor(active: FoldRange[]) {
    const sorted = [...active].sort((a, b) => a.start - b.start || b.hideTo - a.hideTo)
    const outer: FoldRange[] = []
    let reach = -Infinity
    for (const r of sorted) {
      if (r.start < reach) continue
      outer.push(r)
      reach = r.hideTo + 1
    }
    this.outer = outer
    this.starts = new Map(outer.map((r) => [r.start, r]))
  }

  private around(pos: number): FoldRange | undefined {
    const o = this.outer
    let lo = 0
    let hi = o.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (o[mid].start < pos) lo = mid + 1
      else hi = mid - 1
    }
    return hi >= 0 && covers(o[hi], pos) ? o[hi] : undefined
  }

  hidden(pos: number): boolean {
    return !!this.around(pos)
  }

  hidesSpan(from: number, to: number): boolean {
    const r = this.around(from)
    return !!r && covers(r, to)
  }

  headerAt(pos: number): FoldRange | undefined {
    return this.starts.get(pos)
  }
}
