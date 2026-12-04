import { useMemo, type ReactNode } from 'react'
import type { PullFile } from '../../api/types'
import type { ViewedMap } from './api'
import { ArrowRight, ChatIcon, CloseIcon, SearchIcon, StatusIcon } from './icons'
import { splitPath } from './model'
import { ReviewButton } from './ReviewButton'
import { ViewedCheckbox } from './ViewedCheckbox'
import './FileList.css'

export function FileList({
  files,
  viewed,
  filter,
  onFilter,
  onOpen,
  onSetViewed,
  commentCounts,
  pendingCount,
  onOpenReview,
  scope,
}: {
  files: PullFile[]
  viewed: ViewedMap | undefined
  filter: string
  onFilter: (v: string) => void
  onOpen: (index: number) => void
  onSetViewed: (path: string, viewed: boolean) => void
  commentCounts: Map<string, number>
  pendingCount: number
  onOpenReview: () => void
  scope?: ReactNode
}) {
  const viewedCount = files.filter((f) => viewed?.[f.filename] === 'VIEWED').length
  const totals = useMemo(
    () => files.reduce((a, f) => ({ add: a.add + f.additions, del: a.del + f.deletions }), { add: 0, del: 0 }),
    [files],
  )

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const out: { dir: string; items: { file: PullFile; index: number }[] }[] = []
    files.forEach((file, index) => {
      if (q && !file.filename.toLowerCase().includes(q)) return
      const { dir } = splitPath(file.filename)
      const last = out[out.length - 1]
      if (last && last.dir === dir) last.items.push({ file, index })
      else out.push({ dir, items: [{ file, index }] })
    })
    return out
  }, [files, filter])

  const nextUnviewed = files.findIndex((f) => viewed?.[f.filename] !== 'VIEWED')
  const startLabel = viewedCount === 0 ? 'Start reviewing' : nextUnviewed >= 0 ? 'Next unviewed' : 'Read again'
  const pct = files.length ? (viewedCount / files.length) * 100 : 0

  return (
    <div className="flist">
      <div className="flist-toolbar">
        {scope}
        <label className="flist-search">
          <SearchIcon size={18} />
          <input
            type="search"
            inputMode="search"
            placeholder="Filter files"
            value={filter}
            onChange={(e) => onFilter(e.target.value)}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
          {filter && (
            <button className="icon-btn flist-clear" aria-label="Clear filter" onClick={() => onFilter('')}>
              <CloseIcon size={18} />
            </button>
          )}
        </label>
        <div className="flist-progress">
          <span>
            <strong>{viewedCount}</strong> / {files.length} viewed
          </span>
          <span className="flist-totals">
            <span className="num-add">+{totals.add.toLocaleString()}</span>
            <span className="num-del">−{totals.del.toLocaleString()}</span>
          </span>
        </div>
        <div className="flist-bar" role="progressbar" aria-valuenow={viewedCount} aria-valuemax={files.length}>
          <div style={{ width: `${pct}%` }} />
        </div>
      </div>

      {groups.length === 0 && <div className="flist-empty muted">No files match “{filter}”</div>}

      {groups.map((g, gi) => (
        <section key={`${g.dir}-${gi}`} className="flist-group">
          <div className="flist-dir">{g.dir ? `${g.dir}/` : 'Root'}</div>
          {g.items.map(({ file, index }) => {
            const state = viewed?.[file.filename]
            const count = commentCounts.get(file.filename) ?? 0
            return (
              <div
                key={file.filename}
                className={`flist-row${state === 'VIEWED' ? ' is-viewed' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => onOpen(index)}
                onKeyDown={(e) => e.key === 'Enter' && onOpen(index)}
              >
                <StatusIcon status={file.status} />
                <div className="flist-name">
                  <span className="flist-base">{splitPath(file.filename).base}</span>
                  <span className="flist-stats">
                    {file.additions > 0 && <span className="num-add">+{file.additions}</span>}
                    {file.deletions > 0 && <span className="num-del">−{file.deletions}</span>}
                    {!file.patch && noPatchLabel(file) && <span className="muted">{noPatchLabel(file)}</span>}
                    {file.previous_filename && <span className="muted flist-from">renamed from {splitPath(file.previous_filename).base}</span>}
                    {count > 0 && (
                      <span className="flist-comments">
                        <ChatIcon size={13} />
                        {count}
                      </span>
                    )}
                  </span>
                </div>
                <ViewedCheckbox state={state} onChange={(v) => onSetViewed(file.filename, v)} />
              </div>
            )
          })}
        </section>
      ))}

      <div className="files-bottombar">
        {files.length > 0 && (
          <button
            className="btn grow"
            aria-label={startLabel}
            onClick={() => onOpen(nextUnviewed >= 0 ? nextUnviewed : 0)}
          >
            <span className="bar-text">{startLabel}</span>
            <ArrowRight size={18} />
            <span className="rail-text">{viewedCount === 0 ? 'Start' : nextUnviewed >= 0 ? 'Next' : 'Again'}</span>
          </button>
        )}
        <ReviewButton count={pendingCount} onClick={onOpenReview} />
      </div>
    </div>
  )
}

function noPatchLabel(file: PullFile): string {
  if (file.status === 'renamed' && file.changes === 0) return ''
  return file.changes === 0 ? 'binary' : 'large diff'
}
