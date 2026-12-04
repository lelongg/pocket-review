import { useMemo } from 'react'
import { useHighlightedLines } from './syntax/client'
import { syntaxFor } from './syntax/languages'

function hash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return `${text.length.toString(36)}.${(h >>> 0).toString(36)}`
}

export function splitLines(text: string): string[] {
  const lines = text.split('\n').map((l) => l.replace(/\r$/, ''))
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

export interface CodeSource {
  key: string
  path: string
  text: string
  lines: string[]
}

export function codeSource(scope: string, path: string, text: string): CodeSource {
  return { key: `${scope}:${path}#${hash(text)}`, path, text, lines: splitLines(text) }
}

export function useCodeHtml(src: CodeSource | null): string[] | null {
  const lang = useMemo(() => (src ? syntaxFor(src.path) : null), [src])
  return useHighlightedLines(src?.key ?? null, lang, src?.text, src?.lines.length ?? 0)
}
