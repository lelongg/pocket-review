import { Link } from 'react-router-dom'
import type { Span } from '../check/log'
import { locations, type Location } from './analysis'

function slice(spans: Span[], from: number, to: number): Span[] {
  const out: Span[] = []
  let pos = 0
  for (const s of spans) {
    const a = pos
    const b = pos + s.text.length
    pos = b
    if (b <= from || a >= to) continue
    out.push({ ...s, text: s.text.slice(Math.max(0, from - a), Math.min(s.text.length, to - a)) })
  }
  return out
}

function render(spans: Span[], key: string) {
  return spans.map((s, i) => (
    <span key={`${key}-${i}`} className={s.cls} style={s.style}>
      {s.text}
    </span>
  ))
}

export function LogText({ spans, text, files, href }: { spans: Span[]; text: string; files: string[]; href: (loc: Location) => string }) {
  const locs = locations(text, files)
  if (!locs.length) return <>{spans.length ? render(spans, 's') : '\u00a0'}</>
  const parts = []
  let at = 0
  for (const [i, loc] of locs.entries()) {
    if (loc.start > at) parts.push(...render(slice(spans, at, loc.start), `p${i}`))
    parts.push(
      <Link key={`l${i}`} className="lg-loc" to={href(loc)} onClick={(e) => e.stopPropagation()}>
        {render(slice(spans, loc.start, loc.end), `l${i}`)}
      </Link>,
    )
    at = loc.end
  }
  if (at < text.length) parts.push(...render(slice(spans, at, text.length), 'tail'))
  return <>{parts}</>
}
