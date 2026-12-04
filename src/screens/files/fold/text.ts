import { closerOnly, FoldCollector, type FoldRange } from './ranges.ts'

const TOKEN_RE = /<(\/?)([a-zA-Z][\w-]*)([^>]*)>|[^<]+/g
const MASK_TAGS = new Set(['a-c', 'a-cd', 'a-s', 'a-ss', 'a-se', 'a-ch', 'a-cs', 'a-rx', 'a-tl'])
const COMMENT_TAGS = new Set(['a-c', 'a-cd'])
const HLJS_MASK = /hljs-(comment|string|regexp|quote|meta-string)/
const HLJS_COMMENT = /hljs-(comment|quote)/
const INDENT_LANGS = new Set(['python', 'yaml', 'haskell', 'elm', 'fsharp'])
const PROSE_LANGS = new Set(['markdown', 'asciidoc'])
const PAIRS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

interface Line {
  raw: string
  code: string
  comment: boolean
}

function decode(s: string): string {
  return s.includes('&') ? s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&') : s
}

function scan(html: string): Line {
  const stack: { mask: boolean; comment: boolean }[] = []
  let raw = ''
  let code = ''
  let commentChars = 0
  for (const m of html.matchAll(TOKEN_RE)) {
    if (m[2]) {
      if (m[1]) stack.pop()
      else {
        const tag = m[2].toLowerCase()
        const attrs = m[3] ?? ''
        const top = stack[stack.length - 1]
        stack.push({
          mask: !!top?.mask || MASK_TAGS.has(tag) || HLJS_MASK.test(attrs),
          comment: !!top?.comment || COMMENT_TAGS.has(tag) || HLJS_COMMENT.test(attrs),
        })
      }
      continue
    }
    const text = decode(m[0])
    raw += text
    const top = stack[stack.length - 1]
    if (top?.comment) commentChars += text.trim().length
    code += top?.mask ? ' '.repeat(text.length) : text
  }
  return { raw, code, comment: commentChars > 0 && code.trim() === '' }
}

function indentOf(s: string): number {
  let n = 0
  for (const ch of s) {
    if (ch === ' ') n++
    else if (ch === '\t') n += 4
    else break
  }
  return n
}

function brackets(lines: Line[], out: FoldCollector) {
  const stack: { ch: string; line: number }[] = []
  lines.forEach((l, i) => {
    const code = l.code
    for (let c = 0; c < code.length; c++) {
      const ch = code[c]
      if (ch === '(' || ch === '[' || ch === '{') stack.push({ ch, line: i })
      else if (ch === ')' || ch === ']' || ch === '}') {
        const want = PAIRS[ch]
        let k = stack.length - 1
        while (k >= 0 && stack[k].ch !== want) k--
        if (k < 0) continue
        const open = stack[k]
        stack.length = k
        if (open.line < i) out.add(open.line + 1, closerOnly(code.slice(0, c)) ? i : i + 1)
      }
    }
  })
}

function comments(lines: Line[], out: FoldCollector) {
  let from = -1
  lines.forEach((l, i) => {
    if (l.comment) {
      if (from < 0) from = i
    } else {
      if (from >= 0) out.add(from + 1, i)
      from = -1
    }
  })
  if (from >= 0) out.add(from + 1, lines.length)
}

function indentation(lines: Line[], out: FoldCollector) {
  const blank = lines.map((l) => l.code.trim() === '')
  const stack: { line: number; indent: number }[] = []
  let last = -1
  const close = (indent: number) => {
    while (stack.length && stack[stack.length - 1].indent >= indent) {
      const top = stack.pop()!
      if (last > top.line) out.add(top.line + 1, last + 1)
    }
  }
  lines.forEach((l, i) => {
    if (blank[i]) return
    const indent = indentOf(l.raw)
    close(indent)
    stack.push({ line: i, indent })
    last = i
  })
  close(-1)
}

function prose(lines: Line[], out: FoldCollector) {
  const heads: { line: number; level: number }[] = []
  let fence: { line: number; marker: string } | null = null
  let last = -1
  const close = (level: number) => {
    while (heads.length && heads[heads.length - 1].level >= level) {
      const h = heads.pop()!
      if (last > h.line) out.add(h.line + 1, last + 1)
    }
  }
  lines.forEach((l, i) => {
    const t = l.raw.trimEnd()
    const f = /^\s*(```+|~~~+)/.exec(t)
    if (fence) {
      if (f && f[1][0] === fence.marker[0] && f[1].length >= fence.marker.length) {
        out.add(fence.line + 1, i)
        fence = null
      }
      if (t) last = i
      return
    }
    if (f) {
      fence = { line: i, marker: f[1] }
      last = i
      return
    }
    const h = /^(#{1,6}|=+)\s/.exec(t)
    if (h) {
      close(h[1].length)
      heads.push({ line: i, level: h[1].length })
    }
    if (t) last = i
  })
  close(0)
}

export function foldsFromText(langId: string, html: string[]): FoldRange[] {
  const lines = html.map(scan)
  const out = new FoldCollector()
  if (PROSE_LANGS.has(langId)) {
    prose(lines, out)
    return out.ranges()
  }
  brackets(lines, out)
  comments(lines, out)
  if (INDENT_LANGS.has(langId)) indentation(lines, out)
  return out.ranges()
}
