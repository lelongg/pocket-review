import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { invalidatePull } from '../../api/pull'
import type { PrRef } from '../../api/types'
import { Icon } from '../../components/Icon'
import { submit } from '../../offline/outbox'

export function Composer({ prRef, onFocusChange }: { prRef: PrRef; onFocusChange: (active: boolean) => void }) {
  const qc = useQueryClient()
  const draftKey = `pocket-review.comment.${prRef.owner}/${prRef.repo}#${prRef.number}`
  const [body, setBody] = useState(() => {
    try {
      return localStorage.getItem(draftKey) ?? ''
    } catch {
      return ''
    }
  })
  const [focused, setFocused] = useState(false)
  const [queued, setQueued] = useState(false)
  const ta = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight + 2, 180)}px`
  }, [body])

  useEffect(() => {
    try {
      if (body) localStorage.setItem(draftKey, body)
      else localStorage.removeItem(draftKey)
    } catch {
      void 0
    }
  }, [body, draftKey])

  const active = focused || body.trim().length > 0
  useEffect(() => onFocusChange(active), [active, onFocusChange])

  const send = useMutation({
    mutationFn: () => {
      const text = body.trim()
      return submit({
        kind: 'issue-comment',
        ref: prRef,
        path: `/repos/${prRef.owner}/${prRef.repo}/issues/${prRef.number}/comments`,
        body: { body: text },
        text,
      })
    },
    onSuccess: (res) => {
      setBody('')
      setQueued(res.queued)
      ta.current?.blur()
      if (res.queued) return
      invalidatePull(qc, prRef)
      requestAnimationFrame(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' }))
    },
  })

  return (
    <form
      className="pr-composer"
      onSubmit={(e) => {
        e.preventDefault()
        if (body.trim()) send.mutate()
      }}
    >
      <div className="pr-composer-field">
        <textarea
          ref={ta}
          rows={1}
          value={body}
          placeholder="Leave a comment"
          aria-label="Comment"
          onChange={(e) => {
            setBody(e.target.value)
            setQueued(false)
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && body.trim()) send.mutate()
          }}
        />
        {queued && !body && <div className="pr-composer-queued">Saved. It will be posted when you are back online.</div>}
        {send.isError && <div className="pr-composer-error">{send.error instanceof Error ? send.error.message : 'Failed to send'}</div>}
      </div>
      {active && (
        <button
          className="pr-composer-send"
          type="submit"
          aria-label="Send comment"
          disabled={!body.trim() || send.isPending}
          onMouseDown={(e) => e.preventDefault()}
        >
          {send.isPending ? <span className="pr-composer-spinner" /> : <Icon name="send" size={20} strokeWidth={2.1} />}
        </button>
      )}
    </form>
  )
}
