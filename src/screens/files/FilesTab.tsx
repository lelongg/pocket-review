import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { PrRef, PullRequest } from '../../api/types'
import { Spinner } from '../../components/Spinner'
import { useCodeNavigation } from '../../nav'
import { usePendingReview } from '../../review/store'
import { SubmitReviewSheet } from '../../review/SubmitReviewSheet'
import { useFiles, useReviewComments, useSetViewed, useViewedStates } from './api'
import { FileList } from './FileList'
import { FileReader } from './FileReader'
import { MarkViewedSheet } from './MarkViewedSheet'
import { groupThreads, sortFiles } from './model'
import { parseLineFocus } from './openAt'
import { formatRange, parseRange, useRangeFiles, useResolvedSpan, type RangeSpec } from './range'
import { RangeScope } from './RangeScope'
import { TreeOverlay } from './TreeOverlay'
import { useCollapsedDirs, useSidebarPref, useWrapPref } from './prefs'
import { useMediaQuery, WIDE } from '../../lib/landscape'
import { useFilesHotkeys } from './hotkeys'
import { ArrowRight } from './icons'
import './FilesTab.css'

function headerOffset(el: HTMLElement): number {
  const v = parseFloat(getComputedStyle(el).getPropertyValue('--pull-header-h'))
  return Number.isFinite(v) ? v : 96
}

export function FilesTab({ prRef, pr }: { prRef: PrRef; pr: PullRequest }) {
  const filesQ = useFiles(prRef)
  const commentsQ = useReviewComments(prRef)
  const viewedQ = useViewedStates(prRef)
  const { mutate: mutateViewed } = useSetViewed(prRef, pr)
  const review = usePendingReview(prRef)
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const rangeParam = params.get('range')
  const spec = useMemo(() => parseRange(rangeParam), [rangeParam])
  const { span, pending: spanPending } = useResolvedSpan(prRef, pr, spec)
  const rangeQ = useRangeFiles(prRef, pr, filesQ.data, span, spec.kind === 'review')
  const viewPr = useMemo(
    () => (span ? { ...pr, base: { ...pr.base, sha: span.base }, head: { ...pr.head, sha: span.head } } : pr),
    [pr, span],
  )
  const commentSide = !span ? 'any' : span.head === pr.head.sha ? 'right' : 'none'
  const nav = useCodeNavigation({ prRef, baseSha: viewPr.base.sha, headSha: viewPr.head.sha })
  const [wrap, toggleWrap] = useWrapPref()
  const wide = useMediaQuery(WIDE)
  const [sideOpen, toggleSide] = useSidebarPref()
  const [collapsed, setCollapsed] = useCollapsedDirs(`${prRef.owner}/${prRef.repo}#${prRef.number}`)
  const autoOpened = useRef(false)
  const [filter, setFilter] = useState('')
  const [sheetOpen, setSheetOpen] = useState(false)
  const [direction, setDirection] = useState<'prev' | 'next' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const listScroll = useRef(0)
  const pushed = useRef(false)

  const files = useMemo(() => sortFiles((span ? rangeQ.data?.files : filesQ.data) ?? []), [span, rangeQ.data, filesQ.data])
  const threadsByPath = useMemo(() => {
    const all = commentsQ.data ?? []
    if (commentSide === 'any') return groupThreads(all)
    return groupThreads(all.map((c) => (commentSide === 'none' || c.side === 'LEFT' ? { ...c, line: null } : c)))
  }, [commentsQ.data, commentSide])
  const viewed = viewedQ.data

  const commentCounts = useMemo(() => {
    const m = new Map<string, number>()
    threadsByPath.forEach((t, path) => m.set(path, t.length))
    for (const d of review.comments) m.set(d.path, (m.get(d.path) ?? 0) + 1)
    return m
  }, [threadsByPath, review.comments])

  const selected = params.get('file')
  const index = selected ? files.findIndex((f) => f.filename === selected) : -1
  const treeOpen = !wide && index >= 0 && params.has('tree')
  const lineParam = params.get('line')
  const sideParam = params.get('side')
  const focus = useMemo(() => parseLineFocus(lineParam, sideParam), [lineParam, sideParam])
  const clearFocus = useCallback(
    () =>
      setParams(
        (p) => {
          const n = new URLSearchParams(p)
          n.delete('line')
          n.delete('side')
          return n
        },
        { replace: true },
      ),
    [setParams],
  )

  const setRange = useCallback(
    (next: RangeSpec) =>
      setParams(
        (p) => {
          const n = new URLSearchParams(p)
          const v = formatRange(next)
          if (v) n.set('range', v)
          else n.delete('range')
          n.delete('file')
          n.delete('tree')
          n.delete('line')
          n.delete('side')
          return n
        },
        { replace: true },
      ),
    [setParams],
  )

  const toMark = useMemo(() => [...new Set(params.getAll('mark'))], [params])
  const closeMark = useCallback(
    (message?: string) => {
      if (message) setNotice(message)
      setParams(
        (p) => {
          const n = new URLSearchParams(p)
          n.delete('mark')
          n.delete('head')
          return n
        },
        { replace: true },
      )
    },
    [setParams],
  )

  const scope = <RangeScope prRef={prRef} pr={pr} spec={spec} range={rangeQ.data} onChange={setRange} />
  const rangeError = span ? rangeQ.error : null

  const scrollToTabTop = useCallback(() => {
    const el = rootRef.current
    if (!el) return
    const y = el.getBoundingClientRect().top + window.scrollY - headerOffset(el)
    if (window.scrollY > y) window.scrollTo({ top: Math.max(0, y) })
  }, [])

  const go = useCallback(
    (i: number, dir: 'prev' | 'next' | null) => {
      const f = files[i]
      if (!f) return
      const fromList = index < 0 && !wide
      if (fromList) {
        listScroll.current = window.scrollY
        pushed.current = true
      }
      if (treeOpen) pushed.current = false
      setDirection(dir)
      setParams(
        (p) => {
          const n = new URLSearchParams(p)
          n.set('file', f.filename)
          n.delete('tree')
          n.delete('line')
          n.delete('side')
          return n
        },
        { replace: !fromList },
      )
    },
    [files, index, setParams, wide, treeOpen],
  )

  const toList = useCallback(() => {
    if (wide && !sideOpen) toggleSide()
    if (pushed.current) {
      pushed.current = false
      navigate(-1)
      return
    }
    setParams(
      (p) => {
        const n = new URLSearchParams(p)
        n.delete('file')
        n.delete('tree')
        return n
      },
      { replace: true },
    )
  }, [navigate, setParams, wide, sideOpen, toggleSide])

  const treePushed = useRef(false)
  const openTree = useCallback(() => {
    treePushed.current = true
    setParams((p) => {
      const n = new URLSearchParams(p)
      n.set('tree', '1')
      n.delete('line')
      n.delete('side')
      return n
    })
  }, [setParams])

  const closeTree = useCallback(() => {
    if (treePushed.current) {
      treePushed.current = false
      navigate(-1)
      return
    }
    setParams(
      (p) => {
        const n = new URLSearchParams(p)
        n.delete('tree')
        return n
      },
      { replace: true },
    )
  }, [navigate, setParams])

  const nextUnviewed = files.findIndex((f) => viewed?.[f.filename] !== 'VIEWED')

  useEffect(() => {
    if (!wide || autoOpened.current || index >= 0 || !files.length || !viewedQ.data) return
    autoOpened.current = true
    go(nextUnviewed >= 0 ? nextUnviewed : 0, null)
  }, [wide, index, files.length, viewedQ.data, nextUnviewed, go])

  useLayoutEffect(() => {
    if (index >= 0) scrollToTabTop()
    else if (listScroll.current) {
      window.scrollTo({ top: listScroll.current })
      listScroll.current = 0
    }
  }, [index, scrollToTabTop])

  useEffect(() => {
    if (index < 0) pushed.current = false
  }, [index])

  useEffect(() => {
    if (!notice) return
    const t = window.setTimeout(() => setNotice(null), 4000)
    return () => window.clearTimeout(t)
  }, [notice])

  const setViewed = useCallback(
    (path: string | string[], v: boolean) =>
      mutateViewed(
        { paths: typeof path === 'string' ? [path] : path, viewed: v },
        { onError: (e) => setNotice(`Couldn't update viewed state: ${e.message}`) },
      ),
    [mutateViewed],
  )

  const checkFromReader = (path: string, v: boolean) => {
    setViewed(path, v)
    if (!v) return
    if (!wide) openTree()
    else if (!sideOpen) toggleSide()
  }

  const nextUnviewedAfter = (i: number) => {
    const order = [...files.slice(i + 1), ...files.slice(0, i)]
    const next = order.find((f) => viewed?.[f.filename] !== 'VIEWED')
    return next ? files.indexOf(next) : -1
  }

  const viewedNext = () => {
    const file = files[index]
    if (!file) return
    if (viewed?.[file.filename] !== 'VIEWED') setViewed(file.filename, true)
    const next = nextUnviewedAfter(index)
    if (next >= 0) go(next, next < index ? 'prev' : 'next')
    else toList()
  }

  useFilesHotkeys({
    enabled: !sheetOpen && !toMark.length,
    reading: index >= 0,
    onPrev: () => index > 0 && go(index - 1, 'prev'),
    onNext: () => (index < 0 ? go(nextUnviewed >= 0 ? nextUnviewed : 0, null) : index < files.length - 1 && go(index + 1, 'next')),
    onViewedNext: () => index >= 0 && viewedNext(),
    onToggleViewed: () => index >= 0 && setViewed(files[index].filename, viewed?.[files[index].filename] !== 'VIEWED'),
    onList: () => (wide ? toggleSide() : index >= 0 && (treeOpen ? closeTree() : openTree())),
    onReview: () => setSheetOpen(true),
    onWrap: toggleWrap,
    rootRef,
  })

  const list = (sidebar: boolean) => (
    <FileList
      files={files}
      viewed={viewed}
      filter={filter}
      onFilter={setFilter}
      onOpen={(i) => (treeOpen && i === index ? closeTree() : go(i, null))}
      onSetViewed={setViewed}
      commentCounts={commentCounts}
      pendingCount={review.comments.length}
      onOpenReview={() => setSheetOpen(true)}
      scope={scope}
      activePath={index >= 0 ? files[index].filename : undefined}
      sidebar={sidebar}
      collapsed={collapsed}
      onCollapsed={setCollapsed}
    />
  )

  let content
  if (filesQ.isPending || spanPending) content = <Spinner label="Loading files…" />
  else if (span && rangeQ.isPending) content = <Spinner label="Comparing commits…" />
  else if (rangeError)
    content = (
      <div className="error-box">
        <div>Couldn't compare these commits: {rangeError.message}</div>
        <button className="btn files-retry" onClick={() => rangeQ.refetch()}>
          Retry
        </button>
        <button className="btn files-retry" onClick={() => setRange({ kind: 'all' })}>
          Show all changes
        </button>
      </div>
    )
  else if (filesQ.error)
    content = (
      <div className="error-box">
        <div>Couldn't load files: {filesQ.error.message}</div>
        <button className="btn files-retry" onClick={() => filesQ.refetch()}>
          Retry
        </button>
      </div>
    )
  else if (!files.length && span)
    content = (
      <div className="flist">
        <div className="flist-toolbar">{scope}</div>
        <div className="range-empty">
          <div className="muted">{spec.kind === 'review' ? 'Nothing new since your last review.' : 'No file changes in these commits.'}</div>
          <button className="btn" onClick={() => setRange({ kind: 'all' })}>
            Show all changes
          </button>
        </div>
      </div>
    )
  else if (!files.length) content = <div className="files-empty muted">No files changed.</div>
  else if (wide)
    content = (
      <div className={`files-split${sideOpen ? ' has-side' : ''}`}>
        {sideOpen && <aside className="files-side">{list(true)}</aside>}
        <div className="files-main">
          {index >= 0 ? (
            reader()
          ) : (
            <div className="files-done">
              <div className="files-done-title">
                {nextUnviewed >= 0 ? 'Pick a file to start' : 'All files viewed'}
              </div>
              <div className="muted">
                {files.filter((f) => viewed?.[f.filename] !== 'VIEWED').length} / {files.length} files left
              </div>
              <div className="files-done-actions">
                <button className="btn" onClick={() => go(nextUnviewed >= 0 ? nextUnviewed : 0, null)}>
                  {nextUnviewed >= 0 ? 'Next unviewed' : 'Read again'}
                  <ArrowRight size={18} />
                </button>
                <button className="btn btn-primary" onClick={() => setSheetOpen(true)}>
                  Finish review
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    )
  else if (index >= 0)
    content = (
      <>
        {reader()}
        {treeOpen && (
          <TreeOverlay current={files[index].filename} onClose={closeTree}>
            {list(false)}
          </TreeOverlay>
        )}
      </>
    )
  else content = list(false)

  function reader() {
    return (
      <FileReader
        prRef={prRef}
        pr={viewPr}
        files={files}
        index={index}
        direction={direction}
        viewed={viewed?.[files[index].filename]}
        onSetViewed={checkFromReader}
        onGo={(i) => go(i, i < index ? 'prev' : 'next')}
        onViewedNext={viewedNext}
        hasNextUnviewed={index >= 0 && nextUnviewedAfter(index) >= 0}
        onList={wide ? toggleSide : openTree}
        inlineActions={wide}
        listLabel={wide ? (sideOpen ? 'Hide file tree' : 'Show file tree') : undefined}
        wrap={wrap}
        onToggleWrap={toggleWrap}
        threads={threadsByPath.get(files[index].filename)}
        pendingCount={review.comments.length}
        onOpenReview={() => setSheetOpen(true)}
        onCodeTap={nav.onCodeTap}
        focus={focus}
        onFocusDone={clearFocus}
        commentSide={commentSide}
      />
    )
  }

  return (
    <div ref={rootRef} className="files-tab">
      {content}
      {notice && (
        <div className="files-notice" role="status" onClick={() => setNotice(null)}>
          {notice}
        </div>
      )}
      {toMark.length > 0 && filesQ.data && (
        <MarkViewedSheet prRef={prRef} pr={pr} files={filesQ.data} paths={toMark} head={params.get('head')} onDone={closeMark} />
      )}
      <SubmitReviewSheet prRef={prRef} pr={pr} open={sheetOpen} onClose={() => setSheetOpen(false)} />
      {nav.sheet}
    </div>
  )
}
