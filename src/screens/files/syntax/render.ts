export interface RawSpan {
  start: number
  end: number
  capture: string
  pattern_index: number
  firstWins?: boolean
}

export interface HighlightEntry {
  name: string
  tag: string
}

interface Tagged {
  start: number
  end: number
  tag: string
}

const UNSTYLED = new Set(['none', 'nospell', 'spell', 'text', 'markup'])

export function tagTable(entries: readonly HighlightEntry[]): (capture: string) => string | null {
  const byName = new Map(entries.map((e) => [e.name, e.tag]))
  const cache = new Map<string, string | null>()
  return (capture) => {
    const hit = cache.get(capture)
    if (hit !== undefined) return hit
    let tag: string | null = null
    for (let name = capture; name; name = name.slice(0, Math.max(0, name.lastIndexOf('.')))) {
      if (UNSTYLED.has(name)) break
      const t = byName.get(name)
      if (t !== undefined) {
        tag = t || null
        break
      }
    }
    cache.set(capture, tag)
    return tag
  }
}

export function spansToHtml(
  source: string,
  raw: readonly RawSpan[],
  tagOf: (capture: string) => string | null,
): string {
  const byRange = new Map<string, RawSpan>()
  for (const span of raw) {
    const key = `${span.start}:${span.end}`
    const existing = byRange.get(key)
    if (!existing) {
      byRange.set(key, span)
      continue
    }
    const styled = tagOf(span.capture) != null
    const existingStyled = tagOf(existing.capture) != null
    const replace =
      styled !== existingStyled
        ? styled
        : span.firstWins
          ? span.pattern_index < existing.pattern_index
          : span.pattern_index >= existing.pattern_index
    if (replace) byRange.set(key, span)
  }

  const normalized: Tagged[] = []
  for (const span of byRange.values()) {
    const tag = tagOf(span.capture)
    if (tag && span.end > span.start) normalized.push({ start: span.start, end: span.end, tag })
  }
  normalized.sort((a, b) => a.start - b.start || a.end - b.end)
  const spans: Tagged[] = []
  for (const span of normalized) {
    const last = spans[spans.length - 1]
    if (last && last.tag === span.tag && span.start <= last.end) last.end = Math.max(last.end, span.end)
    else spans.push({ ...span })
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end)

  const events: [number, boolean, number][] = []
  spans.forEach((s, i) => {
    events.push([s.start, true, i], [s.end, false, i])
  })
  events.sort((a, b) => a[0] - b[0] || Number(a[1]) - Number(b[1]))

  let html = ''
  let last = 0
  const stack: number[] = []
  const emit = (to: number) => {
    const text = escapeHtml(source.slice(last, to))
    const top = stack[stack.length - 1]
    html += top === undefined ? text : `<a-${spans[top].tag}>${text}</a-${spans[top].tag}>`
    last = to
  }
  for (const [pos, isStart, i] of events) {
    if (pos > last && pos <= source.length) emit(pos)
    if (isStart) stack.push(i)
    else {
      const at = stack.lastIndexOf(i)
      if (at >= 0) stack.splice(at, 1)
    }
  }
  if (last < source.length) emit(source.length)
  return html
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
