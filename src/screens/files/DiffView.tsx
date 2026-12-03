import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { PrRef, PullFile, PullRequest } from '../../api/types'
import { usePendingReview, type DraftComment } from '../../review/store'
import { usePostComment } from './api'
import { Composer } from './Composer'
import { DraftCard } from './DraftCard'
import { insertSuggestion, rangeLabel } from './format'
import { SuggestIcon } from './icons'
import { threadsForFile, type Thread } from './model'
import { lineKeys, lineNumber, lineSide, parsePatch, type DiffLine } from './patch'
import { ThreadCard } from './ThreadCard'
import type { Highlighter } from './useHighlighter'
import './DiffView.css'

const CHUNK = 800
const LONG_PRESS_MS = 450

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
    <div className={`dl dl-${line.kind}${selected ? ' dl-sel' : ''}`} data-i={line.index}>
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

function Block({ children }: { children: ReactNode }) {
  return <div className="dl-block">{children}</div>
}

export function DiffView({
  prRef,
  pr,
  file,
  wrap,
  threads,
  hl,
}: {
  prRef: PrRef
  pr: PullRequest
  file: PullFile
  wrap: boolean
  threads: Thread[] | undefined
  hl: Highlighter | null
}) {
  const parsed = useMemo(() => parsePatch(file.patch ?? ''), [file.patch])
  const language = hl ? hl.languageFor(file.filename) : null
  const html = useMemo(
    () => (hl && language ? hl.highlightHunks(parsed.hunks, language) : null),
    [hl, language, parsed],
  )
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
    [parsed, resetPost],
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

  const outdatedCount = fileThreads.outdated.length + orphanDrafts.length
  const truncated = parsed.lines.length > limit

  return (
    <div ref={rootRef} className={`diff ${wrap ? 'diff-wrap' : 'diff-nowrap'}`} style={{ ['--num-w' as string]: `${String(parsed.maxLineNo).length}ch` }}>
      <div className="diff-scroll">
        <div className="diff-inner">
          {parsed.hunks.map((h, hi2) => {
            if (h.lines.length && h.lines[0].index >= limit) return null
            return (
              <div key={hi2} className="diff-hunk">
                <div className="dl-hunkhdr">
                  <span className="dl-hunkhdr-range">{h.header.replace(/ @@.*$/, ' @@')}</span>
                  {h.section && <span className="dl-hunkhdr-sec">{h.section}</span>}
                </div>
                {h.lines.map((line) => {
                  if (line.index >= limit) return null
                  return (
                    <Fragment key={line.index}>
                      <DiffRow line={line} html={html?.get(line.index)} selected={line.index >= lo && line.index <= hi} onTap={onTap} />
                      {renderAfter(line)}
                    </Fragment>
                  )
                })}
              </div>
            )
          })}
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
