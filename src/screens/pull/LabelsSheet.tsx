import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { rest, restAll } from '../../api/client'
import { pullKey, type FullPull } from '../../api/pull'
import type { Label, PrRef } from '../../api/types'
import { BottomSheet } from '../../components/BottomSheet'
import { Icon } from '../../components/Icon'
import '../inbox/InboxFilters.css'
import './LabelsSheet.css'

interface RepoLabel extends Label {
  description: string | null
}

const PALETTE = ['d73a4a', 'e99695', 'f9d0c4', 'fbca04', 'fef2c0', '0e8a16', 'c2e0c6', '1d76db', 'bfdadc', '5319e7', 'd4c5f9', 'b60205']

function useRepoLabels(ref: Pick<PrRef, 'owner' | 'repo'>, enabled: boolean) {
  return useQuery({
    queryKey: ['repo-labels', ref.owner, ref.repo],
    queryFn: () => restAll<RepoLabel>(`/repos/${ref.owner}/${ref.repo}/labels?per_page=100`, 5),
    enabled,
    staleTime: 5 * 60_000,
  })
}

export function LabelsSheet({ prRef, pr, open, onClose }: { prRef: PrRef; pr: FullPull; open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const labels = useRepoLabels(prRef, open)
  const [q, setQ] = useState('')
  const current = useMemo(() => new Set(pr.labels.map((l) => l.name)), [pr.labels])

  const apply = useMutation({
    mutationFn: (names: string[]) =>
      rest<Label[]>(`/repos/${prRef.owner}/${prRef.repo}/issues/${prRef.number}/labels`, { method: 'PUT', body: { labels: names } }),
    onMutate: (names) => {
      const all = labels.data ?? []
      qc.setQueryData<FullPull>(pullKey(prRef), (old) =>
        old ? { ...old, labels: names.map((n) => all.find((l) => l.name === n) ?? old.labels.find((l) => l.name === n) ?? { name: n, color: 'ededed' }) } : old,
      )
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: pullKey(prRef) })
      qc.invalidateQueries({ queryKey: ['inbox'] })
    },
  })

  const create = useMutation({
    mutationFn: (name: string) =>
      rest<RepoLabel>(`/repos/${prRef.owner}/${prRef.repo}/labels`, {
        method: 'POST',
        body: { name, color: PALETTE[[...name].reduce((h, c) => h + c.charCodeAt(0), 0) % PALETTE.length] },
      }),
    onSuccess: (label) => {
      qc.setQueryData<RepoLabel[]>(['repo-labels', prRef.owner, prRef.repo], (old) => [...(old ?? []), label])
      apply.mutate([...current, label.name])
      setQ('')
    },
  })

  const toggle = (name: string) => apply.mutate(current.has(name) ? [...current].filter((n) => n !== name) : [...current, name])

  const needle = q.trim().toLowerCase()
  const list = useMemo(() => {
    const all = labels.data ?? []
    const sorted = [...all].sort((a, b) => Number(current.has(b.name)) - Number(current.has(a.name)) || a.name.localeCompare(b.name))
    return needle ? sorted.filter((l) => l.name.toLowerCase().includes(needle)) : sorted
  }, [labels.data, current, needle])
  const exact = (labels.data ?? []).some((l) => l.name.toLowerCase() === needle)
  const error = apply.error ?? create.error ?? labels.error

  return (
    <BottomSheet open={open} onClose={onClose} title="Labels">
      <div className="lbl">
        <label className="ifl-search lbl-search">
          <Icon name="search" size={17} />
          <input
            placeholder="Filter or create a label"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && needle && !exact) create.mutate(q.trim())
            }}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
        </label>
        <div className="lbl-list">
          {needle && !exact && labels.data && (
            <button type="button" className="lbl-row" onClick={() => create.mutate(q.trim())} disabled={create.isPending}>
              <Icon name="plus" size={18} />
              <span className="lbl-name">
                {create.isPending ? 'Creating…' : 'Create'} <strong>{q.trim()}</strong>
              </span>
            </button>
          )}
          {list.map((l) => {
            const on = current.has(l.name)
            return (
              <button key={l.name} type="button" className={`lbl-row${on ? ' is-on' : ''}`} aria-pressed={on} onClick={() => toggle(l.name)}>
                <span className="ifl-check lbl-check">{on && <Icon name="check" size={14} strokeWidth={3} />}</span>
                <span className="lbl-dot" style={{ background: `#${l.color}` }} />
                <span className="lbl-text">
                  <span className="lbl-name">{l.name}</span>
                  {l.description && <span className="lbl-desc">{l.description}</span>}
                </span>
              </button>
            )
          })}
          {labels.isPending && <div className="muted lbl-note">Loading labels…</div>}
          {labels.data && !list.length && !needle && <div className="muted lbl-note">This repository has no labels yet. Type a name to create one.</div>}
        </div>
        {error && <p className="lbl-error">{error instanceof Error ? error.message : String(error)}</p>}
      </div>
    </BottomSheet>
  )
}
