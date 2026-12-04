import type { LangId } from './protocol'

export type DocPart = { kind: 'text'; text: string } | { kind: 'code'; text: string; lang: string }

const RUST_FENCE = /^(rust|ignore|no_run|should_panic|compile_fail|edition\d+|test_harness|standalone_crate)?$/

function fenceLang(info: string, lang: LangId): string {
  const tags = info.split(/[\s,]+/).filter(Boolean)
  if (lang === 'rust') return tags.every((t) => RUST_FENCE.test(t)) ? 'rust' : tags[0]
  return tags[0] ?? lang
}

function rustCode(lines: string[]): string[] {
  return lines.filter((l) => !/^\s*#(\s|$)/.test(l)).map((l) => l.replace(/^(\s*)##/, '$1#'))
}

function linkDefs(docs: string): Map<string, string> {
  const defs = new Map<string, string>()
  for (const m of docs.matchAll(/^ {0,3}\[([^\]]+)\]:\s*(\S+).*$/gm)) defs.set(m[1].toLowerCase(), m[2])
  return defs
}

function rustLinks(text: string, defs: Map<string, string>): string {
  const link = (label: string, ref: string) => {
    const url = defs.get(ref.toLowerCase())
    return url && /^https?:/.test(url) ? `[${label}](${url})` : label
  }
  return text
    .replace(/^ {0,3}\[([^\]]+)\]:\s*\S.*$/gm, '')
    .replace(/\[((?:[^[\]]|\[[^\]]*\])+)\]\[([^\]]*)\]/g, (_, label: string, ref: string) => link(label, ref || label))
    .replace(/\[((?:[^[\]]|\[[^\]]*\])+)\](?![([:])/g, (_, label: string) => link(label, label))
    .trim()
}

export function docParts(docs: string, lang: LangId): DocPart[] {
  const parts: DocPart[] = []
  const defs = lang === 'rust' ? linkDefs(docs) : new Map<string, string>()
  let text: string[] = []
  const flush = () => {
    const t = lang === 'rust' ? rustLinks(text.join('\n'), defs) : text.join('\n').trim()
    if (t) parts.push({ kind: 'text', text: t })
    text = []
  }
  const lines = docs.replace(/\r\n?/g, '\n').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const open = /^( {0,3})(`{3,}|~{3,})\s*(.*)$/.exec(lines[i])
    if (!open) {
      text.push(lines[i])
      continue
    }
    const fence = open[2]
    const code: string[] = []
    for (i++; i < lines.length && !lines[i].trimStart().startsWith(fence); i++) code.push(lines[i])
    flush()
    const codeLang = fenceLang(open[3], lang)
    const body = codeLang === 'rust' && lang === 'rust' ? rustCode(code) : code
    parts.push({ kind: 'code', text: body.join('\n').replace(/^\n+|\n+$/g, ''), lang: codeLang || lang })
  }
  flush()
  return parts
}
