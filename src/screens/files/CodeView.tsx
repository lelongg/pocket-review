import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { CodeTap } from '../../nav'
import { langForPath } from '../../nav/engine/paths'
import { useCodePrefs } from '../../lib/codePrefs'
import { useFolds } from './fold/client'
import type { FoldSource } from './fold/engine'
import { FoldCell, type FoldMark } from './fold/FoldCell'
import { covers, Folding } from './fold/layout'
import type { FoldRange } from './fold/ranges'
import { dropHtml, markHtml, markText } from './semdiff/markHtml'
import { syntaxFor } from './syntax/languages'
import { useCodeTap } from './useCodeTap'
import { useCodeHtml, type CodeSource } from './codeSource'
import './DiffView.css'
import './syntax/syntax.css'
import './CodeView.css'

const MAX_FOLD_CHARS = 2_000_000
const FULL_LINES = 3000
const WINDOW_BEFORE = 600
const WINDOW_AFTER = 1400
const MORE = 1000

export interface CodeFocus {
  line: number
  column?: number
  endColumn?: number
}

const CodeRow = memo(function CodeRow({
  n,
  side,
  text,
  html,
  target,
  mark,
  fold,
  onFold,
}: {
  n: number
  side: 'LEFT' | 'RIGHT'
  text: string
  html: string | undefined
  target: boolean
  mark: [number, number] | null
  fold: FoldMark | undefined
  onFold: (at: number) => void
}) {
  const from = mark?.[0]
  const to = mark?.[1]
  const marks = useMemo<[number, number][] | null>(() => (from != null && to != null ? [[from, to]] : null), [from, to])
  const marked = useMemo(() => (html !== undefined && marks ? markHtml(html, marks, 'nav-mark') : html), [html, marks])
  return (
    <div
      className={`dl dl-ctx${target ? ' dl-target' : ''}`}
      data-n={side === 'RIGHT' ? n : undefined}
      data-o={side === 'LEFT' ? n : undefined}
    >
      <FoldCell mark={fold} onFold={onFold} />
      <span className="dl-num" aria-hidden="true">
        <span>{n}</span>
      </span>
      {marked !== undefined ? (
        <span className="dl-code" dangerouslySetInnerHTML={{ __html: marked }} />
      ) : (
        <span className="dl-code">
          {marks ? markText(text, marks).map((p, k) => (typeof p === 'string' ? p : <mark key={k} className="nav-mark">{p.mark}</mark>)) : text}
        </span>
      )}
    </div>
  )
})

export function CodeView({
  src,
  side,
  focus,
  onCodeTap,
}: {
  src: CodeSource
  side: 'LEFT' | 'RIGHT'
  focus?: CodeFocus
  onCodeTap?: (tap: CodeTap) => boolean
}) {
  const { wrap } = useCodePrefs()
  const rootRef = useRef<HTMLDivElement>(null)
  const { lines } = src
  const total = lines.length
  const html = useCodeHtml(src)
  const lang = useMemo(() => syntaxFor(src.path), [src.path])
  const grammar = useMemo(() => langForPath(src.path), [src.path])
  const foldSrc = useMemo<FoldSource | null>(() => {
    if (src.text.length > MAX_FOLD_CHARS) return null
    if (grammar) return { kind: 'tree', grammar, text: src.text }
    if (lang && html) return { kind: 'html', lang: lang.id, html }
    return null
  }, [src.text, grammar, lang, html])
  const ranges = useFolds(foldSrc ? `${src.key}#${foldSrc.kind}` : null, foldSrc)
  const rangeAt = useMemo(() => new Map((ranges ?? []).map((r) => [r.start, r])), [ranges])
  const [folded, setFolded] = useState<ReadonlySet<number>>(() => new Set())
  const onFold = useCallback((at: number) => {
    setFolded((cur) => {
      const next = new Set(cur)
      if (!next.delete(at)) next.add(at)
      return next
    })
  }, [])

  const at = Math.min(Math.max(1, focus?.line ?? 1), Math.max(1, total))
  const [span, setSpan] = useState(() =>
    total <= FULL_LINES ? { from: 1, to: total } : { from: Math.max(1, at - WINDOW_BEFORE), to: Math.min(total, at + WINDOW_AFTER) },
  )

  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const ro = new ResizeObserver(() => el.style.setProperty('--diff-w', `${el.clientWidth}px`))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const scrolled = useRef(false)
  useEffect(() => {
    const target = focus ? rootRef.current?.querySelector('.dl-target') : null
    if (scrolled.current || !target) return
    scrolled.current = true
    target.scrollIntoView({ block: 'center' })
  })

  useCodeTap(rootRef, src.path, onCodeTap)

  const active: FoldRange[] = []
  for (const r of ranges ?? []) if (folded.has(r.start) && r.start >= span.from && r.start <= span.to) active.push(r)
  const folding = new Folding(active)
  const markFor = (n: number): FoldMark | undefined => {
    if (!ranges?.length) return undefined
    if (!rangeAt.has(n)) return null
    return { at: n, folded: !!folding.headerAt(n) }
  }

  const rows: ReactNode[] = []
  for (let n = span.from; n <= span.to; n++) {
    if (folding.hidden(n)) continue
    const isTarget = !!focus && n === focus.line
    const mark: [number, number] | null =
      isTarget && focus.column != null && focus.endColumn != null && focus.endColumn > focus.column ? [focus.column, focus.endColumn] : null
    rows.push(
      <CodeRow key={n} n={n} side={side} text={lines[n - 1] ?? ''} html={html?.[n - 1]} target={isTarget} mark={mark} fold={markFor(n)} onFold={onFold} />,
    )
    const r = folding.headerAt(n)
    if (r) {
      const count = r.hideTo - r.start
      const hasTarget = !!focus && covers(r, focus.line)
      rows.push(
        <div key={`f${n}`} className={`dl-fold-row${hasTarget ? ' changed' : ''}`}>
          <button type="button" className="dl-fold-stub" onClick={() => onFold(r.start)} aria-label={`Unfold ${count} lines`}>
            <span className="dl-fold-dots" aria-hidden="true">⋯</span>
            <span>
              {count} {count === 1 ? 'line' : 'lines'}
            </span>
          </button>
        </div>,
      )
    }
  }

  return (
    <div className="cv">
      {span.from > 1 && (
        <button type="button" className="cv-more" onClick={() => setSpan((s) => ({ ...s, from: Math.max(1, s.from - MORE) }))}>
          Show {Math.min(MORE, span.from - 1)} more lines above
        </button>
      )}
      <div
        ref={rootRef}
        className={`diff code-hl cv-code ${wrap ? 'diff-wrap' : 'diff-nowrap'}${ranges?.length ? ' diff-folds' : ''}`}
        style={{ ['--num-w' as string]: `${String(total).length}ch` }}
      >
        <div className="diff-scroll">
          <div className="diff-inner">{rows}</div>
        </div>
      </div>
      {span.to < total && (
        <button type="button" className="cv-more" onClick={() => setSpan((s) => ({ ...s, to: Math.min(total, s.to + MORE) }))}>
          Show {Math.min(MORE, total - span.to)} more lines below
        </button>
      )}
    </div>
  )
}

export function CodeText({
  text,
  html,
  column,
  endColumn,
  dedent = 0,
}: {
  text: string
  html: string | undefined
  column?: number
  endColumn?: number
  dedent?: number
}) {
  const mark: [number, number] | null = column != null && endColumn != null && endColumn > column ? [column, endColumn] : null
  const out = useMemo(() => {
    if (html === undefined) return null
    const marked = column != null && endColumn != null && endColumn > column ? markHtml(html, [[column, endColumn]], 'nav-mark') : html
    return dedent ? dropHtml(marked, dedent) : marked
  }, [html, column, endColumn, dedent])
  if (out !== null) return <code dangerouslySetInnerHTML={{ __html: out || ' ' }} />
  const shown = text.slice(dedent)
  if (!mark) return <code>{shown || ' '}</code>
  const from = mark[0] - dedent
  const to = mark[1] - dedent
  return (
    <code>
      {shown.slice(0, from)}
      <mark className="nav-mark">{shown.slice(from, to)}</mark>
      {shown.slice(to)}
    </code>
  )
}
