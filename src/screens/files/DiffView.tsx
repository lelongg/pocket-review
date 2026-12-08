import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { PrRef, PullFile, PullRequest } from '../../api/types'
import type { CodeTap } from '../../nav'
import { langForPath } from '../../nav/engine/paths'
import { usePendingReview, type DraftComment, type Side } from '../../review/store'
import { usePostComment } from './api'
import { Composer } from './Composer'
import { fileSources, useFileContent, type FileContent } from './content'
import { DraftCard } from './DraftCard'
import { useFolds } from './fold/client'
import type { FoldSource } from './fold/engine'
import { covers, Folding, linePositions, primaryLine, type Primary } from './fold/layout'
import type { FoldRange } from './fold/ranges'
import { insertSuggestion, rangeLabel } from './format'
import { ChatIcon, ExpandAllIcon, ExpandDownIcon, ExpandUpIcon, SuggestIcon } from './icons'
import { FoldCell, type FoldMark } from './fold/FoldCell'
import { threadsForFile, type Thread } from './model'
import { computeGaps, lineKeys, lineNumber, lineSide, parsePatch, type DiffLine, type Gap } from './patch'
import type { LineState, Range } from './semdiff/engine'
import { markHtml, markText } from './semdiff/markHtml'
import { useSemanticDiff } from './semdiff/useSemanticDiff'
import { useHighlightedLines } from './syntax/client'
import { syntaxFor } from './syntax/languages'
import { ThreadCard } from './ThreadCard'
import { useCodeTap } from './useCodeTap'
import { useSplitPref } from './prefs'
import './DiffView.css'
import './syntax/syntax.css'

const CHUNK = 800
const LONG_PRESS_MS = 450
const EXPAND_STEP = 20
const MAX_FOLD_CHARS = 2_000_000

export interface LineFocus {
  line: number
  side: Side
}

interface Expansion {
  top: number
  bottom: number
}

interface Selection {
  anchor: number
  focus: number
}

export interface FoldRequest {
  path: string
  seq: number
  fold: boolean
}

export interface FoldState {
  path: string
  available: boolean
  folded: boolean
}

const DiffRow = memo(function DiffRow({
  line,
  html,
  marks,
  sem,
  movedLabel,
  lone,
  selected,
  onTap,
  fold,
  onFold,
}: {
  line: DiffLine
  html: string | undefined
  marks: Range[] | undefined
  sem: LineState | undefined
  movedLabel: string | undefined
  lone: boolean
  selected: boolean
  onTap: (i: number) => void
  fold?: FoldMark
  onFold: (at: number) => void
}) {
  const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '
  const marked = useMemo(() => (marks && html !== undefined ? markHtml(html, marks) : html), [html, marks])
  return (
    <div
      className={`dl dl-${line.kind}${sem ? ` dl-${sem}` : ''}${marks ? ' dl-words' : ''}${lone ? ' dl-lone' : ''}${selected ? ' dl-sel' : ''}`}
      data-i={line.index}
      data-o={line.oldNo ?? undefined}
      data-n={line.newNo ?? undefined}
      data-moved={movedLabel}
    >
      <FoldCell mark={fold} onFold={onFold} />
      <button
        type="button"
        className="dl-num"
        onClick={() => onTap(line.index)}
        aria-label={`Select line ${lineNumber(line)}`}
      >
        <span>{line.oldNo ?? ''}</span>
        <span>{line.newNo ?? ''}</span>
      </button>
      <span className="dl-sign" aria-hidden="true">{sign}</span>
      {marked !== undefined ? (
        <span className="dl-code" dangerouslySetInnerHTML={{ __html: marked }} />
      ) : (
        <span className="dl-code">
          {marks
            ? markText(line.text, marks).map((p, k) => (typeof p === 'string' ? p : <mark key={k} className="dx">{p.mark}</mark>))
            : line.text}
        </span>
      )}
      {line.noNewline && (
        <span className="dl-nonl" title="No newline at end of file" aria-label="No newline at end of file">
          ⊘
        </span>
      )}
    </div>
  )
})

const ExpandedRow = memo(function ExpandedRow({
  oldNo,
  newNo,
  text,
  html,
  fold,
  onFold,
}: {
  oldNo: number
  newNo: number
  text: string
  html: string | undefined
  fold?: FoldMark
  onFold: (at: number) => void
}) {
  return (
    <div className="dl dl-ctx dl-exp" data-o={oldNo} data-n={newNo}>
      <FoldCell mark={fold} onFold={onFold} />
      <span className="dl-num" aria-hidden="true">
        <span>{oldNo}</span>
        <span>{newNo}</span>
      </span>
      <span className="dl-sign" aria-hidden="true"> </span>
      {html !== undefined ? (
        <span className="dl-code" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <span className="dl-code">{text}</span>
      )}
    </div>
  )
})

function ExpandButtons({
  remaining,
  up,
  down,
  onExpand,
}: {
  remaining: number
  up: boolean
  down: boolean
  onExpand: (dir: 'up' | 'down' | 'all') => void
}) {
  if (remaining <= EXPAND_STEP) {
    return (
      <button type="button" className="dl-exp-btn" onClick={() => onExpand('all')} aria-label={`Show ${remaining} hidden ${remaining === 1 ? 'line' : 'lines'}`}>
        <ExpandAllIcon size={18} />
      </button>
    )
  }
  return (
    <>
      {down && (
        <button type="button" className="dl-exp-btn" onClick={() => onExpand('down')} aria-label={`Show ${EXPAND_STEP} more lines below`}>
          <ExpandDownIcon size={18} />
        </button>
      )}
      {up && (
        <button type="button" className="dl-exp-btn" onClick={() => onExpand('up')} aria-label={`Show ${EXPAND_STEP} more lines above`}>
          <ExpandUpIcon size={18} />
        </button>
      )}
      <button type="button" className="dl-exp-btn dl-exp-all" onClick={() => onExpand('all')} aria-label={`Show all ${remaining} hidden lines`}>
        All {remaining}
      </button>
    </>
  )
}

function consistentLines(content: FileContent | undefined, lines: DiffLine[], side: 'old' | 'new'): string[] | null {
  if (!content) return null
  for (const l of lines) {
    const n = side === 'old' ? (l.kind !== 'add' ? l.oldNo : null) : l.kind !== 'del' ? l.newNo : null
    if (n == null) continue
    const t = l.text.endsWith('\r') ? l.text.slice(0, -1) : l.text
    if (content.lines[n - 1] !== t) return null
  }
  return content.lines
}

function planFocus(
  focus: LineFocus,
  parsed: ReturnType<typeof parsePatch>,
  gaps: Gap[],
  exp: Record<number, Expansion> | null,
): { index?: number; gap?: { index: number; expansion: Expansion } } {
  const inDiff = parsed.lines.find((l) => (focus.side === 'LEFT' ? l.oldNo : l.newNo) === focus.line && lineSide(l) === focus.side)
    ?? parsed.lines.find((l) => (focus.side === 'LEFT' ? l.oldNo : l.newNo) === focus.line)
  if (inDiff) return { index: inDiff.index }
  if (!exp) return {}
  const gap = gaps.find((g) => {
    const from = focus.side === 'LEFT' ? g.oldFrom : g.newFrom
    return g.size != null && focus.line >= from && focus.line < from + g.size
  })
  if (!gap?.size) return {}
  const size = gap.size
  const k = focus.line - (focus.side === 'LEFT' ? gap.oldFrom : gap.newFrom)
  const fromTop = gap.index === parsed.hunks.length || (gap.index > 0 && k < size / 2)
  const e = exp[gap.index] ?? { top: 0, bottom: 0 }
  const expansion = fromTop
    ? { ...e, top: Math.max(e.top, Math.min(size, k + 11)) }
    : { ...e, bottom: Math.max(e.bottom, Math.min(size, size - k + 10)) }
  return { index: parsed.hunks[gap.index]?.lines[0]?.index ?? parsed.lines.length, gap: { index: gap.index, expansion } }
}

type Segment = { line: DiffLine } | { change: DiffLine[] }

function segments(lines: DiffLine[], flip: boolean): Segment[] {
  if (!flip) return lines.map((line) => ({ line }))
  const out: Segment[] = []
  for (const line of lines) {
    const last = out[out.length - 1]
    if (line.kind === 'ctx') out.push({ line })
    else if (last && 'change' in last) last.change.push(line)
    else out.push({ change: [line] })
  }
  return out
}

function alignChange(change: DiffLine[], pair: Map<number, number> | undefined): [DiffLine[], DiffLine[]][] {
  const olds = change.filter((l) => l.kind === 'del')
  const news = change.filter((l) => l.kind === 'add')
  const at = new Map(news.map((l, k) => [l.index, k]))
  const out: [DiffLine[], DiffLine[]][] = []
  let o = 0
  let n = 0
  for (let k = 0; k < olds.length; k++) {
    const m = pair?.get(olds[k].index)
    const j = m == null ? undefined : at.get(m)
    if (j == null || j < n) continue
    if (k > o || j > n) out.push([olds.slice(o, k), news.slice(n, j)])
    out.push([[olds[k]], [news[j]]])
    o = k + 1
    n = j + 1
  }
  if (o < olds.length || n < news.length) out.push([olds.slice(o), news.slice(n)])
  return out
}

function Block({ children }: { children: ReactNode }) {
  return <div className="dl-block">{children}</div>
}

export function DiffView({
  prRef,
  pr,
  file,
  wrap: wrapPref,
  flip: flipPref = false,
  threads,
  onCodeTap,
  focus,
  onFocusDone,
  foldRequest,
  onFoldState,
  commentSide = 'any',
}: {
  prRef: PrRef
  pr: PullRequest
  file: PullFile
  wrap: boolean
  flip?: boolean
  threads: Thread[] | undefined
  onCodeTap?: (tap: CodeTap) => boolean
  focus?: LineFocus | null
  onFocusDone?: () => void
  foldRequest?: FoldRequest | null
  onFoldState?: (state: FoldState) => void
  commentSide?: 'any' | 'right' | 'none'
}) {
  const parsed = useMemo(() => parsePatch(file.patch ?? ''), [file.patch])
  const whole = file.status === 'added' ? 'add' : file.status === 'removed' ? 'del' : null
  const split = useSplitPref() && !whole
  const wrap = wrapPref || split
  const flip = flipPref && !split && !whole
  const movedLabel = (line: DiffLine): string | undefined => {
    const to = sem?.moved.get(line.index)
    if (to == null) return undefined
    const prev = parsed.lines[line.index - 1]
    if (prev && prev.kind === line.kind && sem?.moved.has(prev.index)) return undefined
    return line.kind === 'del' ? `Moved to line ${to}` : `Moved from line ${to}`
  }
  const sources = useMemo(() => fileSources(pr, file), [pr, file])
  const hasDel = useMemo(() => parsed.lines.some((l) => l.kind === 'del'), [parsed])
  const headQ = useFileContent(sources.head)
  const baseQ = useFileContent(sources.base, hasDel)
  const headLines = useMemo(() => consistentLines(headQ.data, parsed.lines, 'new'), [headQ.data, parsed])
  const baseLines = useMemo(() => consistentLines(baseQ.data, parsed.lines, 'old'), [baseQ.data, parsed])
  const lang = useMemo(() => syntaxFor(file.filename), [file.filename])
  const headKey = headLines ? `${sources.head?.repo}@${pr.head.sha}:${file.filename}` : null
  const baseKey = baseLines ? `${sources.base?.repo}@${pr.base.sha}:${sources.base?.path}` : null
  const headText = headLines ? headQ.data?.text : undefined
  const baseText = baseLines ? baseQ.data?.text : undefined
  const structural = useMemo(
    () => (headText != null && baseText != null ? { name: file.filename, oldText: baseText, newText: headText } : null),
    [file.filename, headText, baseText],
  )
  const sem = useSemanticDiff(parsed.lines, headKey && baseKey ? `${baseKey}>${headKey}` : null, structural)
  const headHl = useHighlightedLines(
    headKey,
    lang,
    headLines ? headQ.data?.text : undefined,
    headLines?.length ?? 0,
  )
  const baseHl = useHighlightedLines(
    baseKey,
    lang,
    baseLines ? baseQ.data?.text : undefined,
    baseLines?.length ?? 0,
  )
  const htmlFor = (line: DiffLine): string | undefined =>
    line.kind === 'del' ? baseHl?.[(line.oldNo ?? 0) - 1] : headHl?.[(line.newNo ?? 0) - 1]
  const newTotal = headLines ? headLines.length - (headLines[headLines.length - 1] === '' ? 1 : 0) : null
  const gaps = useMemo(() => computeGaps(parsed.hunks, newTotal), [parsed, newTotal])
  const [exp, setExp] = useState<Record<number, Expansion>>({})
  const validKeys = useMemo(() => new Set(parsed.lines.flatMap(lineKeys)), [parsed])
  const fileThreads = useMemo(() => threadsForFile(threads, validKeys), [threads, validKeys])

  const onlyDel = useMemo(() => parsed.lines.every((l) => l.kind === 'del'), [parsed])
  const primary: Primary | null = headLines ? 'new' : baseLines && onlyDel ? 'old' : null
  const grammar = useMemo(() => langForPath(file.filename), [file.filename])
  const foldText = primary === 'new' ? headQ.data?.text : primary === 'old' ? baseQ.data?.text : undefined
  const foldHtml = primary === 'new' ? headHl : primary === 'old' ? baseHl : null
  const foldSrc = useMemo<FoldSource | null>(() => {
    if (foldText == null || foldText.length > MAX_FOLD_CHARS) return null
    if (grammar) return { kind: 'tree', grammar, text: foldText }
    if (lang && foldHtml) return { kind: 'html', lang: lang.id, html: foldHtml }
    return null
  }, [foldText, grammar, lang, foldHtml])
  const foldKey = foldSrc ? `${primary === 'new' ? headKey : baseKey}#${foldSrc.kind}` : null
  const ranges = useFolds(foldKey, foldSrc)
  const rangeAt = useMemo(() => new Map((ranges ?? []).map((r) => [r.start, r])), [ranges])
  const positions = useMemo(() => linePositions(parsed.hunks, parsed.lines.length, primary ?? 'new'), [parsed, primary])
  const lineAt = useMemo(() => {
    const m = new Map<number, number>()
    for (const l of parsed.lines) {
      const n = primaryLine(l, primary ?? 'new')
      if (n != null) m.set(n, l.index)
    }
    return m
  }, [parsed, primary])
  const [folded, setFolded] = useState<ReadonlySet<number>>(() => new Set())
  const onFold = useCallback((at: number) => {
    setFolded((cur) => {
      const next = new Set(cur)
      if (!next.delete(at)) next.add(at)
      return next
    })
  }, [])
  const [appliedRequest, setAppliedRequest] = useState<FoldRequest | null>(null)
  if (foldRequest && foldRequest !== appliedRequest && foldRequest.path === file.filename && ranges) {
    setAppliedRequest(foldRequest)
    setFolded(foldRequest.fold ? new Set(ranges.map((r) => r.start)) : new Set())
  }
  const foldAvailable = !!ranges?.length
  const foldCol = foldAvailable || (!ranges && !!(grammar || lang) && (!!foldSrc || headQ.isPending || (!grammar && !!foldText && !foldHtml)))
  const anyFolded = folded.size > 0
  useEffect(() => {
    onFoldState?.({ path: file.filename, available: foldAvailable, folded: anyFolded })
  }, [onFoldState, file.filename, foldAvailable, anyFolded])

  const review = usePendingReview(prRef)
  const { anchoredDrafts, orphanDrafts } = useMemo(() => {
    const anchored = new Map<string, DraftComment[]>()
    const orphan: DraftComment[] = []
    for (const d of review.comments) {
      if (d.path !== file.filename) continue
      const k = `${d.side}:${d.line}`
      if (validKeys.has(k)) anchored.set(k, [...(anchored.get(k) ?? []), d])
      else orphan.push(d)
    }
    return { anchoredDrafts: anchored, orphanDrafts: orphan }
  }, [review.comments, file.filename, validKeys])

  const [sel, setSel] = useState<Selection | null>(null)
  const [text, setText] = useState('')
  const [limit, setLimit] = useState(CHUNK)
  const [showOutdated, setShowOutdated] = useState(false)
  const post = usePostComment(prRef, pr)
  const resetPost = post.reset

  const rootRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const textRef = useRef(text)
  useLayoutEffect(() => {
    textRef.current = text
  }, [text])

  const onTap = useCallback(
    (i: number) => {
      if (commentSide === 'none' || (commentSide === 'right' && parsed.lines[i].kind === 'del')) return
      setSel((cur) => {
        if (!cur) return { anchor: i, focus: i }
        const lo = Math.min(cur.anchor, cur.focus)
        const hi = Math.max(cur.anchor, cur.focus)
        if (lo === hi && i === lo) return textRef.current.trim() ? cur : null
        if (parsed.lines[i].hunk !== parsed.lines[cur.anchor].hunk) return { anchor: i, focus: i }
        if (i === cur.focus && lo !== hi) return { anchor: i, focus: i }
        return { anchor: cur.anchor, focus: i }
      })
      resetPost()
    },
    [parsed, resetPost, commentSide],
  )

  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setLimit((l) => l + CHUNK)
      },
      { rootMargin: '1200px 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [limit, parsed])

  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const ro = new ResizeObserver(() => el.style.setProperty('--diff-w', `${el.clientWidth}px`))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useLongPress(rootRef, onTap)
  useCodeTap(rootRef, file.filename, onCodeTap)

  const expand = useCallback((gap: Gap, dir: 'up' | 'down' | 'all') => {
    const size = gap.size ?? 0
    setExp((cur) => {
      const e = cur[gap.index] ?? { top: 0, bottom: 0 }
      const next =
        dir === 'all'
          ? { top: size, bottom: 0 }
          : dir === 'up'
            ? { ...e, bottom: Math.min(size - e.top, e.bottom + EXPAND_STEP) }
            : { ...e, top: Math.min(size - e.bottom, e.top + EXPAND_STEP) }
      return { ...cur, [gap.index]: next }
    })
  }, [])

  const focusSettled = !!headLines || !headQ.isPending
  const [appliedFocus, setAppliedFocus] = useState<{ focus: LineFocus; settled: boolean } | null>(null)
  if (focus && (appliedFocus?.focus !== focus || (!appliedFocus.settled && focusSettled))) {
    setAppliedFocus({ focus, settled: focusSettled })
    const plan = planFocus(focus, parsed, gaps, headLines ? exp : null)
    const at =
      plan.index != null && plan.index < parsed.lines.length && !plan.gap
        ? positions[plan.index]
        : (focus.side === 'RIGHT') === (primary === 'new')
          ? focus.line
          : null
    if (at != null && ranges?.some((r) => folded.has(r.start) && covers(r, at))) {
      setFolded((cur) => new Set([...cur].filter((s) => { const r = rangeAt.get(s); return !r || !covers(r, at) })))
    }
    if (plan.index != null && plan.index >= limit) setLimit(plan.index + CHUNK)
    if (plan.gap) {
      const { index, expansion } = plan.gap
      setExp((cur) => ({ ...cur, [index]: expansion }))
    }
  }

  useEffect(() => {
    if (!focus) return
    const root = rootRef.current
    if (!root) return
    const attr = focus.side === 'LEFT' ? 'o' : 'n'
    const rows = root.querySelectorAll<HTMLElement>(`.dl[data-${attr}="${focus.line}"]`)
    const row = Array.from(rows).find((r) => !r.classList.contains(focus.side === 'LEFT' ? 'dl-add' : 'dl-del'))
    if (row) {
      row.scrollIntoView({ block: 'center' })
      row.classList.remove('dl-flash')
      void row.offsetWidth
      row.classList.add('dl-flash')
      window.setTimeout(() => row.classList.remove('dl-flash'), 1700)
      onFocusDone?.()
    } else if (focusSettled) {
      onFocusDone?.()
    }
  }, [focus, focusSettled, onFocusDone, exp, limit])

  const lo = sel ? Math.min(sel.anchor, sel.focus) : -1
  const hi = sel ? Math.max(sel.anchor, sel.focus) : -1
  const startLine = sel ? parsed.lines[lo] : null
  const endLine = sel ? parsed.lines[hi] : null

  const target = useMemo(() => {
    if (!startLine || !endLine) return null
    const multi = lo !== hi
    return {
      path: file.filename,
      line: lineNumber(endLine),
      side: lineSide(endLine),
      ...(multi ? { startLine: lineNumber(startLine), startSide: lineSide(startLine) } : {}),
    }
  }, [startLine, endLine, lo, hi, file.filename])

  const suggestion = useMemo(() => {
    if (!sel || !endLine || endLine.kind === 'del') return null
    return parsed.lines
      .slice(lo, hi + 1)
      .filter((l) => l.kind !== 'del')
      .map((l) => l.text)
      .join('\n')
  }, [sel, parsed, lo, hi, endLine])

  const closeComposer = () => {
    setSel(null)
    setText('')
    post.reset()
  }

  const addToReview = () => {
    if (!target || !text.trim()) return
    review.add({ ...target, body: text })
    closeComposer()
  }

  const commentNow = () => {
    if (!target || !text.trim() || post.isPending) return
    post.mutate({ ...target, body: text }, { onSuccess: closeComposer })
  }

  if (!parsed.lines.length) return null

  const gapSpan = (gap: Gap) => {
    const ready = gap.size != null && !!headLines
    const size = gap.size ?? 0
    const e = exp[gap.index] ?? { top: 0, bottom: 0 }
    const top = ready ? Math.min(e.top, size) : 0
    const bottom = ready ? Math.min(e.bottom, size - top) : 0
    return { ready, size, top, bottom, remaining: size - top - bottom }
  }

  const rendered = (n: number): boolean => {
    const i = lineAt.get(n)
    if (i != null) return i < limit
    if (primary !== 'new') return false
    const gap = gaps.find((g) => g.size != null && n >= g.newFrom && n < g.newFrom + g.size)
    if (!gap) return false
    const { top, bottom, size } = gapSpan(gap)
    const k = n - gap.newFrom
    return k < top || k >= size - bottom
  }

  const selFrom = sel ? positions[lo] : null
  const selTo = sel ? positions[hi] : null
  const active: FoldRange[] = []
  if (ranges && primary) {
    for (const r of ranges) {
      if (!folded.has(r.start) || !rendered(r.start)) continue
      if (selFrom != null && selTo != null && (covers(r, selFrom) || covers(r, selTo))) continue
      active.push(r)
    }
  }
  const folding = new Folding(active)
  const markFor = (n: number | null): FoldMark | undefined => {
    if (!foldCol) return undefined
    if (!ranges?.length || n == null || !rangeAt.has(n)) return null
    return { at: n, folded: !!folding.headerAt(n) }
  }

  const foldStub = (n: number | null) => {
    const r = n == null ? undefined : folding.headerAt(n)
    if (!r) return null
    let adds = 0
    let dels = 0
    let notes = 0
    for (const l of parsed.lines) {
      if (!covers(r, positions[l.index])) continue
      if (l.kind === 'add') adds++
      else if (l.kind === 'del') dels++
      for (const k of lineKeys(l)) notes += (fileThreads.anchored.get(k)?.length ?? 0) + (anchoredDrafts.get(k)?.length ?? 0)
    }
    const count = r.hideTo - r.start
    const parts = [`${count} ${count === 1 ? 'line' : 'lines'}`]
    if (adds) parts.push(`${adds} added`)
    if (dels) parts.push(`${dels} removed`)
    if (notes) parts.push(`${notes} ${notes === 1 ? 'comment' : 'comments'}`)
    return (
      <div key="fold" className={`dl-fold-row${adds || dels ? ' changed' : ''}${notes ? ' noted' : ''}`}>
        <button type="button" className="dl-fold-stub" onClick={() => onFold(r.start)} aria-label={`Unfold ${parts.join(', ')}`}>
          <span className="dl-fold-dots" aria-hidden="true">⋯</span>
          <span>{parts[0]}</span>
          {adds > 0 && <span className="num-add">+{adds}</span>}
          {dels > 0 && <span className="num-del">−{dels}</span>}
          {notes > 0 && (
            <span className="dl-fold-notes">
              <ChatIcon size={13} />
              {notes}
            </span>
          )}
        </button>
      </div>
    )
  }

  const renderAfter = (line: DiffLine) => {
    const out: ReactNode[] = []
    if (line.index === hi && target) {
      out.push(
        <Block key="composer">
          <div className="thread card composer-card">
            <Composer
              value={text}
              onChange={setText}
              onSubmit={addToReview}
              autoFocus
              placeholder="Leave a comment"
              hint={
                <>
                  <span className="composer-target mono">{rangeLabel(target)}</span>
                  <span>{lo === hi ? 'Tap another line number to select a range' : `${hi - lo + 1} lines selected`}</span>
                </>
              }
              tools={
                <button
                  className="btn"
                  disabled={suggestion == null}
                  onClick={() => suggestion != null && setText((t) => insertSuggestion(t, suggestion))}
                >
                  <SuggestIcon size={18} />
                  Suggest change
                </button>
              }
              error={post.error ? describePostError(post.error) : null}
            >
              <button className="btn btn-ghost" onClick={closeComposer}>
                Cancel
              </button>
              <button className="btn" onClick={commentNow} disabled={!text.trim() || post.isPending}>
                {post.isPending ? 'Posting…' : 'Comment now'}
              </button>
              <button className="btn btn-primary" onClick={addToReview} disabled={!text.trim() || post.isPending}>
                Add to review
              </button>
            </Composer>
          </div>
        </Block>,
      )
    }
    for (const k of lineKeys(line)) {
      for (const t of fileThreads.anchored.get(k) ?? []) {
        out.push(
          <Block key={`t${t.root.id}`}>
            <ThreadCard prRef={prRef} thread={t} />
          </Block>,
        )
      }
      for (const d of anchoredDrafts.get(k) ?? []) {
        out.push(
          <Block key={`d${d.id}`}>
            <DraftCard draft={d} onUpdate={(p) => review.update(d.id, p)} onRemove={() => review.remove(d.id)} />
          </Block>,
        )
      }
    }
    const stub = foldStub(primaryLine(line, primary ?? 'new'))
    if (stub) out.push(stub)
    return out
  }

  const expandedRows = (gap: Gap, from: number, to: number) => {
    const out: ReactNode[] = []
    if (!headLines) return out
    for (let k = from; k < to; k++) {
      const n = gap.newFrom + k
      if (folding.hidden(n)) continue
      const row = (fold: FoldMark | undefined) => (
        <ExpandedRow oldNo={gap.oldFrom + k} newNo={n} text={headLines[n - 1] ?? ''} html={headHl?.[n - 1]} fold={fold} onFold={onFold} />
      )
      out.push(
        split ? (
          <div key={`e${n}`} className="dl-srow">
            {row(foldCol ? null : undefined)}
            {row(markFor(n))}
          </div>
        ) : (
          <Fragment key={`e${n}`}>{row(markFor(n))}</Fragment>
        ),
      )
      const stub = foldStub(n)
      if (stub) out.push(<Fragment key={`f${n}`}>{stub}</Fragment>)
    }
    return out
  }

  const renderGap = (gap: Gap, hunk: (typeof parsed.hunks)[number] | null) => {
    const { ready, size, top, bottom, remaining } = gapSpan(gap)
    const from = primary === 'old' ? gap.oldFrom : gap.newFrom
    const swallowed = ready && folding.hidesSpan(from - 0.5, from + size - 0.5)
    const first = gap.index === 0
    const controls = ready && remaining > 0 && !swallowed && (
      <span className="dl-exp-ctl no-swipe">
        <ExpandButtons remaining={remaining} up={!!hunk} down={!first} onExpand={(dir) => expand(gap, dir)} />
      </span>
    )
    if (!hunk) {
      return (
        <div className="diff-hunk diff-tail">
          {expandedRows(gap, 0, top)}
          {controls && (
            <div className="dl-hunkhdr dl-hunkhdr-exp">
              {controls}
              <span className="dl-hunkhdr-sec">
                {remaining} more {remaining === 1 ? 'line' : 'lines'}
              </span>
            </div>
          )}
        </div>
      )
    }
    const showHeader = !swallowed && !(ready && size > 0 && remaining === 0)
    return (
      <>
        {expandedRows(gap, 0, top)}
        {showHeader && (
          <div className={`dl-hunkhdr${controls ? ' dl-hunkhdr-exp' : ''}`}>
            {controls}
            <span className="dl-hunkhdr-range">{hunk.header.replace(/ @@.*$/, ' @@')}</span>
            {hunk.section && <span className="dl-hunkhdr-sec">{hunk.section}</span>}
          </div>
        )}
        {expandedRows(gap, size - bottom, size)}
      </>
    )
  }

  const foldSide = primary === 'old' ? 'old' : 'new'
  const diffRow = (line: DiffLine, half?: 'old' | 'new') => (
    <DiffRow
      key={half ? `${half}${line.index}` : line.index}
      line={line}
      html={htmlFor(line)}
      marks={sem?.marks.get(line.index)}
      sem={sem?.state.get(line.index)}
      movedLabel={movedLabel(line)}
      lone={!!sem && line.kind !== 'ctx' && !sem.pair.has(line.index) && !sem.state.has(line.index)}
      selected={line.index >= lo && line.index <= hi}
      onTap={onTap}
      fold={half && half !== foldSide ? (foldCol ? null : undefined) : markFor(primaryLine(line, primary ?? 'new'))}
      onFold={onFold}
    />
  )

  const emptyHalf = (key: string) => <div key={key} className="dl dl-empty" aria-hidden="true" />

  const splitRows = (olds: DiffLine[], news: DiffLine[]) => {
    const out: ReactNode[] = []
    for (let k = 0; k < Math.max(olds.length, news.length); k++) {
      const o = olds[k]
      const n = news[k]
      out.push(
        <div key={(o ?? n).index} className="dl-srow">
          {o ? diffRow(o, 'old') : emptyHalf('o')}
          {n ? diffRow(n, 'new') : emptyHalf('n')}
        </div>,
      )
    }
    return out
  }

  const outdatedCount = fileThreads.outdated.length + orphanDrafts.length
  const truncated = parsed.lines.length > limit

  return (
    <div ref={rootRef} className={`diff code-hl ${wrap ? 'diff-wrap' : 'diff-nowrap'}${flip ? ' diff-flip' : ''}${split ? ' diff-split' : ''}${foldCol ? ' diff-folds' : ''}${whole ? ` diff-whole diff-whole-${whole}` : ''}`} style={{ ['--num-w' as string]: `${Math.max(3, String(Math.max(parsed.maxLineNo, newTotal ?? 0)).length)}ch` }}>
      <div className="diff-scroll">
        <div className="diff-inner">
          {parsed.hunks.map((h, hi2) => {
            if (h.lines.length && h.lines[0].index >= limit) return null
            return (
              <div key={hi2} className="diff-hunk">
                {renderGap(gaps[hi2], h)}
                {segments(h.lines.filter((line) => line.index < limit && !folding.hidden(positions[line.index])), flip || split).map((seg) => {
                  if ('line' in seg) {
                    const line = seg.line
                    return (
                      <Fragment key={line.index}>
                        {split ? splitRows([line], [line]) : diffRow(line)}
                        {renderAfter(line)}
                      </Fragment>
                    )
                  }
                  if (split) {
                    return (
                      <Fragment key={seg.change[0].index}>
                        <div className="dl-change">{alignChange(seg.change, sem?.pair).flatMap(([olds, news]) => splitRows(olds, news))}</div>
                        {seg.change.flatMap(renderAfter)}
                      </Fragment>
                    )
                  }
                  const row = (line: DiffLine) => diffRow(line)
                  return (
                    <Fragment key={seg.change[0].index}>
                      <div className={`dl-change${seg.change.some((l) => l.kind === 'del') && seg.change.some((l) => l.kind === 'add') ? ' dl-change-mod' : ''}`}>
                        {alignChange(seg.change, sem?.pair).map(([olds, news]) => (
                          <div key={(olds[0] ?? news[0]).index} className="dl-pair">
                            <div className="dl-side dl-side-old">{olds.map(row)}</div>
                            <div className="dl-side dl-side-new">{news.map(row)}</div>
                          </div>
                        ))}
                      </div>
                      {seg.change.flatMap(renderAfter)}
                    </Fragment>
                  )
                })}
              </div>
            )
          })}
          {!truncated && renderGap(gaps[parsed.hunks.length], null)}
        </div>
      </div>
      {truncated && (
        <div ref={sentinelRef} className="diff-more">
          <button className="btn" onClick={() => setLimit((l) => l + CHUNK)}>
            Show {Math.min(CHUNK, parsed.lines.length - limit)} more lines
          </button>
        </div>
      )}
      {outdatedCount > 0 && (
        <div className="diff-outdated">
          <button className="diff-outdated-toggle" onClick={() => setShowOutdated((v) => !v)} aria-expanded={showOutdated}>
            <span className={`chev${showOutdated ? ' open' : ''}`}>›</span>
            {outdatedCount} outdated {outdatedCount === 1 ? 'comment' : 'comments'}
          </button>
          {showOutdated && (
            <>
              {fileThreads.outdated.map((t) => (
                <ThreadCard key={t.root.id} prRef={prRef} thread={t} outdated />
              ))}
              {orphanDrafts.map((d) => (
                <DraftCard key={d.id} draft={d} onUpdate={(p) => review.update(d.id, p)} onRemove={() => review.remove(d.id)} />
              ))}
            </>
          )}
        </div>
      )}
    </div>
  )
}

function describePostError(err: Error): string {
  const m = err.message
  if (/part of the diff|could not be resolved|same hunk/i.test(m)) {
    return `That line is no longer part of the diff (the pull request may have been updated). Reload and try again. (${m})`
  }
  return `Couldn't post comment: ${m}`
}

function useLongPress(ref: RefObject<HTMLDivElement | null>, onPress: (i: number) => void) {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let timer = 0
    let sx = 0
    let sy = 0
    let fired = false
    const cancel = () => {
      window.clearTimeout(timer)
      timer = 0
    }
    const start = (e: TouchEvent) => {
      fired = false
      if (e.touches.length !== 1) return cancel()
      const row = (e.target as HTMLElement).closest<HTMLElement>('.dl-code')?.parentElement
      if (!row?.dataset.i) return
      const i = Number(row.dataset.i)
      sx = e.touches[0].clientX
      sy = e.touches[0].clientY
      timer = window.setTimeout(() => {
        fired = true
        timer = 0
        navigator.vibrate?.(8)
        window.getSelection()?.removeAllRanges()
        onPress(i)
      }, LONG_PRESS_MS)
    }
    const move = (e: TouchEvent) => {
      if (!timer) return
      const t = e.touches[0]
      if (Math.abs(t.clientX - sx) > 8 || Math.abs(t.clientY - sy) > 8) cancel()
    }
    const end = (e: TouchEvent) => {
      cancel()
      if (fired && e.cancelable) e.preventDefault()
    }
    const menu = (e: Event) => {
      if (fired) e.preventDefault()
    }
    el.addEventListener('touchstart', start, { passive: true })
    el.addEventListener('touchmove', move, { passive: true })
    el.addEventListener('touchend', end)
    el.addEventListener('touchcancel', cancel)
    el.addEventListener('contextmenu', menu)
    return () => {
      cancel()
      el.removeEventListener('touchstart', start)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', end)
      el.removeEventListener('touchcancel', cancel)
      el.removeEventListener('contextmenu', menu)
    }
  }, [ref, onPress])
}
