import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { PrRef, PullRequest, Review } from '../api/types'
import { useViewer } from '../api/viewer'
import { BottomSheet } from '../components/BottomSheet'
import { submit as submitToOutbox } from '../offline/outbox'
import { usePendingReview, type DraftComment } from './store'
import './SubmitReviewSheet.css'

type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'

const OPTIONS: { event: ReviewEvent; title: string; desc: string; cls: string; icon: string }[] = [
  { event: 'COMMENT', title: 'Comment', desc: 'General feedback without explicit approval', cls: 'opt-comment', icon: 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z' },
  { event: 'APPROVE', title: 'Approve', desc: 'Give your approval to merge these changes', cls: 'opt-approve', icon: 'M20 6L9 17l-5-5' },
  { event: 'REQUEST_CHANGES', title: 'Request changes', desc: 'Feedback that must be addressed before merging', cls: 'opt-changes', icon: 'M12 8v5M12 16.5h.01M10.3 3.9L2.4 17.5A2 2 0 0 0 4.1 20.5h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z' },
]

function draftLocation(d: DraftComment): string {
  const range = d.startLine != null && d.startLine !== d.line ? `${d.startLine}–${d.line}` : `${d.line}`
  return `${d.side === 'LEFT' ? 'L' : 'R'}${range}`
}

function explain(message: string): string {
  if (/part of the diff|could not be resolved|same hunk|pull_request_review_thread/i.test(message)) {
    return 'Some pending comments point at lines that are no longer part of the diff — the pull request was probably updated. Remove those comments (or re-add them on the current diff) and submit again.'
  }
  if (/one pending review/i.test(message)) {
    return 'You already have a pending review on GitHub for this pull request. Submit or discard it on github.com first.'
  }
  if (/approve your own|request changes on your own/i.test(message)) {
    return "You can't approve or request changes on your own pull request. Choose Comment instead."
  }
  if (/body/i.test(message) && /blank|required|empty/i.test(message)) {
    return 'GitHub requires a summary for this kind of review.'
  }
  return 'GitHub rejected the review.'
}

export function SubmitReviewSheet({
  prRef,
  pr,
  open,
  onClose,
}: {
  prRef: PrRef
  pr: PullRequest
  open: boolean
  onClose: () => void
}) {
  const review = usePendingReview(prRef)
  const viewer = useViewer()
  const qc = useQueryClient()
  const [chosen, setEvent] = useState<ReviewEvent>('COMMENT')
  const [toast, setToast] = useState<string | null>(null)
  const isAuthor = !!viewer.data && viewer.data.login.toLowerCase() === pr.user.login.toLowerCase()

  const event: ReviewEvent = isAuthor ? 'COMMENT' : chosen

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 2800)
    return () => window.clearTimeout(t)
  }, [toast])

  const submit = useMutation({
    mutationFn: () =>
      submitToOutbox<Review>({
        kind: 'review',
        ref: prRef,
        path: `/repos/${prRef.owner}/${prRef.repo}/pulls/${prRef.number}/reviews`,
        event,
        text: review.summary,
        restore: {
          summary: review.summary,
          comments: review.comments.map((c) => ({ path: c.path, line: c.line, side: c.side, startLine: c.startLine, startSide: c.startSide, body: c.body })),
        },
        body: {
          commit_id: pr.head.sha,
          body: review.summary,
          event,
          comments: review.comments.map((c) => ({
            path: c.path,
            line: c.line,
            side: c.side,
            ...(c.startLine != null && (c.startLine !== c.line || c.startSide !== c.side)
              ? { start_line: c.startLine, start_side: c.startSide ?? c.side }
              : {}),
            body: c.body,
          })),
        },
      }),
    onSuccess: (res) => {
      const n = review.comments.length
      review.clear()
      if (res.queued) {
        setToast('Review saved. It will be submitted when you are back online.')
        onClose()
        return
      }
      qc.invalidateQueries({ queryKey: ['pull', prRef.owner, prRef.repo, prRef.number] })
      setToast(
        event === 'APPROVE'
          ? 'Approved ✓'
          : event === 'REQUEST_CHANGES'
            ? 'Changes requested'
            : `Review submitted${n ? ` with ${n} comment${n === 1 ? '' : 's'}` : ''}`,
      )
      onClose()
    },
  })

  const resetSubmit = submit.reset
  useEffect(() => {
    if (open) resetSubmit()
  }, [open, resetSubmit])

  const hasBody = review.summary.trim().length > 0
  const count = review.comments.length
  const blocked =
    event === 'REQUEST_CHANGES' && !hasBody
      ? 'Add a summary explaining what needs to change.'
      : event === 'COMMENT' && !hasBody && !count
        ? 'Write a summary or add line comments to submit a comment review.'
        : null

  const submitLabel = submit.isPending
    ? 'Submitting…'
    : event === 'APPROVE'
      ? 'Approve'
      : event === 'REQUEST_CHANGES'
        ? 'Request changes'
        : 'Submit review'

  return (
    <>
      <BottomSheet
        open={open}
        onClose={() => !submit.isPending && onClose()}
        title={
          <div className="srs-title">
            <span>Finish your review</span>
            {count > 0 && <span className="srs-count">{count} pending</span>}
          </div>
        }
      >
        <div className="srs">
          <textarea
            className="srs-summary"
            placeholder="Leave a summary (optional for approval)"
            value={review.summary}
            onChange={(e) => review.setSummary(e.target.value)}
            rows={4}
          />

          <div className="srs-options" role="radiogroup" aria-label="Review type">
            {OPTIONS.map((o) => {
              const disabled = isAuthor && o.event !== 'COMMENT'
              const active = event === o.event
              return (
                <button
                  key={o.event}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={disabled}
                  className={`srs-opt ${o.cls}${active ? ' active' : ''}`}
                  onClick={() => setEvent(o.event)}
                >
                  <span className="srs-opt-icon">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d={o.icon} />
                    </svg>
                  </span>
                  <span className="srs-opt-text">
                    <span className="srs-opt-title">{o.title}</span>
                    <span className="srs-opt-desc">
                      {disabled ? "Not available on your own pull request" : o.desc}
                    </span>
                  </span>
                  <span className="srs-radio" aria-hidden="true" />
                </button>
              )
            })}
          </div>

          {count > 0 && (
            <div className="srs-pending">
              <div className="srs-section">
                {count} pending {count === 1 ? 'comment' : 'comments'}
              </div>
              <ul>
                {review.comments.map((c) => (
                  <li key={c.id}>
                    <div className="srs-pending-main">
                      <div className="srs-pending-loc">
                        <span className="srs-path">{c.path}</span>
                        <span className="srs-line">{draftLocation(c)}</span>
                      </div>
                      <div className="srs-pending-body">{c.body}</div>
                    </div>
                    <button
                      className="icon-btn srs-remove"
                      aria-label="Remove pending comment"
                      onClick={() => {
                        if (confirm('Remove this pending comment?')) review.remove(c.id)
                      }}
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <path d="M18 6L6 18M6 6l12 12" />
                      </svg>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {submit.error && (
            <div className="srs-error" role="alert">
              <strong>{explain(submit.error.message)}</strong>
              <span>{submit.error.message}</span>
            </div>
          )}

          <div className="srs-footer">
            {blocked && <div className="srs-blocked">{blocked}</div>}
            <button
              className={`btn btn-block srs-submit ${event === 'APPROVE' ? 'btn-success' : event === 'REQUEST_CHANGES' ? 'btn-danger' : 'btn-primary'}`}
              disabled={!!blocked || submit.isPending}
              onClick={() => submit.mutate()}
            >
              {submitLabel}
            </button>
          </div>
        </div>
      </BottomSheet>
      {toast &&
        createPortal(
          <div className="srs-toast" role="status" onClick={() => setToast(null)}>
            {toast}
          </div>,
          document.body,
        )}
    </>
  )
}
