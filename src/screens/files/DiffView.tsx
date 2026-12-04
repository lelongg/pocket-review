import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { PrRef, PullFile, PullRequest } from '../../api/types'
import type { CodeTap } from '../../nav'
import { usePendingReview, type DraftComment, type Side } from '../../review/store'
import { usePostComment } from './api'
import { Composer } from './Composer'
import { fileSources, useFileContent, type FileContent } from './content'
import { DraftCard } from './DraftCard'
import { insertSuggestion, rangeLabel } from './format'
import { ExpandAllIcon, ExpandDownIcon, ExpandUpIcon, SuggestIcon } from './icons'
import { threadsForFile, type Thread } from './model'
import { computeGaps, lineKeys, lineNumber, lineSide, parsePatch, type DiffLine, type Gap } from './patch'
import { useHighlightedLines } from './syntax/client'
import { syntaxFor } from './syntax/languages'
import { ThreadCard } from './ThreadCard'
import { useCodeTap } from './useCodeTap'
import './DiffView.css'
import './syntax/syntax.css'

const CHUNK = 800
const LONG_PRESS_MS = 450
const EXPAND_STEP = 20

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

const DiffRow = memo(function DiffRow({
  line,
  html,
  selected,
  onTap,
}: {
  line: DiffLine
  html: string | undefined
  selected: boolean
  onTap: (i: number) => void
}) {
  const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '
  return (
    <div
      className={`dl dl-${line.kind}${selected ? ' dl-sel' : ''}`}
      data-i={line.index}
      data-o={line.oldNo ?? undefined}
      data-n={line.newNo ?? undefined}
    >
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
      {html !== undefined ? (
        <span className="dl-code" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <span className="dl-code">{line.text}</span>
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
}: {
  oldNo: number
  newNo: number
  text: string
  html: string | undefined
}) {
  return (
    <div className="dl dl-ctx dl-exp" data-o={oldNo} data-n={newNo}>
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

function Block({ children }: { children: ReactNode }) {
  return <div className="dl-block">{children}</div>
}

export function DiffView({
  prRef,
  pr,
  file,
  wrap,
  flip = false,
  threads,
  onCodeTap,
  focus,
  onFocusDone,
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
  commentSide?: 'any' | 'right' | 'none'
}) {
  const parsed = useMemo(() => parsePatch(file.patch ?? ''), [file.patch])
  const sources = useMemo(() => fileSources(pr, file), [pr, file])
  const hasDel = useMemo(() => parsed.lines.some((l) => l.kind === 'del'), [parsed])
  const headQ = useFileContent(sources.head)
  const baseQ = useFileContent(sources.base, hasDel)
  const headLines = useMemo(() => consistentLines(headQ.data, parsed.lines, 'new'), [headQ.data, parsed])
  const baseLines = useMemo(() => consistentLines(baseQ.data, parsed.lines, 'old'), [baseQ.data, parsed])
  const lang = useMemo(() => syntaxFor(file.filename), [file.filename])
  const headHl = useHighlightedLines(
    headLines ? `${sources.head?.repo}@${pr.head.sha}:${file.filename}` : null,
    lang,
    headLines ? headQ.data?.text : undefined,
    headLines?.length ?? 0,
  )
  const baseHl = useHighlightedLines(
    baseLines ? `${sources.base?.repo}@${pr.base.sha}:${sources.base?.path}` : null,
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
    return out
  }

  const expandedRows = (gap: Gap, from: number, to: number) => {
    const out: ReactNode[] = []
    if (!headLines) return out
    for (let k = from; k < to; k++) {
      const n = gap.newFrom + k
      out.push(<ExpandedRow key={`e${n}`} oldNo={gap.oldFrom + k} newNo={n} text={headLines[n - 1] ?? ''} html={headHl?.[n - 1]} />)
    }
    return out
  }

  const renderGap = (gap: Gap, hunk: (typeof parsed.hunks)[number] | null) => {
    const ready = gap.size != null && !!headLines
    const size = gap.size ?? 0
    const e = exp[gap.index] ?? { top: 0, bottom: 0 }
    const top = ready ? Math.min(e.top, size) : 0
    const bottom = ready ? Math.min(e.bottom, size - top) : 0
    const remaining = size - top - bottom
    const first = gap.index === 0
    const controls = ready && remaining > 0 && (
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
    const showHeader = !(ready && size > 0 && remaining === 0)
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

  const outdatedCount = fileThreads.outdated.length + orphanDrafts.length
  const truncated = parsed.lines.length > limit

  return (
    <div ref={rootRef} className={`diff ${wrap ? 'diff-wrap' : 'diff-nowrap'}${flip ? ' diff-flip' : ''}`} style={{ ['--num-w' as string]: `${String(Math.max(parsed.maxLineNo, newTotal ?? 0)).length}ch` }}>
      <div className="diff-scroll">
        <div className="diff-inner">
          {parsed.hunks.map((h, hi2) => {
            if (h.lines.length && h.lines[0].index >= limit) return null
            return (
              <div key={hi2} className="diff-hunk">
                {renderGap(gaps[hi2], h)}
                {segments(h.lines.filter((line) => line.index < limit), flip).map((seg) => {
                  if ('line' in seg) {
                    const line = seg.line
                    return (
                      <Fragment key={line.index}>
                        <DiffRow line={line} html={htmlFor(line)} selected={line.index >= lo && line.index <= hi} onTap={onTap} />
                        {renderAfter(line)}
                      </Fragment>
                    )
                  }
                  const row = (line: DiffLine) => (
                    <DiffRow key={line.index} line={line} html={htmlFor(line)} selected={line.index >= lo && line.index <= hi} onTap={onTap} />
                  )
                  return (
                    <Fragment key={seg.change[0].index}>
                      <div className={`dl-change${seg.change.some((l) => l.kind === 'del') && seg.change.some((l) => l.kind === 'add') ? ' dl-change-mod' : ''}`}>
                        <div className="dl-side dl-side-old">{seg.change.filter((l) => l.kind === 'del').map(row)}</div>
                        <div className="dl-side dl-side-new">{seg.change.filter((l) => l.kind === 'add').map(row)}</div>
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
