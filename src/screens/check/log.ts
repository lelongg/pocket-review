export type LineKind = 'plain' | 'error' | 'warning' | 'notice' | 'command' | 'debug'

export interface Span {
  text: string
  cls?: string
  style?: { color?: string; background?: string }
}

export interface LogLine {
  index: number
  kind: LineKind
  text: string
  spans: Span[]
  group: number
}

export interface LogGroup {
  id: number
  title: string
}

export interface LogStep {
  id: number
  title: string
  lines: LogLine[]
  groups: LogGroup[]
  errors: number
  warnings: number
}

const STAMP = /^\uFEFF?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/
const MARK = /^##\[(group|endgroup|error|warning|notice|debug|command|section)\](.*)$/
const ESC = new RegExp(String.fromCharCode(27) + '\\[([\\d;]*)([A-Za-z])', 'g')

const BASIC = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']

function xterm(n: number): string {
  if (n < 16) return `var(--ansi-${n < 8 ? '' : 'bright-'}${BASIC[n % 8]})`
  if (n >= 232) {
    const v = 8 + (n - 232) * 10
    return `rgb(${v},${v},${v})`
  }
  const c = n - 16
  const lvl = (x: number) => (x === 0 ? 0 : 55 + x * 40)
  return `rgb(${lvl(Math.floor(c / 36))},${lvl(Math.floor(c / 6) % 6)},${lvl(c % 6)})`
}

interface Sgr {
  fg?: string
  bg?: string
  bold?: boolean
  dim?: boolean
  italic?: boolean
  underline?: boolean
}

function applySgr(state: Sgr, params: string): Sgr {
  const codes = params === '' ? [0] : params.split(';').map((p) => Number(p) || 0)
  let s = { ...state }
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i]
    if (c === 0) s = {}
    else if (c === 1) s.bold = true
    else if (c === 2) s.dim = true
    else if (c === 3) s.italic = true
    else if (c === 4) s.underline = true
    else if (c === 22) s.bold = s.dim = false
    else if (c === 23) s.italic = false
    else if (c === 24) s.underline = false
    else if (c >= 30 && c <= 37) s.fg = xterm(c - 30)
    else if (c >= 90 && c <= 97) s.fg = xterm(c - 90 + 8)
    else if (c === 39) s.fg = undefined
    else if (c >= 40 && c <= 47) s.bg = xterm(c - 40)
    else if (c >= 100 && c <= 107) s.bg = xterm(c - 100 + 8)
    else if (c === 49) s.bg = undefined
    else if (c === 38 || c === 48) {
      let color: string | undefined
      if (codes[i + 1] === 5) {
        color = xterm(codes[i + 2] ?? 0)
        i += 2
      } else if (codes[i + 1] === 2) {
        color = `rgb(${codes[i + 2] ?? 0},${codes[i + 3] ?? 0},${codes[i + 4] ?? 0})`
        i += 4
      }
      if (c === 38) s.fg = color
      else s.bg = color
    }
  }
  return s
}

function toSpan(text: string, s: Sgr): Span {
  const cls = [s.bold && 'a-b', s.dim && 'a-d', s.italic && 'a-i', s.underline && 'a-u'].filter(Boolean).join(' ')
  const style = s.fg || s.bg ? { color: s.fg, background: s.bg } : undefined
  return { text, ...(cls ? { cls } : {}), ...(style ? { style } : {}) }
}

function ansi(raw: string, state: { sgr: Sgr }): { plain: string; spans: Span[] } {
  const spans: Span[] = []
  let plain = ''
  let last = 0
  ESC.lastIndex = 0
  for (let m = ESC.exec(raw); m; m = ESC.exec(raw)) {
    if (m.index > last) {
      const t = raw.slice(last, m.index)
      spans.push(toSpan(t, state.sgr))
      plain += t
    }
    if (m[2] === 'm') state.sgr = applySgr(state.sgr, m[1])
    last = m.index + m[0].length
  }
  if (last < raw.length) {
    const t = raw.slice(last)
    spans.push(toSpan(t, state.sgr))
    plain += t
  }
  return { plain, spans }
}

const STEP = /^(Run|Post Run|Post) /
const TAIL: Record<string, string> = { 'Post job cleanup.': 'Post job cleanup', 'Cleaning up orphan processes': 'Complete job' }

export function parseLog(source: string): LogStep[] {
  const steps: LogStep[] = []
  const state = { sgr: {} as Sgr }
  let step: LogStep = { id: 0, title: 'Set up job', lines: [], groups: [], errors: 0, warnings: 0 }
  let group = -1
  let groupCount = 0
  let index = 0
  const raw = source.replace(/\r\n?/g, '\n').split('\n')
  if (raw.length && raw[raw.length - 1] === '') raw.pop()
  for (const r of raw) {
    const body = r.replace(STAMP, '')
    const mark = MARK.exec(body)
    let kind: LineKind = 'plain'
    let content = body
    if (mark) {
      const [, tag, rest] = mark
      if (tag === 'group' || tag === 'section') {
        const title = ansi(rest, { sgr: {} }).plain.trim() || 'Details'
        if (STEP.test(title)) {
          if (step.lines.length) steps.push(step)
          step = { id: steps.length, title, lines: [], groups: [], errors: 0, warnings: 0 }
          state.sgr = {}
        }
        group = groupCount++
        step.groups.push({ id: group, title: STEP.test(title) ? 'Command' : title })
        continue
      }
      if (tag === 'endgroup') {
        group = -1
        continue
      }
      kind = tag as LineKind
      content = rest
    } else if (TAIL[body]) {
      if (step.lines.length) steps.push(step)
      step = { id: steps.length, title: TAIL[body], lines: [], groups: [], errors: 0, warnings: 0 }
      group = -1
      state.sgr = {}
    } else if (body.startsWith('[command]')) {
      kind = 'command'
      content = body.slice(9)
    }
    const { plain, spans } = ansi(content, state)
    if (kind === 'error') step.errors++
    if (kind === 'warning') step.warnings++
    step.lines.push({ index: index++, kind, text: plain, spans, group: kind === 'error' || kind === 'warning' ? -1 : group })
  }
  if (step.lines.length) steps.push(step)
  return steps.map((s, id) => ({ ...s, id }))
}

export function stepText(s: LogStep): string {
  return [s.title, ...s.lines.map((l) => (l.kind === 'error' ? `Error: ${l.text}` : l.kind === 'warning' ? `Warning: ${l.text}` : l.text))].join('\n')
}
