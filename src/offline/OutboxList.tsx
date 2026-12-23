import { Link } from 'react-router-dom'
import { addDraft, getPendingReview, setReviewSummary } from '../review/store'
import { discardItem, retryItem, type OutboxItem } from './outbox'

const LABEL: Record<OutboxItem['kind'], string> = {
  'issue-comment': 'Comment',
  reply: 'Reply',
  'review-comment': 'Line comment',
  review: 'Review',
  viewed: 'Viewed files',
  thread: 'Conversation',
}

const EVENT: Record<string, string> = { COMMENT: 'comment', APPROVE: 'approve', REQUEST_CHANGES: 'request changes' }

function canRestore(item: OutboxItem): boolean {
  return item.kind === 'issue-comment' || !!item.restore
}

function restore(item: OutboxItem) {
  const { ref } = item
  if (item.kind === 'issue-comment') {
    const key = `pocket-review.comment.${ref.owner}/${ref.repo}#${ref.number}`
    try {
      const prev = localStorage.getItem(key)
      localStorage.setItem(key, prev ? `${prev}\n\n${item.text}` : item.text)
    } catch {
      return
    }
  } else if (item.restore) {
    for (const c of item.restore.comments ?? []) addDraft(ref, c)
    const summary = item.restore.summary?.trim()
    if (summary) {
      const prev = getPendingReview(ref).summary.trim()
      setReviewSummary(ref, prev ? `${prev}\n\n${summary}` : summary)
    }
  }
  discardItem(item.id)
}

function status(item: OutboxItem): string {
  if (item.state === 'failed') return item.error ? `Failed: ${item.error}` : 'Failed'
  if (item.state === 'sending') return 'Sending…'
  return item.uncertain ? 'Will check GitHub before sending again' : 'Waiting for network'
}

export function OutboxList({ items, onNavigate }: { items: OutboxItem[]; onNavigate: () => void }) {
  if (!items.length) return <p className="outbox-empty">Nothing waiting to be sent.</p>
  return (
    <ul className="outbox-list">
      {items.map((item) => {
        const { owner, repo, number } = item.ref
        const comments = item.restore?.comments?.length ?? 0
        return (
          <li key={item.id} className={`outbox-item is-${item.state}`}>
            <div className="outbox-head">
              <span className="outbox-kind">
                {LABEL[item.kind]}
                {item.kind === 'review' && item.event ? ` · ${EVENT[item.event]}` : ''}
                {item.thread ? ` · ${item.thread.resolved ? 'resolve' : 'unresolve'}` : ''}
                {item.viewed ? ` · ${Object.keys(item.viewed.marks).length}` : ''}
                {item.kind === 'review' && comments ? ` · ${comments} comment${comments === 1 ? '' : 's'}` : ''}
              </span>
              <Link className="outbox-pr" to={`/${owner}/${repo}/pull/${number}`} onClick={onNavigate}>
                {repo}#{number}
              </Link>
            </div>
            {item.text && <div className="outbox-text">{item.text}</div>}
            {item.viewed && <div className="outbox-text">{Object.keys(item.viewed.marks).map((p) => p.slice(p.lastIndexOf('/') + 1)).join(', ')}</div>}
            <div className="outbox-status">{status(item)}</div>
            <div className="outbox-actions">
              {item.state === 'failed' && !item.outdated && (
                <button className="btn" onClick={() => retryItem(item.id)}>
                  Retry
                </button>
              )}
              {item.state === 'failed' && canRestore(item) && (
                <button className="btn" onClick={() => restore(item)}>
                  Back to drafts
                </button>
              )}
              {item.text && (
                <button className="btn btn-ghost" onClick={() => void navigator.clipboard?.writeText(item.text).catch(() => undefined)}>
                  Copy
                </button>
              )}
              {item.state !== 'sending' && (
                <button
                  className="btn btn-ghost outbox-discard"
                  onClick={() => {
                    if (confirm(item.state === 'failed' ? 'Discard this for good?' : 'Discard it? It will not be sent.')) discardItem(item.id)
                  }}
                >
                  Discard
                </button>
              )}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
