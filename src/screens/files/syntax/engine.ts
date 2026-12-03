import { loadGrammar, setConfig } from '@arborium/arborium'
import hostWasmUrl from '@arborium/arborium/arborium_host_bg.wasm?url'
import type { SyntaxLang } from './languages'

let configured = false

function configure() {
  if (configured) return
  configured = true
  setConfig({
    manual: true,
    cdn: 'jsdelivr',
    logger: { debug: () => undefined, warn: console.warn, error: console.error },
    resolveHostJs: () => import('@arborium/arborium/arborium_host.js'),
    resolveHostWasm: () => fetch(hostWasmUrl),
  })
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
  const grammar = await loadGrammar(lang.id)
  if (!grammar) return null
  return grammar.highlight(text)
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
