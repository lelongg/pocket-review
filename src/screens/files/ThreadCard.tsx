import { useState } from 'react'
import type { PrRef, ReviewComment } from '../../api/types'
import { Avatar } from '../../components/Avatar'
import { Markdown } from '../../components/Markdown'
import { relativeTime } from '../../lib/time'
import { useReply } from './api'
import { Composer } from './Composer'
import type { Thread } from './model'
import './comments.css'

function CommentItem({ c }: { c: ReviewComment }) {
  return (
    <div className="cmt">
      <div className="cmt-head">
        <Avatar src={c.user.avatar_url} size={24} alt="" />
        <span className="cmt-author">{c.user.login}</span>
        <a className="cmt-time" href={c.html_url} target="_blank" rel="noopener noreferrer">
          {relativeTime(c.created_at)}
        </a>
      </div>
      <Markdown source={c.body} className="cmt-body" />
    </div>
  )
}

function DiffHunkPreview({ hunk }: { hunk: string }) {
  const lines = hunk.split('\n').slice(-4)
  return (
    <div className="cmt-hunk">
      {lines.map((l, i) => (
        <div key={i} className={l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('@@') ? 'hdr' : ''}>
          {l || ' '}
        </div>
      ))}
    </div>
  )
}

export function ThreadCard({ prRef, thread, outdated }: { prRef: PrRef; thread: Thread; outdated?: boolean }) {
  const [replying, setReplying] = useState(false)
  const [text, setText] = useState('')
  const reply = useReply(prRef)
  const all = [thread.root, ...thread.replies]

  const send = () => {
    if (!text.trim() || reply.isPending) return
    reply.mutate(
      { id: thread.root.id, body: text },
      {
        onSuccess: () => {
          setText('')
          setReplying(false)
        },
      },
    )
  }

  return (
    <div className="thread card">
      {outdated && (
        <>
          <div className="thread-label">
            <span className="pill outdated-pill">Outdated</span>
            {thread.root.original_line != null && <span className="muted">line {thread.root.original_line}</span>}
          </div>
          {thread.root.diff_hunk && <DiffHunkPreview hunk={thread.root.diff_hunk} />}
        </>
      )}
      {all.map((c) => (
        <CommentItem key={c.id} c={c} />
      ))}
      <div className="thread-foot">
        {replying ? (
          <Composer
            value={text}
            onChange={setText}
            onSubmit={send}
            autoFocus
            placeholder="Reply…"
            error={reply.error ? `Couldn't send reply: ${reply.error.message}` : null}
          >
            <button className="btn btn-ghost" onClick={() => setReplying(false)} disabled={reply.isPending}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={send} disabled={!text.trim() || reply.isPending}>
              {reply.isPending ? 'Sending…' : 'Reply'}
            </button>
          </Composer>
        ) : (
          <button className="reply-trigger" onClick={() => setReplying(true)}>
            Reply…
          </button>
        )}
      </div>
    </div>
  )
}
