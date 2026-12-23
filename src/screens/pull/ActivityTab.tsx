import { useMemo, useState } from 'react'
import { useCommits, useIssueComments, useReviews, useReviewThreads, type Commit, type FullPull, type ReviewThread } from '../../api/pull'
import type { IssueComment, PrRef, Review } from '../../api/types'
import { Avatar } from '../../components/Avatar'
import { ErrorBox } from '../../components/ErrorBox'
import { Icon } from '../../components/Icon'
import { usePendingThreads } from '../../offline/outbox'
import { relativeTime } from '../../lib/time'
import { ThreadCard } from './ThreadCard'
import { TimelineComment } from './TimelineComment'
import './Activity.css'

type Item =
  | { kind: 'comment'; date: string; comment: IssueComment }
  | { kind: 'review'; date: string; review: Review }
  | { kind: 'thread'; date: string; thread: ReviewThread }
  | { kind: 'commits'; date: string; commits: Commit[] }

const REVIEW_BADGE: Record<string, { text: string; cls: string; icon: 'check' | 'x' | 'comment' | 'eye' }> = {
  APPROVED: { text: 'Approved', cls: 'pill-approved', icon: 'check' },
  CHANGES_REQUESTED: { text: 'Changes requested', cls: 'pill-changes', icon: 'x' },
  COMMENTED: { text: 'Reviewed', cls: 'pill-reviewed', icon: 'comment' },
  DISMISSED: { text: 'Dismissed', cls: 'tl-pill-muted', icon: 'eye' },
}

const NO_THREADS: ReviewThread[] = []

function buildTimeline(comments: IssueComment[], reviews: Review[], threads: ReviewThread[], commits: Commit[]): Item[] {
  const items: Item[] = []
  for (const c of comments) items.push({ kind: 'comment', date: c.created_at, comment: c })
  for (const r of reviews) {
    if (r.state === 'PENDING' || !r.submitted_at) continue
    if (r.state === 'COMMENTED' && !r.body?.trim()) continue
    items.push({ kind: 'review', date: r.submitted_at, review: r })
  }
  for (const t of threads) if (t.comments.nodes.length) items.push({ kind: 'thread', date: t.comments.nodes[0].createdAt, thread: t })
  const others = items.map((i) => i.date).sort()
  let group: Commit[] = []
  let groupBucket = -1
  const flush = () => {
    if (group.length) items.push({ kind: 'commits', date: group[0].commit.committer?.date ?? group[0].commit.author?.date ?? '', commits: group })
    group = []
  }
  for (const c of commits) {
    const d = c.commit.committer?.date ?? c.commit.author?.date ?? ''
    const bucket = others.filter((o) => o < d).length
    if (bucket !== groupBucket) flush()
    groupBucket = bucket
    group.push(c)
  }
  flush()
  return items.sort((a, b) => a.date.localeCompare(b.date))
}

function CommitsItem({ commits }: { commits: Commit[] }) {
  const [open, setOpen] = useState(commits.length <= 3)
  const authors = [...new Map(commits.filter((c) => c.author).map((c) => [c.author!.login, c.author!])).values()]
  return (
    <div className="tl-event">
      <div className="tl-event-icon">
        <Icon name="commit" size={16} />
      </div>
      <div className="tl-event-body">
        <button className="tl-event-line" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className="tl-event-avatars">
            {authors.slice(0, 3).map((a) => (
              <Avatar key={a.login} src={a.avatar_url} size={18} alt="" />
            ))}
          </span>
          <span>
            <strong>{authors[0]?.login ?? commits[0].commit.author?.name}</strong> added {commits.length} commit{commits.length === 1 ? '' : 's'}
          </span>
          <span className="tl-event-time">{relativeTime(commits[0].commit.author?.date ?? '')}</span>
        </button>
        {open && (
          <ul className="tl-commit-list">
            {commits.map((c) => (
              <li key={c.sha}>
                <a href={c.html_url} target="_blank" rel="noreferrer">
                  <span className="tl-commit-msg">{c.commit.message.split('\n')[0]}</span>
                  <span className="mono tl-commit-sha">{c.sha.slice(0, 7)}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function ActivitySkeleton() {
  return (
    <div className="activity" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="tl-comment">
          <div className="tl-comment-head">
            <span className="skeleton" style={{ width: 28, height: 28, borderRadius: 14 }} />
            <span className="skeleton" style={{ width: 140, height: 14 }} />
          </div>
          <span className="skeleton" style={{ width: '95%', height: 14, marginTop: 12 }} />
          <span className="skeleton" style={{ width: '70%', height: 14, marginTop: 8 }} />
        </div>
      ))}
    </div>
  )
}

export function ActivityTab({ prRef, pr }: { prRef: PrRef; pr: FullPull }) {
  const comments = useIssueComments(prRef)
  const reviews = useReviews(prRef)
  const threads = useReviewThreads(prRef)
  const threadList = usePendingThreads(prRef, threads.data) ?? NO_THREADS
  const commits = useCommits(prRef)
  const queries = [comments, reviews, threads, commits]

  const items = useMemo(
    () => buildTimeline(comments.data ?? [], reviews.data ?? [], threadList, commits.data ?? []),
    [comments.data, reviews.data, threadList, commits.data],
  )

  const unresolved = threadList.filter((t) => !t.isResolved).length
  const resolved = threadList.length - unresolved

  if (queries.some((q) => q.isPending) && !queries.some((q) => q.isError)) return <ActivitySkeleton />

  return (
    <div className="activity">
      {queries.map(
        (q, i) =>
          q.isError && (
            <ErrorBox
              key={i}
              error={q.error}
              title={['Couldn’t load comments', 'Couldn’t load reviews', 'Couldn’t load review threads', 'Couldn’t load commits'][i]}
              onRetry={() => q.refetch()}
            />
          ),
      )}
      {(unresolved > 0 || resolved > 0) && (
        <div className="tl-summary">
          <span className={unresolved ? 'fg-warning' : 'fg-success'}>
            <Icon name={unresolved ? 'comment' : 'check'} size={16} />
            {unresolved ? `${unresolved} unresolved conversation${unresolved === 1 ? '' : 's'}` : 'All conversations resolved'}
          </span>
          {resolved > 0 && unresolved > 0 && <span className="muted">{resolved} resolved</span>}
        </div>
      )}
      <div className="tl-event">
        <div className="tl-event-icon fg-success">
          <Icon name="pr" size={16} />
        </div>
        <div className="tl-event-body">
          <div className="tl-event-line">
            <Avatar src={pr.user.avatar_url} size={18} alt="" />
            <span>
              <strong>{pr.user.login}</strong> opened this pull request
            </span>
            <span className="tl-event-time">{relativeTime(pr.created_at)}</span>
          </div>
        </div>
      </div>
      {items.map((item) => {
        switch (item.kind) {
          case 'comment':
            return (
              <TimelineComment
                key={`c${item.comment.id}`}
                login={item.comment.user.login}
                avatar={item.comment.user.avatar_url}
                date={item.comment.created_at}
                body={item.comment.body}
                href={item.comment.html_url}
                isAuthor={item.comment.user.login === pr.user.login}
              />
            )
          case 'review': {
            const b = REVIEW_BADGE[item.review.state] ?? REVIEW_BADGE.COMMENTED
            return (
              <TimelineComment
                key={`r${item.review.id}`}
                login={item.review.user?.login ?? 'ghost'}
                avatar={item.review.user?.avatar_url}
                date={item.review.submitted_at}
                body={item.review.body}
                href={item.review.html_url}
                badge={
                  <span className={`tl-pill ${b.cls}`}>
                    <Icon name={b.icon} size={14} strokeWidth={2.4} />
                    {b.text}
                  </span>
                }
              />
            )
          }
          case 'thread':
            return <ThreadCard key={item.thread.id} prRef={prRef} thread={item.thread} prAuthor={pr.user.login} />
          case 'commits':
            return <CommitsItem key={`k${item.commits[0].sha}`} commits={item.commits} />
        }
      })}
      {pr.merged && pr.merged_at && (
        <div className="tl-event">
          <div className="tl-event-icon tl-event-merged">
            <Icon name="merged" size={16} />
          </div>
          <div className="tl-event-body">
            <div className="tl-event-line">
              <span>
                <strong>{pr.merged_by?.login ?? 'Someone'}</strong> merged into <code>{pr.base.ref}</code>
              </span>
              <span className="tl-event-time">{relativeTime(pr.merged_at)}</span>
            </div>
          </div>
        </div>
      )}
      {!pr.merged && pr.state === 'closed' && pr.closed_at && (
        <div className="tl-event">
          <div className="tl-event-icon tl-event-closed">
            <Icon name="prClosed" size={16} />
          </div>
          <div className="tl-event-body">
            <div className="tl-event-line">
              <span>Closed</span>
              <span className="tl-event-time">{relativeTime(pr.closed_at)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
