import { matchSequences } from './myers'
import { isTrivialLine, tokenizeLine, type Token } from './tokenize'

export type Range = [number, number]

export type LineState = 'moved' | 'reformat'

export interface InputLine {
  kind: 'add' | 'del' | 'ctx'
  text: string
  hunk: number
  oldNo: number | null
  newNo: number | null
}

export interface SemDiff {
  marks: Map<number, Range[]>
  state: Map<number, LineState>
  pair: Map<number, number>
  moved: Map<number, number>
}

const MOVE_MIN_LINES = 3
const MOVE_MIN_TOKENS = 12
const PAIR_MIN_SIM = 0.4
const DENSE = 0.65
const MAX_ALIGN_CELLS = 250_000
const MAX_GROUP_CELLS = 40_000
const MAX_GROUP = 12

interface Block {
  dels: number[]
  adds: number[]
}

function blocksOf(lines: InputLine[]): Block[] {
  const out: Block[] = []
  let cur: Block | null = null
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (l.kind === 'ctx' || (cur && lines[i - 1].hunk !== l.hunk)) cur = null
    if (l.kind === 'ctx') continue
    if (!cur) {
      cur = { dels: [], adds: [] }
      out.push(cur)
    }
    ;(l.kind === 'del' ? cur.dels : cur.adds).push(i)
  }
  return out
}

function common(a: Token[], b: Token[]): number {
  const counts = new Map<string, number>()
  for (const t of a) counts.set(t.text, (counts.get(t.text) ?? 0) + 1)
  let n = 0
  for (const t of b) {
    const c = counts.get(t.text)
    if (c) {
      n++
      counts.set(t.text, c - 1)
    }
  }
  return n
}

interface Group {
  dels: number[]
  adds: number[]
}

function alignGroups(dels: number[], adds: number[], toks: Map<number, Token[]>): Group[] {
  const n = dels.length
  const m = adds.length
  const a = dels.map((i) => toks.get(i)!)
  const b = adds.map((i) => toks.get(i)!)
  const gain = (x: Token[], y: Token[]) => {
    if (!x.length || !y.length) return -1
    const c = common(x, y)
    if ((2 * c) / (x.length + y.length) < PAIR_MIN_SIM) return -1
    const g = c - 0.5 * (x.length + y.length - 2 * c)
    return g > 0 ? g : -1
  }
  if (n * m > MAX_ALIGN_CELLS) {
    const out: Group[] = []
    for (let i = 0; i < Math.min(n, m); i++) if (gain(a[i], b[i]) > 0) out.push({ dels: [dels[i]], adds: [adds[i]] })
    return out
  }
  const K = n * m > MAX_GROUP_CELLS ? 1 : MAX_GROUP
  const W = m + 1
  const score = new Float64Array((n + 1) * W)
  const from = new Int32Array((n + 1) * W)
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      if (i === 0 && j === 0) continue
      let best = -Infinity
      let how = 0
      if (i > 0 && score[(i - 1) * W + j] > best) [best, how] = [score[(i - 1) * W + j], 1]
      if (j > 0 && score[i * W + j - 1] > best) [best, how] = [score[i * W + j - 1], 2]
      if (i > 0 && j > 0) {
        let acc: Token[] = []
        for (let k = 1; k <= K && j - k >= 0; k++) {
          acc = b[j - k].concat(acc)
          const g = gain(a[i - 1], acc)
          if (g > 0 && score[(i - 1) * W + j - k] + g > best) [best, how] = [score[(i - 1) * W + j - k] + g, 2 + 2 * k - 1]
        }
        acc = []
        for (let k = 2; k <= K && i - k >= 0; k++) {
          if (k === 2) acc = a[i - 1]
          acc = a[i - k].concat(acc)
          const g = gain(acc, b[j - 1])
          if (g > 0 && score[(i - k) * W + j - 1] + g > best) [best, how] = [score[(i - k) * W + j - 1] + g, 2 + 2 * k]
        }
      }
      score[i * W + j] = best
      from[i * W + j] = how
    }
  }
  const out: Group[] = []
  let i = n
  let j = m
  while (i > 0 || j > 0) {
    const how = from[i * W + j]
    if (how === 1) i--
    else if (how === 2) j--
    else if (how % 2 === 1) {
      const k = (how - 1) / 2
      out.push({ dels: [dels[i - 1]], adds: adds.slice(j - k, j) })
      i--
      j -= k
    } else {
      const k = (how - 2) / 2
      out.push({ dels: dels.slice(i - k, i), adds: [adds[j - 1]] })
      i -= k
      j--
    }
  }
  return out.reverse()
}

function cleanup(a: Token[], m: Int32Array): void {
  for (let i = 0; i < m.length; i++) {
    const j = m[i]
    if (j < 0 || a[i].text.length > 1 || /[\p{L}\p{N}_$]/u.test(a[i].text)) continue
    const prevChanged = i > 0 && a[i - 1].line === a[i].line && (m[i - 1] < 0 || m[i - 1] !== j - 1)
    const nextChanged = i + 1 < m.length && a[i + 1].line === a[i].line && (m[i + 1] < 0 || m[i + 1] !== j + 1)
    if (prevChanged && nextChanged) m[i] = -1
  }
}

function rangesByLine(tokens: Token[], changed: boolean[]): Map<number, Range[]> {
  const out = new Map<number, Range[]>()
  for (let i = 0; i < tokens.length; i++) {
    if (!changed[i]) continue
    const t = tokens[i]
    const list = out.get(t.line) ?? []
    const last = list[list.length - 1]
    if (last && changed[i - 1] && tokens[i - 1].line === t.line) last[1] = t.end
    else list.push([t.start, t.end])
    out.set(t.line, list)
  }
  return out
}

function markPair(a: Token[], b: Token[]): { da: Range[]; db: Range[] } {
  const m =
    matchSequences(
      a.map((t) => t.text),
      b.map((t) => t.text),
    ) ?? new Int32Array(a.length).fill(-1)
  cleanup(a, m)
  const hit = new Array<boolean>(b.length).fill(false)
  for (const j of m) if (j >= 0) hit[j] = true
  return { da: rangesByLine(a, Array.from(m, (j) => j < 0)).get(a[0]?.line) ?? [], db: rangesByLine(b, hit.map((h) => !h)).get(b[0]?.line) ?? [] }
}

function lineTokens(lines: InputLine[], i: number): Token[] {
  const out: Token[] = []
  tokenizeLine(lines[i].text, i, out)
  return out
}

function diffGroup(g: Group, toks: Map<number, Token[]>, marks: Map<number, Range[]>, state: Map<number, LineState>, pair: Map<number, number>) {
  const a = g.dels.flatMap((i) => toks.get(i)!)
  const b = g.adds.flatMap((i) => toks.get(i)!)
  const m =
    matchSequences(
      a.map((t) => t.text),
      b.map((t) => t.text),
    ) ?? new Int32Array(a.length).fill(-1)
  cleanup(a, m)
  const hit = new Array<boolean>(b.length).fill(false)
  const votes = new Map<number, Map<number, number>>()
  const vote = (x: number, y: number) => {
    const v = votes.get(x) ?? new Map<number, number>()
    v.set(y, (v.get(y) ?? 0) + 1)
    votes.set(x, v)
  }
  m.forEach((j, i) => {
    if (j < 0) return
    hit[j] = true
    vote(a[i].line, b[j].line)
    vote(b[j].line, a[i].line)
  })
  for (const x of [...g.dels, ...g.adds]) {
    let best = -1
    let n = 0
    for (const [y, c] of votes.get(x) ?? []) if (c > n) [best, n] = [y, c]
    pair.set(x, best >= 0 ? best : g.dels.includes(x) ? g.adds[0] : g.dels[0])
  }
  const aChanged = Array.from(m, (j) => j < 0)
  const bChanged = hit.map((h) => !h)
  const ra = rangesByLine(a, aChanged)
  const rb = rangesByLine(b, bChanged)
  const count = (flags: boolean[], tokens: Token[], line: number) => {
    let c = 0
    let t = 0
    tokens.forEach((tok, i) => {
      if (tok.line !== line) return
      t++
      if (flags[i]) c++
    })
    return [c, t]
  }
  const dense = (c: number, t: number) => t > 0 && c / t > DENSE
  if (g.dels.length === 1 && g.adds.length === 1) {
    const [dc, dt] = count(aChanged, a, g.dels[0])
    const [ac, at] = count(bChanged, b, g.adds[0])
    if (dc === 0 && ac === 0) {
      state.set(g.dels[0], 'reformat')
      state.set(g.adds[0], 'reformat')
      return
    }
    if (dense(dc, dt) && dense(ac, at)) return
    if (ra.has(g.dels[0])) marks.set(g.dels[0], ra.get(g.dels[0])!)
    if (rb.has(g.adds[0])) marks.set(g.adds[0], rb.get(g.adds[0])!)
    return
  }
  for (const [lines, flags, tokens, ranges] of [
    [g.dels, aChanged, a, ra],
    [g.adds, bChanged, b, rb],
  ] as const) {
    for (const x of lines) {
      const [c, t] = count(flags, tokens, x)
      if (t > 0 && c === 0) state.set(x, 'reformat')
      else if (!dense(c, t) && ranges.has(x)) marks.set(x, ranges.get(x)!)
    }
  }
}

export function computeSemDiff(lines: InputLine[]): SemDiff {
  const marks = new Map<number, Range[]>()
  const state = new Map<number, LineState>()
  const pair = new Map<number, number>()
  const moved = new Map<number, number>()
  const toks = new Map<number, Token[]>()
  for (let i = 0; i < lines.length; i++) if (lines[i].kind !== 'ctx') toks.set(i, lineTokens(lines, i))

  for (const block of blocksOf(lines)) {
    if (!block.dels.length || !block.adds.length) continue
    for (const g of alignGroups(block.dels, block.adds, toks)) diffGroup(g, toks, marks, state, pair)
  }

  detectMoves(lines, toks, marks, state, pair, moved)
  return { marks, state, pair, moved }
}

function detectMoves(
  lines: InputLine[],
  toks: Map<number, Token[]>,
  marks: Map<number, Range[]>,
  state: Map<number, LineState>,
  pair: Map<number, number>,
  moved: Map<number, number>,
): void {
  const key = (i: number) => toks.get(i)!.map((t) => t.text).join('\u0001')
  const dels: number[] = []
  const adds: number[] = []
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (l.kind === 'ctx' || state.has(i) || !toks.get(i)!.length) continue
    const p = pair.get(i)
    if (p != null && key(p) === key(i)) continue
    ;(l.kind === 'del' ? dels : adds).push(i)
  }
  if (!dels.length || !adds.length) return
  const delKey = dels.map(key)
  const addKey = adds.map(key)
  const byKey = new Map<string, number[]>()
  addKey.forEach((k, j) => byKey.set(k, [...(byKey.get(k) ?? []), j]))
  const similar = (x: number, y: number) => {
    const a = toks.get(x)!
    const b = toks.get(y)!
    return a.length + b.length > 0 && (2 * common(a, b)) / (a.length + b.length) >= 0.6
  }
  const usedA = new Set<number>()
  const usedB = new Set<number>()
  const next = (list: number[], x: number, side: 'oldNo' | 'newNo') => {
    if (x + 1 >= list.length) return false
    const p = lines[list[x]][side]
    const q = lines[list[x + 1]][side]
    return p != null && q != null && q > p && q - p <= 3
  }
  for (let i = 0; i < dels.length; i++) {
    if (usedA.has(i) || isTrivialLine(lines[dels[i]].text)) continue
    let best: { j: number; len: number; n: number; exact: number } | null = null
    for (const j of byKey.get(delKey[i]) ?? []) {
      if (usedB.has(j)) continue
      let exact = 1
      let len = 1
      let n = toks.get(dels[i])!.length
      while (
        next(dels, i + len - 1, 'oldNo') &&
        next(adds, j + len - 1, 'newNo') &&
        !usedA.has(i + len) &&
        !usedB.has(j + len) &&
        (delKey[i + len] === addKey[j + len] || similar(dels[i + len], adds[j + len]))
      ) {
        n += toks.get(dels[i + len])!.length
        if (delKey[i + len] === addKey[j + len]) exact++
        len++
      }
      if (!best || len > best.len) best = { j, len, n, exact }
    }
    if (!best || best.len < MOVE_MIN_LINES || best.n < MOVE_MIN_TOKENS || best.exact * 2 < best.len) continue
    for (let k = 0; k < best.len; k++) {
      const d = dels[i + k]
      const a = adds[best.j + k]
      usedA.add(i + k)
      usedB.add(best.j + k)
      for (const x of [d, a]) {
        const old = pair.get(x)
        if (old != null && pair.get(old) === x) pair.delete(old)
        state.set(x, 'moved')
        marks.delete(x)
      }
      if (delKey[i + k] !== addKey[best.j + k]) {
        const { da, db } = markPair(toks.get(d)!, toks.get(a)!)
        if (da.length) marks.set(d, da)
        if (db.length) marks.set(a, db)
      }
      pair.set(d, a)
      pair.set(a, d)
      moved.set(d, lines[a].newNo ?? 0)
      moved.set(a, lines[d].oldNo ?? 0)
    }
    i += best.len - 1
  }
}
