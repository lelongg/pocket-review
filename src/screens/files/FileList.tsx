import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { PullFile } from '../../api/types'
import type { ViewedMap } from './api'
import { ArrowRight, ChatIcon, FoldAllIcon, UnfoldAllIcon, CloseIcon, SearchIcon, StatusIcon } from './icons'
import { Icon } from '../../components/Icon'
import { buildTree, splitPath, type TreeDir, type TreeFile } from './model'
import { ReviewButton } from './ReviewButton'
import { ViewedCheckbox } from './ViewedCheckbox'
import './FileList.css'

const HIDE_KEY = 'pocket-review.hide-viewed'

function readHide() {
  try {
    return localStorage.getItem(HIDE_KEY) === '1'
  } catch {
    return false
  }
}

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
  activePath,
  sidebar,
  collapsed,
  onCollapsed,
}: {
  files: PullFile[]
  viewed: ViewedMap | undefined
  filter: string
  onFilter: (v: string) => void
  onOpen: (index: number) => void
  onSetViewed: (path: string | string[], viewed: boolean) => void
  commentCounts: Map<string, number>
  pendingCount: number
  onOpenReview: () => void
  scope?: ReactNode
  activePath?: string
  sidebar?: boolean
  collapsed: Set<string>
  onCollapsed: (next: Set<string>) => void
}) {
  const activeRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' })
  }, [activePath])
  const viewedCount = files.filter((f) => viewed?.[f.filename] === 'VIEWED').length
  const totals = useMemo(
    () => files.reduce((a, f) => ({ add: a.add + f.additions, del: a.del + f.deletions }), { add: 0, del: 0 }),
    [files],
  )

  const [hideViewed, setHideViewed] = useState(readHide)
  const q = filter.trim().toLowerCase()

  const tree = useMemo(() => {
    const items: TreeFile[] = []
    files.forEach((file, index) => {
      if (q && !file.filename.toLowerCase().includes(q)) return
      if (hideViewed && viewed?.[file.filename] === 'VIEWED') return
      items.push({ file, index })
    })
    return { root: buildTree(items), count: items.length }
  }, [files, q, hideViewed, viewed])

  const toggleHide = () => {
    const next = !hideViewed
    setHideViewed(next)
    try {
      localStorage.setItem(HIDE_KEY, next ? '1' : '0')
    } catch {
      return
    }
  }

  const dirPaths = useMemo(() => {
    const out: string[] = []
    const walk = (d: TreeDir) => {
      for (const c of d.dirs) {
        out.push(c.path)
        walk(c)
      }
    }
    walk(tree.root)
    return out
  }, [tree])
  const allCollapsed = dirPaths.length > 0 && dirPaths.every((p) => collapsed.has(p))
  const toggleAll = () =>
    onCollapsed(allCollapsed ? new Set([...collapsed].filter((p) => !dirPaths.includes(p))) : new Set([...collapsed, ...dirPaths]))

  const toggleDir = (path: string) => {
    const next = new Set(collapsed)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    onCollapsed(next)
  }

  const fileRow = ({ file, index }: TreeFile, depth: number) => {
    const state = viewed?.[file.filename]
    const count = commentCounts.get(file.filename) ?? 0
    return (
      <div
        key={file.filename}
        ref={file.filename === activePath ? activeRef : undefined}
        aria-current={file.filename === activePath ? 'true' : undefined}
        title={sidebar ? file.filename : undefined}
        className={`flist-row${state === 'VIEWED' ? ' is-viewed' : ''}${file.filename === activePath ? ' is-active' : ''}`}
        style={{ '--depth': depth } as CSSProperties}
        role="button"
        tabIndex={0}
        onClick={() => onOpen(index)}
        onKeyDown={(e) => e.key === 'Enter' && onOpen(index)}
      >
        <StatusIcon status={file.status} size={15} />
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
  }

  const dirFiles = (d: TreeDir) => {
    const prefix = d.path + '/'
    return files.filter((f) => f.filename.startsWith(prefix) && (!q || f.filename.toLowerCase().includes(q)))
  }

  const dirNode = (d: TreeDir, depth: number): ReactNode => {
    const open = !!q || !collapsed.has(d.path)
    const inDir = dirFiles(d)
    const total = inDir.length
    const seen = inDir.filter((f) => viewed?.[f.filename] === 'VIEWED').length
    const done = total > 0 && seen === total
    return (
      <div key={d.path} className="flist-node">
        <div className={`flist-dir-row${done ? ' is-done' : ''}`}>
          <button
            type="button"
            className="flist-dir"
            style={{ '--depth': depth } as CSSProperties}
            aria-expanded={open}
            onClick={() => toggleDir(d.path)}
          >
            <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
            <span className="flist-dir-name">{d.name}</span>
            <span className="flist-dir-count">
              {total - seen}/{total}
            </span>
          </button>
          <ViewedCheckbox
            state={done ? 'VIEWED' : undefined}
            mixed={seen > 0 && !done}
            name={`${d.name}/`}
            onChange={(v) =>
              onSetViewed(
                inDir.filter((f) => (viewed?.[f.filename] === 'VIEWED') !== v).map((f) => f.filename),
                v,
              )
            }
          />
        </div>
        {open && (
          <>
            {d.dirs.map((c) => dirNode(c, depth + 1))}
            {d.files.map((f) => fileRow(f, depth + 1))}
          </>
        )}
      </div>
    )
  }

  const nextUnviewed = files.findIndex((f) => viewed?.[f.filename] !== 'VIEWED')
  const startLabel = viewedCount === 0 ? 'Start reviewing' : nextUnviewed >= 0 ? 'Next unviewed' : 'Read again'
  const pct = files.length ? (viewedCount / files.length) * 100 : 0

  return (
    <div className={`flist${sidebar ? ' is-sidebar' : ''}`}>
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
            <strong>{files.length - viewedCount}</strong> / {files.length} left
          </span>
          <button type="button" className={`flist-hide${hideViewed ? ' is-on' : ''}`} aria-pressed={hideViewed} onClick={toggleHide}>
            <Icon name="eye" size={15} />
            {hideViewed ? 'Viewed hidden' : 'Hide viewed'}
          </button>
          {dirPaths.length > 0 && !q && (
            <button
              type="button"
              className="flist-fold"
              aria-label={allCollapsed ? 'Expand all folders' : 'Collapse all folders'}
              title={allCollapsed ? 'Expand all' : 'Collapse all'}
              onClick={toggleAll}
            >
              {allCollapsed ? <UnfoldAllIcon size={16} /> : <FoldAllIcon size={16} />}
            </button>
          )}
          <span className="flist-totals">
            <span className="num-add">+{totals.add.toLocaleString()}</span>
            <span className="num-del">−{totals.del.toLocaleString()}</span>
          </span>
        </div>
        <div className="flist-bar" role="progressbar" aria-valuenow={viewedCount} aria-valuemax={files.length}>
          <div style={{ width: `${pct}%` }} />
        </div>
      </div>

      {tree.count === 0 &&
        (q ? (
          <div className="flist-empty muted">No files match “{filter}”</div>
        ) : (
          <div className="flist-empty">
            <div className="muted">All files viewed.</div>
            <button className="btn" onClick={toggleHide}>
              Show viewed files
            </button>
          </div>
        ))}

      <div className="flist-tree">
        {tree.root.dirs.map((d) => dirNode(d, 0))}
        {tree.root.files.map((f) => fileRow(f, 0))}
      </div>

      {!sidebar && (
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
      )}
    </div>
  )
}

function noPatchLabel(file: PullFile): string {
  if (file.status === 'renamed' && file.changes === 0) return ''
  return file.changes === 0 ? 'binary' : 'large diff'
}
