import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { invalidatePull, markReady, type FullPull } from '../../api/pull'
import type { PrRef } from '../../api/types'
import { Icon } from '../../components/Icon'
import { useElementHeight, useKeyboardInset } from '../../lib/keyboard'
import { Composer } from './Composer'
import './ActionBar.css'

function ReviewButton({ pending, onClick, compact }: { pending: number; onClick: () => void; compact?: boolean }) {
  return (
    <button className={`btn btn-primary action-review ${compact ? 'is-compact' : ''}`} onClick={onClick}>
      {compact ? 'Review' : pending > 0 ? 'Finish review' : 'Review'}
      {pending > 0 && <span className="action-badge">{pending}</span>}
    </button>
  )
}

export function ActionBar({
  prRef,
  pr,
  tab,
  pending,
  onReview,
  onMerge,
}: {
  prRef: PrRef
  pr: FullPull
  tab: 'overview' | 'activity'
  pending: number
  onReview: () => void
  onMerge: () => void
}) {
  const qc = useQueryClient()
  const [bar, setBar] = useState<HTMLDivElement | null>(null)
  const height = useElementHeight(bar, 72)
  const keyboard = useKeyboardInset()
  const [composing, setComposing] = useState(false)
  const ready = useMutation({
    mutationFn: () => markReady(pr.node_id),
    onSuccess: () => invalidatePull(qc, prRef),
  })

  const open = pr.state === 'open' && !pr.merged
  const conflicts = pr.mergeable_state === 'dirty'

  return (
    <>
      <div style={{ height: height + 16 }} aria-hidden="true" />
      <div className="action-bar" ref={setBar} style={keyboard ? { transform: `translateY(${-keyboard}px)` } : undefined}>
        {ready.isError && (
          <div className="action-error" role="alert">
            {ready.error instanceof Error ? ready.error.message : 'Failed'}
          </div>
        )}
        {tab === 'activity' ? (
          <div className="action-row">
            <Composer prRef={prRef} onFocusChange={setComposing} />
            {!composing && <ReviewButton pending={pending} onClick={onReview} compact />}
          </div>
        ) : (
          <div className="action-row">
            {open && pr.draft && (
              <button className="btn action-secondary" onClick={() => ready.mutate()} disabled={ready.isPending}>
                {ready.isPending ? 'Updating…' : 'Ready for review'}
              </button>
            )}
            {open && !pr.draft && (
              <button className={`btn ${conflicts ? '' : 'btn-success'} action-secondary`} onClick={onMerge} disabled={conflicts}>
                <Icon name="merged" size={18} strokeWidth={2.1} />
                {conflicts ? 'Conflicts' : 'Merge'}
              </button>
            )}
            <ReviewButton pending={pending} onClick={onReview} />
          </div>
        )}
      </div>
    </>
  )
}
