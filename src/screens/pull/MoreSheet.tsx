import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { convertToDraft, invalidatePull, markReady, setPullState, type FullPull } from '../../api/pull'
import type { PrRef } from '../../api/types'
import { BottomSheet } from '../../components/BottomSheet'
import { useSavePull } from '../../offline/prefetch'
import { Icon, type IconName } from '../../components/Icon'
import './MoreSheet.css'

function Action({ icon, label, onClick, danger, href, disabled }: { icon: IconName; label: string; onClick?: () => void; danger?: boolean; href?: string; disabled?: boolean }) {
  const cls = `more-action ${danger ? 'is-danger' : ''}`
  const content = (
    <>
      <Icon name={icon} size={20} />
      <span>{label}</span>
    </>
  )
  if (href)
    return (
      <a className={cls} href={href} target="_blank" rel="noreferrer" onClick={onClick}>
        {content}
      </a>
    )
  return (
    <button className={cls} onClick={onClick} disabled={disabled}>
      {content}
    </button>
  )
}

export function MoreSheet({ prRef, pr, open, onClose, onLabels }: { prRef: PrRef; pr: FullPull; open: boolean; onClose: () => void; onLabels: () => void }) {
  const qc = useQueryClient()
  const [copied, setCopied] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const done = () => {
    invalidatePull(qc, prRef)
    setConfirmClose(false)
    onClose()
  }
  const state = useMutation({ mutationFn: (s: 'open' | 'closed') => setPullState(prRef, s), onSuccess: done })
  const draft = useMutation({ mutationFn: (toDraft: boolean) => (toDraft ? convertToDraft(pr.node_id) : markReady(pr.node_id)), onSuccess: done })
  const busy = state.isPending || draft.isPending
  const error = state.error ?? draft.error

  async function copy() {
    try {
      await navigator.clipboard.writeText(pr.html_url)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      void 0
    }
  }

  const [saved, save] = useSavePull(prRef)
  const saveLabel = {
    idle: 'Save for offline',
    saving: saved.state === 'saving' && saved.total ? `Saving… ${saved.done}/${saved.total}` : 'Saving…',
    saved: 'Saved for offline',
    error: 'Partly saved, tap to retry',
  }[saved.state]
  const isOpen = pr.state === 'open' && !pr.merged
  return (
    <BottomSheet
      open={open}
      onClose={() => {
        setConfirmClose(false)
        onClose()
      }}
    >
      <div className="more-list">
        <Action icon="external" label="Open on GitHub" href={pr.html_url} onClick={onClose} />
        <Action icon={copied ? 'check' : 'copy'} label={copied ? 'Link copied' : 'Copy link'} onClick={copy} />
        <Action icon={saved.state === 'saved' ? 'check' : 'refresh'} label={saveLabel} onClick={() => void save()} disabled={saved.state === 'saving'} />
        <Action icon="tag" label={pr.labels.length ? `Labels (${pr.labels.length})` : 'Add labels'} onClick={onLabels} />
        <Action
          icon="refresh"
          label="Refresh"
          onClick={() => {
            invalidatePull(qc, prRef)
            onClose()
          }}
        />
        {isOpen && pr.draft && <Action icon="eye" label="Ready for review" onClick={() => draft.mutate(false)} disabled={busy} />}
        {isOpen && !pr.draft && <Action icon="prDraft" label="Convert to draft" onClick={() => draft.mutate(true)} disabled={busy} />}
        {isOpen &&
          (confirmClose ? (
            <Action icon="prClosed" label={state.isPending ? 'Closing…' : 'Tap again to close pull request'} danger onClick={() => state.mutate('closed')} disabled={busy} />
          ) : (
            <Action icon="prClosed" label="Close pull request" danger onClick={() => setConfirmClose(true)} />
          ))}
        {pr.state === 'closed' && !pr.merged && (
          <Action icon="pr" label={state.isPending ? 'Reopening…' : 'Reopen pull request'} onClick={() => state.mutate('open')} disabled={busy} />
        )}
      </div>
      {error && <p className="more-error">{error instanceof Error ? error.message : String(error)}</p>}
    </BottomSheet>
  )
}
