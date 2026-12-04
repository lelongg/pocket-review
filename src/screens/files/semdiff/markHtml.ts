import type { Range } from './engine'

const PART_RE = /<\/?[a-zA-Z][^>]*>|&[#\w]+;|[^<&]+|[<&]/g

export function markHtml(html: string, ranges: Range[], cls = 'dx'): string {
  if (!ranges.length) return html
  let out = ''
  let pos = 0
  let r = 0
  let open = false
  const openMark = `<mark class="${cls}">`
  const sync = () => {
    while (r < ranges.length && pos >= ranges[r][1]) r++
    const inside = r < ranges.length && pos >= ranges[r][0]
    if (inside && !open) {
      out += openMark
      open = true
    } else if (!inside && open) {
      out += '</mark>'
      open = false
    }
  }
  for (const m of html.matchAll(PART_RE)) {
    const part = m[0]
    if (part[0] === '<' && part.length > 1) {
      if (open) out += '</mark>'
      out += part
      if (open) out += openMark
      continue
    }
    if (part[0] === '&' && part.length > 1) {
      sync()
      out += part
      pos++
      continue
    }
    for (const ch of part) {
      sync()
      out += ch === '<' ? '&lt;' : ch === '&' ? '&amp;' : ch
      pos += ch.length
    }
  }
  if (open) out += '</mark>'
  return out
}

export function dropHtml(html: string, count: number): string {
  if (count <= 0) return html
  let out = ''
  let left = count
  for (const m of html.matchAll(PART_RE)) {
    const part = m[0]
    if (left <= 0 || (part[0] === '<' && part.length > 1)) {
      out += part
      continue
    }
    if (part[0] === '&' && part.length > 1) {
      left--
      continue
    }
    const chars = [...part]
    let k = 0
    while (k < chars.length && left > 0) left -= chars[k++].length
    out += chars.slice(k).join('').replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'))
  }
  return out
}

export function markText(text: string, ranges: Range[]): (string | { mark: string })[] {
  const out: (string | { mark: string })[] = []
  let pos = 0
  for (const [a, b] of ranges) {
    if (a > pos) out.push(text.slice(pos, a))
    out.push({ mark: text.slice(a, b) })
    pos = b
  }
  if (pos < text.length) out.push(text.slice(pos))
  return out
}
