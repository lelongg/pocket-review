import { useMemo, useState } from 'react'
import { useCommits, type Commit } from '../../api/pull'
import type { PrRef, PullRequest } from '../../api/types'
import { BottomSheet } from '../../components/BottomSheet'
import { Icon } from '../../components/Icon'
import { relativeTime } from '../../lib/time'
import { commitIndex, commitsSince, spanOf, useLastReview, type LastReview, type RangeFiles, type RangeSpec } from './range'
import './RangeScope.css'

const short = (sha: string) => sha.slice(0, 7)
const title = (c: Commit) => c.commit.message.split('\n')[0]
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

function selectionOf(commits: Commit[], spec: RangeSpec): [number, number] | null {
  if (spec.kind !== 'commits') return null
  const hi = commitIndex(commits, spec.head)
  const lo = commits.findIndex((c) => c.parents?.[0]?.sha.startsWith(spec.base))
  if (hi < 0 || lo < 0 || lo > hi) return null
  return [lo, hi]
}

export function RangeScope({
  prRef,
  pr,
  spec,
  range,
  onChange,
}: {
  prRef: PrRef
  pr: PullRequest
  spec: RangeSpec
  range: RangeFiles | undefined
  onChange: (spec: RangeSpec) => void
}) {
  const [open, setOpen] = useState(false)
  const commitsQ = useCommits(prRef)
  const commits = useMemo(() => commitsQ.data ?? [], [commitsQ.data])
  const last = useLastReview(prRef)
  const since = useMemo(() => (last && commits.length ? commitsSince(commits, last) : null), [last, commits])
  const upToDate = !!last && last.sha === pr.head.sha

  let label: string
  let sub: string | null = null
  let accent = false
  if (spec.kind === 'review' && last) {
    label = 'Since your review'
    sub = upToDate
      ? `Nothing new · reviewed ${relativeTime(last.at)}`
      : `${range?.rewritten || since?.rewritten ? 'Branch rewritten' : plural(since?.count ?? range?.aheadBy ?? 0, 'new commit')} · reviewed ${relativeTime(last.at)}`
  } else if (spec.kind === 'commits') {
    const sel = selectionOf(commits, spec)
    if (sel && sel[0] === sel[1]) {
      label = `Commit ${short(commits[sel[0]].sha)}`
      sub = title(commits[sel[0]])
    } else {
      label = sel ? plural(sel[1] - sel[0] + 1, 'commit') : 'Commit range'
      sub = `${short(spec.base)}..${short(spec.head)}`
    }
  } else {
    label = 'All changes'
    if (last && !upToDate && since && (since.count > 0 || since.rewritten)) {
      sub = since.rewritten ? 'Branch rewritten since your review' : `${plural(since.count, 'new commit')} since your review`
      accent = true
    } else if (commits.length > 1) sub = `${commits.length} commits`
  }

  return (
    <>
      <button className={`rscope${accent ? ' is-accent' : ''}${spec.kind !== 'all' ? ' is-active' : ''}`} onClick={() => setOpen(true)}>
        <Icon name="commit" size={18} />
        <span className="rscope-text">
          <span className="rscope-label">{label}</span>
          {sub && <span className="rscope-sub">{sub}</span>}
        </span>
        {accent ? (
          <span
            className="rscope-quick"
            role="button"
            tabIndex={0}
            onClick={(e) => {
              e.stopPropagation()
              onChange({ kind: 'review' })
            }}
          >
            Show
          </span>
        ) : (
          <Icon name="chevronDown" size={18} />
        )}
      </button>
      {open && (
        <RangeSheet
          onClose={() => setOpen(false)}
          pr={pr}
          commits={commits}
          loading={commitsQ.isPending}
          last={last}
          since={since}
          spec={spec}
          onChange={(s) => {
            onChange(s)
            setOpen(false)
          }}
        />
      )}
    </>
  )
}

function RangeSheet({
  onClose,
  pr,
  commits,
  loading,
  last,
  since,
  spec,
  onChange,
}: {
  onClose: () => void
  pr: PullRequest
  commits: Commit[]
  loading: boolean
  last: LastReview | null | undefined
  since: { count: number; rewritten: boolean } | null
  spec: RangeSpec
  onChange: (spec: RangeSpec) => void
}) {
  const [sel, setSel] = useState<[number, number] | null>(() => selectionOf(commits, spec))

  const reviewedAt = last ? commitIndex(commits, last.sha) : -1
  const isNew = (c: Commit, i: number) =>
    !!last && (reviewedAt >= 0 ? i > reviewedAt : (c.commit.committer?.date ?? '') > last.at)
  const lo = sel ? Math.min(...sel) : -1
  const hi = sel ? Math.max(...sel) : -1

  const tap = (i: number) =>
    setSel((cur) => {
      if (!cur) return [i, i]
      if (cur[0] === cur[1]) return cur[0] === i ? null : [cur[0], i]
      return [i, i]
    })

  const apply = () => {
    if (!sel) return
    const span = spanOf(commits, lo, hi)
    if (!span) return
    if (span.head === pr.head.sha && lo === 0) onChange({ kind: 'all' })
    else onChange({ kind: 'commits', base: span.base, head: span.head })
  }

  const reviewSub = !last
    ? "You haven't reviewed this pull request yet"
    : last.sha === pr.head.sha
      ? `Nothing new since ${relativeTime(last.at)}`
      : since?.rewritten
        ? `Branch was force-pushed since ${relativeTime(last.at)}; compares your reviewed version with the latest`
        : `${plural(since?.count ?? 0, 'commit')} since ${relativeTime(last.at)}`

  return (
    <BottomSheet open onClose={onClose} title="Show changes from">
      <div className="rsheet">
        <button className={`rsheet-opt${spec.kind === 'all' ? ' is-on' : ''}`} onClick={() => onChange({ kind: 'all' })}>
          <span className="rsheet-opt-label">All changes</span>
          <span className="rsheet-opt-sub">
            {pr.base.ref} ← {pr.head.ref}
          </span>
        </button>
        <button
          className={`rsheet-opt${spec.kind === 'review' ? ' is-on' : ''}`}
          disabled={!last}
          onClick={() => onChange({ kind: 'review' })}
        >
          <span className="rsheet-opt-label">Since your last review</span>
          <span className="rsheet-opt-sub">{last === undefined ? 'Looking for your review…' : reviewSub}</span>
        </button>

        <div className="rsheet-head">
          <span>Commits</span>
          <span className="muted">{sel ? (lo === hi ? 'Tap another to pick a range' : plural(hi - lo + 1, 'commit')) : 'Tap one, or two for a range'}</span>
        </div>
        {loading && <div className="muted rsheet-empty">Loading commits…</div>}
        <div className="rsheet-commits">
          {commits.map((c, i) => {
            const inSel = i >= lo && i <= hi
            const edge = i === lo || i === hi
            return (
              <div key={c.sha}>
                <button
                  className={`rsheet-commit${inSel ? ' is-in' : ''}${inSel && edge ? ' is-edge' : ''}`}
                  onClick={() => tap(i)}
                  disabled={!c.parents?.length}
                >
                  <span className="rsheet-dot" />
                  <span className="rsheet-commit-main">
                    <span className="rsheet-commit-title">{title(c)}</span>
                    <span className="rsheet-commit-meta">
                      <span className="mono">{short(c.sha)}</span>
                      <span>{c.author?.login ?? c.commit.author?.name}</span>
                      {c.commit.committer?.date && <span>{relativeTime(c.commit.committer.date)}</span>}
                      {isNew(c, i) && <span className="rsheet-new">new</span>}
                    </span>
                  </span>
                </button>
                {i === reviewedAt && i < commits.length - 1 && (
                  <div className="rsheet-marker">
                    <Icon name="eye" size={14} />
                    Your last review
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
      <div className="rsheet-foot">
        <button className="btn btn-primary btn-block" disabled={!sel} onClick={apply}>
          {!sel ? 'Pick commits' : lo === hi ? 'Show this commit' : `Show ${plural(hi - lo + 1, 'commit')}`}
        </button>
      </div>
    </BottomSheet>
  )
}
