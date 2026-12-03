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
import { groupThreads, sortFiles } from './model'
import { parseLineFocus } from './openAt'
import { useWrapPref } from './prefs'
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
  const nav = useCodeNavigation({ prRef, baseSha: pr.base.sha, headSha: pr.head.sha })
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [wrap, toggleWrap] = useWrapPref()
  const [filter, setFilter] = useState('')
  const [sheetOpen, setSheetOpen] = useState(false)
  const [direction, setDirection] = useState<'prev' | 'next' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const listScroll = useRef(0)
  const pushed = useRef(false)

  const files = useMemo(() => sortFiles(filesQ.data ?? []), [filesQ.data])
  const threadsByPath = useMemo(() => groupThreads(commentsQ.data ?? []), [commentsQ.data])
  const viewed = viewedQ.data

  const commentCounts = useMemo(() => {
    const m = new Map<string, number>()
    threadsByPath.forEach((t, path) => m.set(path, t.length))
    for (const d of review.comments) m.set(d.path, (m.get(d.path) ?? 0) + 1)
    return m
  }, [threadsByPath, review.comments])

  const selected = params.get('file')
  const index = selected ? files.findIndex((f) => f.filename === selected) : -1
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
      const fromList = index < 0
      if (fromList) {
        listScroll.current = window.scrollY
        pushed.current = true
      }
      setDirection(dir)
      setParams(
        (p) => {
          const n = new URLSearchParams(p)
          n.set('file', f.filename)
          n.delete('line')
          n.delete('side')
          return n
        },
        { replace: !fromList },
      )
    },
    [files, index, setParams],
  )

  const toList = useCallback(() => {
    if (pushed.current) {
      pushed.current = false
      navigate(-1)
      return
    }
    setParams(
      (p) => {
        const n = new URLSearchParams(p)
        n.delete('file')
        return n
      },
      { replace: true },
    )
  }, [navigate, setParams])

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
    (path: string, v: boolean) =>
      mutateViewed(
        { path, viewed: v },
        { onError: (e) => setNotice(`Couldn't update viewed state: ${e.message}`) },
      ),
    [mutateViewed],
  )

  const viewedNext = () => {
    const file = files[index]
    if (!file) return
    if (viewed?.[file.filename] === 'VIEWED') {
      if (index < files.length - 1) go(index + 1, 'next')
      else toList()
      return
    }
    setViewed(file.filename, true)
    const order = [...files.slice(index + 1), ...files.slice(0, index)]
    const next = order.find((f) => viewed?.[f.filename] !== 'VIEWED')
    if (next) go(files.indexOf(next), 'next')
    else toList()
  }

  let content
  if (filesQ.isPending) content = <Spinner label="Loading files…" />
  else if (filesQ.error)
    content = (
      <div className="error-box">
        <div>Couldn't load files: {filesQ.error.message}</div>
        <button className="btn files-retry" onClick={() => filesQ.refetch()}>
          Retry
        </button>
      </div>
    )
  else if (!files.length) content = <div className="files-empty muted">No files changed.</div>
  else if (index >= 0)
    content = (
      <FileReader
        prRef={prRef}
        pr={pr}
        files={files}
        index={index}
        direction={direction}
        viewed={viewed?.[files[index].filename]}
        onSetViewed={setViewed}
        onGo={(i) => go(i, i < index ? 'prev' : 'next')}
        onViewedNext={viewedNext}
        onList={toList}
        wrap={wrap}
        onToggleWrap={toggleWrap}
        threads={threadsByPath.get(files[index].filename)}
        pendingCount={review.comments.length}
        onOpenReview={() => setSheetOpen(true)}
        onCodeTap={nav.onCodeTap}
        focus={focus}
        onFocusDone={clearFocus}
      />
    )
  else
    content = (
      <FileList
        files={files}
        viewed={viewed}
        filter={filter}
        onFilter={setFilter}
        onOpen={(i) => go(i, null)}
        onSetViewed={setViewed}
        commentCounts={commentCounts}
        pendingCount={review.comments.length}
        onOpenReview={() => setSheetOpen(true)}
      />
    )

  return (
    <div ref={rootRef} className="files-tab">
      {content}
      {notice && (
        <div className="files-notice" role="status" onClick={() => setNotice(null)}>
          {notice}
        </div>
      )}
      <SubmitReviewSheet prRef={prRef} pr={pr} open={sheetOpen} onClose={() => setSheetOpen(false)} />
      {nav.sheet}
    </div>
  )
}
