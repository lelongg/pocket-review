import type { DraftComment } from '../../review/store'

export function rangeLabel(d: Pick<DraftComment, 'line' | 'startLine' | 'side' | 'startSide'>): string {
  const p = (side: string | undefined) => (side === 'LEFT' ? 'L' : 'R')
  if (d.startLine != null && (d.startLine !== d.line || d.startSide !== d.side)) {
    return `${p(d.startSide ?? d.side)}${d.startLine}–${p(d.side)}${d.line}`
  }
  return `${p(d.side)}${d.line}`
}

export function insertSuggestion(current: string, code: string): string {
  const block = '```suggestion\n' + code + '\n```'
  if (!current.trim()) return block + '\n'
  return current.replace(/\s*$/, '') + '\n\n' + block + '\n'
}
