import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { deleteBranch, invalidatePull, mergePull, useCommits, useRepo, type FullPull } from '../../api/pull'
import type { PrRef } from '../../api/types'
import { BottomSheet } from '../../components/BottomSheet'
import { Icon } from '../../components/Icon'
import './MergeSheet.css'

type Method = 'squash' | 'merge' | 'rebase'

const METHODS: { id: Method; label: string; hint: string }[] = [
  { id: 'squash', label: 'Squash and merge', hint: 'Combine all commits into one on the base branch.' },
  { id: 'merge', label: 'Create a merge commit', hint: 'Keep every commit and add a merge commit.' },
  { id: 'rebase', label: 'Rebase and merge', hint: 'Replay each commit onto the base branch.' },
]

export function MergeSheet({ prRef, pr, open, onClose }: { prRef: PrRef; pr: FullPull; open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const repo = useRepo(prRef.owner, prRef.repo, open)
  const commits = useCommits(prRef)
  const allowed = METHODS.filter((m) => {
    const r = repo.data
    if (!r) return true
    if (m.id === 'squash') return r.allow_squash_merge !== false
    if (m.id === 'merge') return r.allow_merge_commit !== false
    return r.allow_rebase_merge !== false
  })
  const [method, setMethod] = useState<Method>('squash')
  const [title, setTitle] = useState('')
  const [message, setMessage] = useState('')
  const effective = allowed.some((m) => m.id === method) ? method : (allowed[0]?.id ?? 'merge')

  useEffect(() => {
    if (!open) return
    const list = commits.data ?? []
    if (effective === 'squash') {
      setTitle(`${pr.title} (#${pr.number})`)
      setMessage(
        list.length === 1
          ? list[0].commit.message.split('\n').slice(1).join('\n').trim()
          : list.map((c) => `* ${c.commit.message.split('\n')[0]}`).join('\n'),
      )
    } else if (effective === 'merge') {
      const owner = pr.head.repo?.full_name.split('/')[0] ?? prRef.owner
      setTitle(`Merge pull request #${pr.number} from ${owner}/${pr.head.ref}`)
      setMessage(pr.title)
    }
  }, [open, effective, commits.data, pr.title, pr.number, pr.head.ref, pr.head.repo, prRef.owner])

  const merge = useMutation({
    mutationFn: () =>
      mergePull(prRef, {
        merge_method: effective,
        sha: pr.head.sha,
        ...(effective === 'rebase' ? {} : { commit_title: title.trim(), commit_message: message }),
      }),
    onSuccess: () => invalidatePull(qc, prRef),
  })

  const sameRepo = pr.head.repo?.full_name === pr.base.repo.full_name
  const autoDelete = repo.data?.delete_branch_on_merge
  const del = useMutation({ mutationFn: () => deleteBranch(pr.head.repo!.full_name, pr.head.ref) })

  function close() {
    onClose()
    if (merge.isSuccess) {
      merge.reset()
      del.reset()
    }
  }

  const warning =
    pr.mergeable_state === 'blocked'
      ? 'Merging is blocked by branch protection. It will only succeed if you are allowed to bypass the rules.'
      : pr.mergeable_state === 'behind'
        ? `This branch is behind ${pr.base.ref}.`
        : pr.mergeable_state === 'unstable'
          ? 'Some checks are failing or still running.'
          : null

  return (
    <BottomSheet open={open} onClose={close} title={merge.isSuccess ? undefined : 'Merge pull request'}>
      {merge.isSuccess ? (
        <div className="merge-done">
          <div className="merge-done-icon">
            <Icon name="merged" size={32} strokeWidth={2} />
          </div>
          <h2>Merged!</h2>
          <p className="muted">
            #{pr.number} was merged into <code className="ov-branch">{pr.base.ref}</code>.
            {sameRepo && !autoDelete && (
              <>
                <br />
                You can now delete <code className="ov-branch">{pr.head.ref}</code>.
              </>
            )}
          </p>
          {sameRepo && !autoDelete && (
            <button
              className={`btn btn-block ${del.isSuccess ? '' : 'btn-danger'}`}
              disabled={del.isPending || del.isSuccess}
              onClick={() => del.mutate()}
            >
              <Icon name={del.isSuccess ? 'check' : 'trash'} size={18} />
              {del.isSuccess ? 'Branch deleted' : del.isPending ? 'Deleting…' : 'Delete branch'}
            </button>
          )}
          {sameRepo && autoDelete && <p className="muted merge-small">The head branch will be deleted automatically.</p>}
          {del.isError && <p className="merge-error">{del.error instanceof Error ? del.error.message : 'Failed'}</p>}
          <button className="btn btn-block" onClick={close}>
            Done
          </button>
        </div>
      ) : (
        <form
          className="merge-form"
          onSubmit={(e) => {
            e.preventDefault()
            merge.mutate()
          }}
        >
          <div className="merge-methods" role="radiogroup">
            {allowed.map((m) => (
              <label key={m.id} className={`merge-method ${effective === m.id ? 'is-selected' : ''}`}>
                <input type="radio" name="method" checked={effective === m.id} onChange={() => setMethod(m.id)} />
                <span className="merge-radio" />
                <span className="merge-method-text">
                  <span className="merge-method-label">{m.label}</span>
                  <span className="merge-method-hint">{m.hint}</span>
                </span>
              </label>
            ))}
          </div>
          {effective !== 'rebase' && (
            <>
              <label className="merge-field">
                <span>Commit title</span>
                <input value={title} onChange={(e) => setTitle(e.target.value)} required />
              </label>
              <label className="merge-field">
                <span>Commit message</span>
                <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={4} />
              </label>
            </>
          )}
          {warning && (
            <div className="merge-warning">
              <Icon name="alert" size={18} />
              <span>{warning}</span>
            </div>
          )}
          {merge.isError && <p className="merge-error">{merge.error instanceof Error ? merge.error.message : 'Merge failed'}</p>}
          <button className="btn btn-success btn-block merge-confirm" disabled={merge.isPending || (effective !== 'rebase' && !title.trim())}>
            {merge.isPending ? 'Merging…' : `Confirm ${METHODS.find((m) => m.id === effective)!.label.toLowerCase()}`}
          </button>
        </form>
      )}
    </BottomSheet>
  )
}
