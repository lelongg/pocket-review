import { useCallback, useEffect, useRef, useState } from 'react'
import type { PrRef, PullFile, PullRequest } from '../../api/types'
import type { CodeTap } from '../../nav'
import type { ViewedState } from './api'
import { usePrefetchFileContent } from './content'
import { DiffView, type FoldRequest, type FoldState, type LineFocus } from './DiffView'
import { ArrowRight, CheckIcon, ChevronLeft, ChevronRight, ExternalIcon, FoldAllIcon, ListIcon, NoWrapIcon, StatusIcon, UnfoldAllIcon, WrapIcon } from './icons'
import { HoldOldButton } from './HoldOldButton'
import { githubFileAnchor, splitPath, type Thread } from './model'
import { ReviewButton } from './ReviewButton'
import { useFlipPref } from './prefs'
import { Icon } from '../../components/Icon'
import { useSwipe } from './useSwipe'
import { ViewedCheckbox } from './ViewedCheckbox'
import './FileReader.css'

export function FileReader({
  prRef,
  pr,
  files,
  index,
  direction,
  viewed,
  onSetViewed,
  onGo,
  onViewedNext,
  hasNextUnviewed,
  onList,
  listLabel,
  inlineActions,
  wrap,
  onToggleWrap,
  threads,
  pendingCount,
  onOpenReview,
  onCodeTap,
  focus,
  onFocusDone,
  commentSide,
}: {
  prRef: PrRef
  pr: PullRequest
  files: PullFile[]
  index: number
  direction: 'prev' | 'next' | null
  viewed: ViewedState | undefined
  onSetViewed: (path: string, viewed: boolean) => void
  onGo: (index: number) => void
  onViewedNext: () => void
  hasNextUnviewed: boolean
  onList: () => void
  listLabel?: string
  inlineActions?: boolean
  wrap: boolean
  onToggleWrap: () => void
  threads: Thread[] | undefined
  pendingCount: number
  onOpenReview: () => void
  onCodeTap?: (tap: CodeTap) => boolean
  focus?: LineFocus | null
  onFocusDone?: () => void
  commentSide?: 'any' | 'right' | 'none'
}) {
  const file = files[index]
  const { dir, base } = splitPath(file.filename)
  const isViewed = viewed === 'VIEWED'
  const hasPrev = index > 0
  const hasNext = index < files.length - 1
  const bodyRef = useRef<HTMLDivElement>(null)
  const [hint, setHint] = useState<'prev' | 'next' | null>(null)
  const [pathOpen, setPathOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const copyPath = () => {
    void navigator.clipboard?.writeText(file.filename).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    }, () => undefined)
  }
  const flip = useFlipPref()
  const [foldState, setFoldState] = useState<FoldState | null>(null)
  const [foldRequest, setFoldRequest] = useState<FoldRequest | null>(null)
  const onFoldState = useCallback((s: FoldState) => setFoldState(s), [])
  const foldHere = foldState?.path === file.filename && foldState.available ? foldState : null
  const toggleFoldAll = () =>
    setFoldRequest((cur) => ({ path: file.filename, seq: (cur?.seq ?? 0) + 1, fold: !foldHere?.folded }))
  usePrefetchFileContent(pr, files[index + 1])

  useSwipe(bodyRef, {
    onPrev: hasPrev ? () => onGo(index - 1) : undefined,
    onNext: hasNext ? () => onGo(index + 1) : undefined,
    onHint: setHint,
  })

  const viewedLabel = isViewed ? (hasNextUnviewed ? 'Next unviewed' : 'All files') : hasNextUnviewed ? 'Viewed & next' : 'Mark viewed'
  const hintFile = hint === 'prev' ? files[index - 1] : hint === 'next' ? files[index + 1] : null

  const actions = (
    <>
      <button className="btn nav-btn" aria-label="Previous file" title="Previous file (k)" disabled={!hasPrev} onClick={() => onGo(index - 1)}>
        <ChevronLeft size={22} />
      </button>
      <button className="btn nav-btn" aria-label="Next file" title="Next file (j)" disabled={!hasNext} onClick={() => onGo(index + 1)}>
        <ChevronRight size={22} />
      </button>
      <button className={`btn grow viewed-next ${isViewed ? '' : 'btn-success'}`} aria-label={viewedLabel} title={`${viewedLabel} (v)`} onClick={onViewedNext}>
        <span className="rail-icon" aria-hidden="true">
          {isViewed ? <ArrowRight size={22} /> : <CheckIcon size={20} />}
        </span>
        <span className="bar-text">{viewedLabel}</span>
        <span className="rail-text" aria-hidden="true">{isViewed ? (hasNextUnviewed ? 'Next' : 'Files') : 'Viewed'}</span>
      </button>
      <ReviewButton count={pendingCount} onClick={onOpenReview} compact />
      {flip && file.patch && file.status !== 'added' && file.status !== 'removed' && <HoldOldButton />}
    </>
  )

  return (
    <div className={`reader${inlineActions ? ' has-inline-actions' : ''}`}>
      <div className="reader-head">
        <button className="icon-btn" aria-label={listLabel ?? 'All files'} title={`${listLabel ?? 'All files'} (b)`} onClick={onList}>
          <ListIcon size={22} />
        </button>
        <button
          type="button"
          className="reader-name"
          aria-expanded={pathOpen}
          aria-label={pathOpen ? 'Hide full path' : 'Show full path'}
          onClick={() => setPathOpen((o) => !o)}
        >
          <span className="reader-base">
            <StatusIcon status={file.status} size={16} />
            <span>{base}</span>
          </span>
          <span className="reader-meta">
            <span className="reader-pos">
              {index + 1}/{files.length}
            </span>
            {dir && (
              <span className="reader-dir path-tail">
                <bdi>{dir}/</bdi>
              </span>
            )}
            {file.additions > 0 && <span className="num-add">+{file.additions}</span>}
            {file.deletions > 0 && <span className="num-del">−{file.deletions}</span>}
          </span>
        </button>
        {file.patch && foldHere && (
          <button
            className="icon-btn"
            aria-label={foldHere.folded ? 'Unfold all blocks' : 'Fold all blocks'}
            title={foldHere.folded ? 'Unfold all' : 'Fold all'}
            onClick={toggleFoldAll}
          >
            {foldHere.folded ? <UnfoldAllIcon size={20} /> : <FoldAllIcon size={20} />}
          </button>
        )}
        {file.patch && (
        <button
          className={`icon-btn wrap-toggle${wrap ? ' on' : ''}`}
          aria-label="Soft wrap long lines"
          aria-pressed={wrap}
          title={wrap ? 'Soft wrap: on (w)' : 'Soft wrap: off (w)'}
          onClick={onToggleWrap}
        >
          {wrap ? <WrapIcon size={20} /> : <NoWrapIcon size={20} />}
        </button>
        )}
        {inlineActions && <div className="reader-actions">{actions}</div>}
        <ViewedCheckbox state={viewed} onChange={(v) => onSetViewed(file.filename, v)} />
        {pathOpen && (
          <div className="reader-fullpath">
            <span className="reader-fullpath-text">
              {dir && <span className="reader-fullpath-dir">{dir}/</span>}
              {base}
            </span>
            <button type="button" className="icon-btn" aria-label="Copy path" onClick={copyPath}>
              <Icon name={copied ? 'check' : 'copy'} size={18} />
            </button>
          </div>
        )}
      </div>

      <div ref={bodyRef} className="reader-swipe">
      <div key={file.filename} className={`reader-body${direction ? ` enter-${direction}` : ''}`}>
        {file.previous_filename && file.previous_filename !== file.filename && (
          <div className="reader-renamed">
            Renamed from <span className="mono">{file.previous_filename}</span>
          </div>
        )}
        {(file.status === 'added' || file.status === 'removed') && file.patch && (
          <div className={`reader-whole reader-whole-${file.status}`}>
            <StatusIcon status={file.status} size={14} />
            {file.status === 'added' ? 'New file' : 'Deleted file'}
            <span className="reader-whole-count">
              {file.status === 'added' ? file.additions : file.deletions} {(file.status === 'added' ? file.additions : file.deletions) === 1 ? 'line' : 'lines'}
            </span>
          </div>
        )}
        {file.patch ? (
          <DiffView
            prRef={prRef}
            pr={pr}
            file={file}
            wrap={wrap}
            flip={flip}
            foldRequest={foldRequest}
            onFoldState={onFoldState}
            threads={threads}
            onCodeTap={onCodeTap}
            focus={focus}
            onFocusDone={onFocusDone}
            commentSide={commentSide}
          />
        ) : (
          <NoPatch pr={pr} file={file} />
        )}
        <div className="reader-end">
          {hasNext ? (
            <button className="reader-end-next" onClick={() => onGo(index + 1)}>
              <span className="muted">Next file</span>
              <span className="reader-end-name">{splitPath(files[index + 1].filename).base}</span>
              <ArrowRight size={18} />
            </button>
          ) : (
            <span className="muted">End of changes</span>
          )}
        </div>
      </div>
      </div>

      {hintFile && (
        <div className={`swipe-hint swipe-${hint}`} aria-hidden="true">
          {hint === 'prev' && <ChevronLeft size={16} />}
          <span>{splitPath(hintFile.filename).base}</span>
          {hint === 'next' && <ChevronRight size={16} />}
        </div>
      )}

      {!inlineActions && (
        <div className="files-bottombar is-reader">
          {actions}
        </div>
      )}
    </div>
  )
}

function NoPatch({ pr, file }: { pr: PullRequest; file: PullFile }) {
  const [href, setHref] = useState(`${pr.html_url}/files`)
  useEffect(() => {
    let alive = true
    githubFileAnchor(pr.html_url, file.filename).then((u) => alive && setHref(u))
    return () => {
      alive = false
    }
  }, [pr.html_url, file.filename])

  const renamedOnly = file.status === 'renamed' && file.changes === 0
  return (
    <div className="nopatch">
      <div className="nopatch-title">
        {renamedOnly
          ? 'File renamed without changes'
          : file.changes === 0
            ? 'Binary file not shown'
            : 'Diff too large to display here'}
      </div>
      {!renamedOnly && (
        <p className="muted">
          {file.changes === 0
            ? 'This looks like a binary file, so there are no lines to review.'
            : `GitHub didn't include a patch for this file (${file.additions + file.deletions} changed lines).`}
        </p>
      )}
      <a className="btn" href={href} target="_blank" rel="noopener noreferrer">
        <ExternalIcon size={18} />
        View on GitHub
      </a>
    </div>
  )
}
