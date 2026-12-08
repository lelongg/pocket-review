import { highlights, loadGrammar, setConfig } from '@arborium/arborium'
import type { SyntaxLang } from './languages'
import { spansToHtml, tagTable, type RawSpan } from './render'

let configured = false

function configure() {
  if (configured) return
  configured = true
  setConfig({
    manual: true,
    cdn: 'jsdelivr',
    logger: { debug: () => undefined, warn: console.warn, error: console.error },
  })
}

const FIRST_WINS = new Set(['nix', 'go', 'hcl', 'starlark', 'kdl', 'graphql', 'typst', 'lean'])
const MAX_INJECTION_DEPTH = 3
const tagOf = tagTable(highlights)

interface Grammar {
  parse(text: string): { spans: RawSpan[]; injections: { start: number; end: number; language: string }[] }
}

async function collectSpans(lang: string, text: string, offset: number, depth: number, out: RawSpan[]): Promise<boolean> {
  const grammar = (await loadGrammar(lang)) as Grammar | null
  if (!grammar) return false
  const { spans, injections } = grammar.parse(text)
  const firstWins = FIRST_WINS.has(lang)
  for (const s of spans) out.push({ ...s, start: s.start + offset, end: s.end + offset, firstWins })
  if (depth < MAX_INJECTION_DEPTH) {
    for (const inj of injections) {
      if (inj.end <= inj.start || inj.end > text.length) continue
      await collectSpans(inj.language, text.slice(inj.start, inj.end), offset + inj.start, depth + 1, out)
    }
  }
  return true
}

type Hljs = typeof import('highlight.js/lib/core').default
let hljs: Promise<Hljs> | null = null

function loadHljs(): Promise<Hljs> {
  hljs ??= Promise.all([import('highlight.js/lib/core'), import('highlight.js/lib/languages/bash')]).then(([core, bash]) => {
    core.default.registerLanguage('bash', bash.default)
    return core.default
  })
  return hljs
}

const TOKEN_RE = /<(\/?)([a-zA-Z][\w-]*)[^>]*>|\n|[^<\n]+/g

export function splitLines(html: string): string[] {
  const out: string[] = []
  const stack: { open: string; name: string }[] = []
  let cur = ''
  for (const m of html.matchAll(TOKEN_RE)) {
    const tok = m[0]
    if (tok === '\n') {
      out.push(cur + stack.map((t) => `</${t.name}>`).reverse().join(''))
      cur = stack.map((t) => t.open).join('')
    } else if (m[2]) {
      if (m[1]) stack.pop()
      else stack.push({ open: tok, name: m[2] })
      cur += tok
    } else {
      cur += tok
    }
  }
  out.push(cur)
  return out
}

async function toHtml(lang: SyntaxLang, text: string): Promise<string | null> {
  if (lang.engine === 'hljs') {
    const h = await loadHljs()
    return h.highlight(text, { language: lang.id, ignoreIllegals: true }).value
  }
  configure()
  const spans: RawSpan[] = []
  if (!(await collectSpans(lang.id, text, 0, 0, spans))) return null
  return spansToHtml(text, spans, tagOf)
}

export async function highlightLines(lang: SyntaxLang, text: string): Promise<string[] | null> {
  const html = await toHtml(lang, text)
  if (html == null) return null
  const lines = splitLines(html)
  const source = text.split('\n')
  if (lines.length > source.length) return null
  for (let i = lines.length; i < source.length; i++) lines.push(escapeHtml(source[i]))
  return lines
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
