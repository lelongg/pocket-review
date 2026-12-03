import type { Side } from '../../review/store'

export type LineKind = 'add' | 'del' | 'ctx'

export interface DiffLine {
  kind: LineKind
  oldNo: number | null
  newNo: number | null
  text: string
  hunk: number
  index: number
  noNewline?: boolean
}

export interface Hunk {
  header: string
  section: string
  oldStart: number
  newStart: number
  oldFirst: number
  oldLast: number
  newFirst: number
  newLast: number
  lines: DiffLine[]
}

export interface Gap {
  index: number
  oldFrom: number
  newFrom: number
  size: number | null
}

export interface ParsedPatch {
  hunks: Hunk[]
  lines: DiffLine[]
  maxLineNo: number
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/

export function parsePatch(patch: string): ParsedPatch {
  const hunks: Hunk[] = []
  const lines: DiffLine[] = []
  let current: Hunk | null = null
  let oldNo = 0
  let newNo = 0
  const raw = patch.split('\n')
  if (raw.length && raw[raw.length - 1] === '') raw.pop()
  for (const text of raw) {
    const m = HUNK_RE.exec(text)
    if (m) {
      oldNo = Number(m[1])
      newNo = Number(m[3])
      const oldCount = m[2] === undefined ? 1 : Number(m[2])
      const newCount = m[4] === undefined ? 1 : Number(m[4])
      const oldFirst = oldCount === 0 ? oldNo + 1 : oldNo
      const newFirst = newCount === 0 ? newNo + 1 : newNo
      current = {
        header: text,
        section: m[5] ?? '',
        oldStart: oldNo,
        newStart: newNo,
        oldFirst,
        oldLast: oldFirst + oldCount - 1,
        newFirst,
        newLast: newFirst + newCount - 1,
        lines: [],
      }
      hunks.push(current)
      continue
    }
    if (!current) continue
    if (text.startsWith('\\')) {
      const prev = current.lines[current.lines.length - 1]
      if (prev) prev.noNewline = true
      continue
    }
    const sign = text[0]
    const body = text.slice(1)
    const base = { hunk: hunks.length - 1, index: lines.length, text: body }
    let line: DiffLine
    if (sign === '+') line = { ...base, kind: 'add', oldNo: null, newNo: newNo++ }
    else if (sign === '-') line = { ...base, kind: 'del', oldNo: oldNo++, newNo: null }
    else line = { ...base, kind: 'ctx', oldNo: oldNo++, newNo: newNo++, text: sign === ' ' ? body : text }
    current.lines.push(line)
    lines.push(line)
  }
  return { hunks, lines, maxLineNo: Math.max(oldNo, newNo, 1) }
}

export function lineSide(line: DiffLine): Side {
  return line.kind === 'del' ? 'LEFT' : 'RIGHT'
}

export function lineNumber(line: DiffLine): number {
  return (line.kind === 'del' ? line.oldNo : line.newNo) ?? 0
}

export function lineKeys(line: DiffLine): string[] {
  if (line.kind === 'add') return [`RIGHT:${line.newNo}`]
  if (line.kind === 'del') return [`LEFT:${line.oldNo}`]
  return [`RIGHT:${line.newNo}`, `LEFT:${line.oldNo}`]
}

export function anchorKey(side: Side, line: number): string {
  return `${side}:${line}`
}

export function computeGaps(hunks: Hunk[], newTotal: number | null): Gap[] {
  const gaps: Gap[] = []
  for (let i = 0; i <= hunks.length; i++) {
    const prev = hunks[i - 1]
    const next = hunks[i]
    const newFrom = prev ? prev.newLast + 1 : 1
    const oldFrom = prev ? prev.oldLast + 1 : 1
    const newTo = next ? next.newFirst - 1 : newTotal
    gaps.push({ index: i, oldFrom, newFrom, size: newTo == null ? null : Math.max(0, newTo - newFrom + 1) })
  }
  return gaps
}
