import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { invalidatePull, type ReviewThread } from '../../api/pull'
import type { PrRef } from '../../api/types'
import { Icon } from '../../components/Icon'
import { submit } from '../../offline/outbox'
import { DiffSnippet } from './DiffSnippet'
import { TimelineComment } from './TimelineComment'

export function ThreadCard({ prRef, thread, prAuthor }: { prRef: PrRef; thread: ReviewThread; prAuthor: string }) {
  const qc = useQueryClient()
  const [expanded, setExpanded] = useState(!thread.isResolved)
  const [replying, setReplying] = useState(false)
  const [reply, setReply] = useState('')
  const comments = thread.comments.nodes
  const first = comments[0]
  const slash = thread.path.lastIndexOf('/')
  const dir = slash >= 0 ? thread.path.slice(0, slash + 1) : ''
  const name = thread.path.slice(slash + 1)
  const line = thread.line ?? thread.originalLine

  const resolve = useMutation({
    mutationFn: () =>
      submit({ kind: 'thread', ref: prRef, path: '', body: {}, text: '', thread: { id: thread.id, resolved: !thread.isResolved } }),
    onSuccess: (res) => {
      if (!thread.isResolved) setExpanded(false)
      if (!res.queued) return invalidatePull(qc, prRef)
    },
  })
  const send = useMutation({
    mutationFn: () => {
      const text = reply.trim()
      return submit({
        kind: 'reply',
        ref: prRef,
        path: `/repos/${prRef.owner}/${prRef.repo}/pulls/${prRef.number}/comments/${first.databaseId}/replies`,
        body: { body: text },
        text,
      })
    },
    onSuccess: (res) => {
      setReply('')
      setReplying(false)
      if (!res.queued) return invalidatePull(qc, prRef)
    },
  })

  const error = resolve.error ?? send.error

  return (
    <section className={`tl-thread ${thread.isResolved ? 'is-resolved' : ''}`}>
      <button className="tl-thread-head" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
        <Icon name="file" size={16} className="fg-muted" />
        <span className="tl-thread-path">
          <span className="tl-thread-dir">{dir && `\u200e${dir}\u200e`}</span>
          <span className="tl-thread-name">{name}</span>
        </span>
        {line != null && <span className="tl-thread-line">L{line}</span>}
        {thread.isOutdated && <span className="tl-tag">Outdated</span>}
        {thread.isResolved && <span className="tl-tag tl-tag-resolved">Resolved</span>}
        <Icon name="chevronDown" size={18} className={`ov-chevron ${expanded ? 'is-open' : ''}`} />
      </button>
      {!expanded && thread.isResolved && first && (
        <button className="tl-thread-collapsed" onClick={() => setExpanded(true)}>
          {comments.length} comment{comments.length === 1 ? '' : 's'}
          {thread.resolvedBy ? ` · resolved by ${thread.resolvedBy.login}` : ''}
        </button>
      )}
      {expanded && (
        <>
          {first?.diffHunk && <DiffSnippet hunk={first.diffHunk} />}
          <div className="tl-thread-comments">
            {comments.map((c) => (
              <TimelineComment
                key={c.id}
                login={c.author?.login ?? 'ghost'}
                avatar={c.author?.avatarUrl}
                date={c.createdAt}
                body={c.body}
                href={c.url}
                isAuthor={c.author?.login === prAuthor}
              />
            ))}
          </div>
          {replying && (
            <form
              className="tl-reply"
              onSubmit={(e) => {
                e.preventDefault()
                if (reply.trim()) send.mutate()
              }}
            >
              <textarea autoFocus value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Write a reply" rows={3} />
              <div className="tl-reply-actions">
                <button type="button" className="btn btn-ghost" onClick={() => setReplying(false)}>
                  Cancel
                </button>
                <button className="btn btn-primary" disabled={!reply.trim() || send.isPending}>
                  {send.isPending ? 'Sending…' : 'Reply'}
                </button>
              </div>
            </form>
          )}
          {error && <p className="tl-error">{error instanceof Error ? error.message : String(error)}</p>}
          <div className="tl-thread-actions">
            {!replying && thread.viewerCanReply && (
              <button className="tl-action" onClick={() => setReplying(true)}>
                <Icon name="reply" size={18} />
                Reply
              </button>
            )}
            {(thread.isResolved ? thread.viewerCanUnresolve : thread.viewerCanResolve) && (
              <button className="tl-action" onClick={() => resolve.mutate()} disabled={resolve.isPending}>
                <Icon name={thread.isResolved ? 'refresh' : 'check'} size={18} />
                {resolve.isPending ? '…' : thread.isResolved ? 'Unresolve' : 'Resolve'}
              </button>
            )}
            <Link className="tl-action" to={`/${prRef.owner}/${prRef.repo}/pull/${prRef.number}/files?file=${encodeURIComponent(thread.path)}`}>
              <Icon name="eye" size={18} />
              View in diff
            </Link>
          </div>
        </>
      )}
    </section>
  )
}
