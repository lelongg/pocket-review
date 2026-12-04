import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { rest } from '../../api/client'
import type { InboxPull } from '../../api/inbox'
import { BottomSheet } from '../../components/BottomSheet'
import { Icon } from '../../components/Icon'
import { FoldAllIcon, UnfoldAllIcon } from '../files/icons'
import {
  activeCount,
  DEFAULT_FILTERS,
  type CheckFilter,
  type DraftFilter,
  type InboxFilters,
  type ReviewFilter,
  type SortFilter,
  type GroupBy,
  type MeFilter,
  type StateFilter,
  type VisibilityFilter,
} from './filters'
import './InboxFilters.css'

function useRepoChoices(open: boolean, inbox: InboxPull[] | undefined) {
  const user = useQuery({
    queryKey: ['user-repos'],
    queryFn: () => rest<{ full_name: string }[]>('/user/repos?sort=pushed&per_page=100'),
    enabled: open,
    staleTime: 10 * 60_000,
  })
  return useMemo(() => {
    const seen = new Map<string, number>()
    for (const p of inbox ?? []) seen.set(p.repository.nameWithOwner, (seen.get(p.repository.nameWithOwner) ?? 0) + 1)
    const fromInbox = [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n)
    const rest = (user.data ?? []).map((r) => r.full_name).filter((n) => !seen.has(n))
    return { repos: [...fromInbox, ...rest], loading: user.isPending && open }
  }, [inbox, user.data, user.isPending, open])
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T
  options: { id: T; label: string }[]
  onChange: (v: T) => void
}) {
  return (
    <div className="ifl-seg" role="radiogroup">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          className={`ifl-seg-btn${value === o.id ? ' is-on' : ''}`}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

const ME: { id: MeFilter; label: string }[] = [
  { id: 'review', label: 'Waiting for my review' },
  { id: 'author', label: 'Opened by me' },
  { id: 'assigned', label: 'Assigned to me' },
  { id: 'mentioned', label: 'Mentioning me' },
  { id: 'involved', label: 'I’m involved in' },
  { id: 'others', label: 'Involving me, not mine' },
  { id: 'any', label: 'All in selected repos' },
]

const STATE: { id: StateFilter; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'merged', label: 'Merged' },
  { id: 'closed', label: 'Closed' },
  { id: 'all', label: 'All' },
]

const DRAFT: { id: DraftFilter; label: string }[] = [
  { id: 'any', label: 'All' },
  { id: 'ready', label: 'Ready' },
  { id: 'draft', label: 'Drafts' },
]

const CHECKS: { id: CheckFilter; label: string }[] = [
  { id: 'any', label: 'Any' },
  { id: 'failure', label: 'Failing' },
  { id: 'pending', label: 'Running' },
  { id: 'success', label: 'Passing' },
]

const REVIEW: { id: ReviewFilter; label: string }[] = [
  { id: 'any', label: 'Any' },
  { id: 'none', label: 'None' },
  { id: 'required', label: 'Waiting' },
  { id: 'approved', label: 'Approved' },
  { id: 'changes_requested', label: 'Changes' },
]

const SORT: { id: SortFilter; label: string }[] = [
  { id: 'updated', label: 'Updated' },
  { id: 'created', label: 'Created' },
  { id: 'comments', label: 'Comments' },
  { id: 'reactions', label: 'Reactions' },
]

const VISIBILITY: { id: VisibilityFilter; label: string }[] = [
  { id: 'any', label: 'Both' },
  { id: 'public', label: 'Public' },
  { id: 'private', label: 'Private' },
]

const GROUP: { id: GroupBy; label: string }[] = [
  { id: 'owner', label: 'Organization' },
  { id: 'repo', label: 'Repo' },
  { id: 'visibility', label: 'Public/private' },
  { id: 'status', label: 'Status' },
  { id: 'checks', label: 'Checks' },
  { id: 'review', label: 'Review' },
  { id: 'label', label: 'Label' },
  { id: 'author', label: 'Author' },
]

function LabelPicker({ value, options, onChange }: { value: string[]; options: { name: string; color: string }[]; onChange: (v: string[]) => void }) {
  return (
    <div className="ifl-level-labels">
      <span className="muted">{value.length ? 'Groups for' : 'A group per label, or pick some'}</span>
      {options.map((l) => {
        const on = value.includes(l.name)
        return (
          <button
            key={l.name}
            type="button"
            aria-pressed={on}
            className={`ifl-pick ifl-pick-sm${on ? ' is-on' : ''}`}
            onClick={() => onChange(on ? value.filter((x) => x !== l.name) : [...value, l.name])}
          >
            <span className="label-chip-dot" style={{ background: `#${l.color}` }} />
            {l.name}
          </button>
        )
      })}
      {value.length > 0 && <span className="muted">others in “Other”</span>}
    </div>
  )
}

function GroupLevels({
  value,
  onChange,
  labels,
  labelOptions,
  onLabels,
}: {
  value: GroupBy[]
  onChange: (v: GroupBy[]) => void
  labels: string[]
  labelOptions: { name: string; color: string }[]
  onLabels: (v: string[]) => void
}) {
  const rest = GROUP.filter((o) => !value.includes(o.id))
  const swap = (i: number, j: number) => {
    const next = [...value]
    ;[next[i], next[j]] = [next[j], next[i]]
    onChange(next)
  }
  return (
    <div className="ifl-levels">
      {value.map((id, i) => (
        <div key={id} className="ifl-level" style={{ marginLeft: i * 14 }}>
          <span className="ifl-level-n">{i + 1}</span>
          <span className="ifl-level-name">{label(GROUP, id)}</span>
          <button type="button" className="icon-btn" aria-label="Move up" disabled={i === 0} onClick={() => swap(i, i - 1)}>
            <Icon name="chevronUp" size={18} />
          </button>
          <button type="button" className="icon-btn" aria-label="Move down" disabled={i === value.length - 1} onClick={() => swap(i, i + 1)}>
            <Icon name="chevronDown" size={18} />
          </button>
          <button type="button" className="icon-btn" aria-label={`Remove ${label(GROUP, id)}`} onClick={() => onChange(value.filter((x) => x !== id))}>
            <Icon name="x" size={18} />
          </button>
          {id === 'label' && <LabelPicker value={labels} options={labelOptions} onChange={onLabels} />}
        </div>
      ))}
      {rest.length > 0 && (
        <div className="ifl-level-add">
          {value.length > 0 && <span className="muted">Then by</span>}
          {rest.map((o) => (
            <button key={o.id} type="button" className="ifl-chip" onClick={() => onChange([...value, o.id])}>
              <Icon name="plus" size={14} />
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function label<T extends string>(list: { id: T; label: string }[], id: T) {
  return list.find((o) => o.id === id)?.label ?? id
}

export function InboxFilterBar({
  filters,
  saved,
  onChange,
  onSave,
  inbox,
  foldAll,
}: {
  foldAll?: { shut: boolean; onToggle: () => void }
  filters: InboxFilters
  saved: InboxFilters
  onChange: (f: InboxFilters) => void
  onSave: () => void
  inbox: InboxPull[] | undefined
}) {
  const [text, setText] = useState(filters.text)
  const [sheet, setSheet] = useState<'all' | 'repos' | null>(null)
  const extra = filters.group.length ? 1 : 0

  useEffect(() => {
    if (text === filters.text) return
    const t = window.setTimeout(() => onChange({ ...filters, text }), 450)
    return () => window.clearTimeout(t)
  }, [text, filters, onChange])

  const set = (patch: Partial<InboxFilters>) => onChange({ ...filters, ...patch })
  const count = activeCount(filters)
  const where = filters.repos.length + filters.owners.length + (filters.visibility !== 'any' ? 1 : 0)

  const labelOptions = useMemo(() => {
    const seen = new Map<string, string>()
    for (const p of inbox ?? []) for (const l of p.labels?.nodes ?? []) seen.set(l.name, l.color)
    for (const n of filters.groupLabels) if (!seen.has(n)) seen.set(n, '8b949e')
    return [...seen.entries()].map(([name, color]) => ({ name, color })).sort((a, b) => a.name.localeCompare(b.name))
  }, [inbox, filters.groupLabels])
  const same = (k: keyof InboxFilters) => JSON.stringify(filters[k]) === JSON.stringify(saved[k])
  const revert = (k: keyof InboxFilters) => () => set({ [k]: saved[k] })
  const text_ = (v: string, empty: string) => v.trim() || empty
  const chips: { key: string; text: string; clear: () => void }[] = [
    ...(same('me') ? [] : [{ key: 'm', text: label(ME, filters.me), clear: revert('me') }]),
    ...(same('state') ? [] : [{ key: 'st', text: `State ${label(STATE, filters.state).toLowerCase()}`, clear: revert('state') }]),
    ...(same('repos') ? [] : [{ key: 'r', text: filters.repos.length ? filters.repos.map((r) => r.split('/')[1] ?? r).join(', ') : 'All repos', clear: revert('repos') }]),
    ...(same('owners') ? [] : [{ key: 'o', text: filters.owners.length ? filters.owners.join(', ') : 'All organizations', clear: revert('owners') }]),
    ...(same('visibility') ? [] : [{ key: 'vis', text: filters.visibility === 'any' ? 'Public and private' : label(VISIBILITY, filters.visibility), clear: revert('visibility') }]),
    ...(same('author') ? [] : [{ key: 'a', text: `by ${text_(filters.author, 'anyone')}`, clear: revert('author') }]),
    ...(same('label') ? [] : [{ key: 'l', text: `label ${text_(filters.label, 'any')}`, clear: revert('label') }]),
    ...(same('draft') ? [] : [{ key: 'd', text: filters.draft === 'any' ? 'Drafts and ready' : label(DRAFT, filters.draft), clear: revert('draft') }]),
    ...(same('checks') ? [] : [{ key: 'c', text: `Checks ${label(CHECKS, filters.checks).toLowerCase()}`, clear: revert('checks') }]),
    ...(same('review') ? [] : [{ key: 'v', text: `Review ${label(REVIEW, filters.review).toLowerCase()}`, clear: revert('review') }]),
    ...(same('group') ? [] : [{ key: 'g', text: filters.group.length ? `By ${filters.group.map((g) => label(GROUP, g).toLowerCase()).join(' › ')}` : 'No grouping', clear: revert('group') }]),
    ...(same('groupLabels') ? [] : [{ key: 'gl', text: filters.groupLabels.length ? `Label groups: ${filters.groupLabels.join(', ')}` : 'All label groups', clear: revert('groupLabels') }]),
    ...(same('sort') ? [] : [{ key: 's', text: `Sort ${label(SORT, filters.sort).toLowerCase()}`, clear: revert('sort') }]),
  ]

  return (
    <div className="ifl">
      <div className="ifl-row">
        <label className="ifl-search">
          <Icon name="search" size={17} />
          <input
            type="search"
            inputMode="search"
            placeholder="Search pull requests"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && onChange({ ...filters, text })}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
          {text && (
            <button
              type="button"
              className="ifl-clear"
              aria-label="Clear search"
              onClick={() => {
                setText('')
                onChange({ ...filters, text: '' })
              }}
            >
              <Icon name="x" size={16} />
            </button>
          )}
        </label>
        {foldAll && (
          <button type="button" className="ifl-btn" onClick={foldAll.onToggle} aria-label={foldAll.shut ? 'Expand all' : 'Collapse all'} title={foldAll.shut ? 'Expand all' : 'Collapse all'}>
            {foldAll.shut ? <UnfoldAllIcon size={17} /> : <FoldAllIcon size={17} />}
          </button>
        )}
        <button type="button" className={`ifl-btn${where ? ' is-on' : ''}`} onClick={() => setSheet('repos')} aria-label="Repositories">
          <Icon name="repo" size={17} />
          {where > 0 && <span className="ifl-count">{where}</span>}
        </button>
        <button type="button" className={`ifl-btn${count + extra - where > 0 ? ' is-on' : ''}`} onClick={() => setSheet('all')} aria-label="Filters">
          <Icon name="filter" size={18} />
          {count + extra - where > 0 && <span className="ifl-count">{count + extra - where}</span>}
        </button>
      </div>
      {chips.length > 0 && (
        <div className="ifl-chips">
          {chips.map((c) => (
            <button key={c.key} type="button" className="ifl-chip" onClick={c.clear}>
              <span>{c.text}</span>
              <Icon name="x" size={13} strokeWidth={2.4} />
            </button>
          ))}
          <button type="button" className="ifl-chip ifl-chip-reset" onClick={() => onChange({ ...saved, text: filters.text })}>
            Revert
          </button>
          <button type="button" className="ifl-chip ifl-chip-save" onClick={onSave}>
            <Icon name="check" size={14} strokeWidth={2.4} />
            Save to tab
          </button>
        </div>
      )}
      <RepoSheet open={sheet === 'repos'} onClose={() => setSheet(null)} filters={filters} set={set} inbox={inbox} />
      <BottomSheet open={sheet === 'all'} onClose={() => setSheet(null)} title="Filters">
        <div className="ifl-sheet">
          <section>
            <h3>Show pull requests</h3>
            <div className="ifl-wrap" role="radiogroup">
              {ME.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  role="radio"
                  aria-checked={filters.me === o.id}
                  className={`ifl-pick${filters.me === o.id ? ' is-on' : ''}`}
                  disabled={o.id === 'any' && !filters.repos.length && !filters.owners.length && filters.me !== 'any'}
                  onClick={() => set({ me: o.id })}
                >
                  {o.label}
                </button>
              ))}
            </div>
            {!filters.repos.length && !filters.owners.length && <p className="view-hint muted">“All in selected repos” needs repositories or organizations: pick them with the repository button next to the search.</p>}
          </section>
          <section>
            <h3>Group by</h3>
            <GroupLevels
              value={filters.group}
              onChange={(group) => set({ group })}
              labels={filters.groupLabels}
              labelOptions={labelOptions}
              onLabels={(groupLabels) => set({ groupLabels })}
            />
          </section>
          <section>
            <h3>State</h3>
            <Segmented value={filters.state} options={STATE} onChange={(state) => set({ state })} />
          </section>
          <section>
            <h3>Draft</h3>
            <Segmented value={filters.draft} options={DRAFT} onChange={(draft) => set({ draft })} />
          </section>
          <section>
            <h3>Checks</h3>
            <Segmented value={filters.checks} options={CHECKS} onChange={(checks) => set({ checks })} />
          </section>
          <section>
            <h3>Review</h3>
            <Segmented value={filters.review} options={REVIEW} onChange={(review) => set({ review })} />
          </section>
          <section className="ifl-two">
            <label>
              <h3>Author</h3>
              <input
                placeholder="login"
                value={filters.author}
                onChange={(e) => set({ author: e.target.value })}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
              />
            </label>
            <label>
              <h3>Label</h3>
              <input
                placeholder="bug"
                value={filters.label}
                onChange={(e) => set({ label: e.target.value })}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
              />
            </label>
          </section>
          <section>
            <h3>Sort by</h3>
            <Segmented value={filters.sort} options={SORT} onChange={(sort) => set({ sort })} />
          </section>
          <div className="ifl-sheet-actions">
            <button type="button" className="btn" onClick={() => onChange({ ...DEFAULT_FILTERS, text: filters.text, me: filters.me, state: filters.state, repos: filters.repos, group: filters.group })}>
              Reset
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setSheet(null)}>
              Done
            </button>
          </div>
        </div>
      </BottomSheet>
    </div>
  )
}

function RepoSheet({
  open,
  onClose,
  filters,
  set,
  inbox,
}: {
  open: boolean
  onClose: () => void
  filters: InboxFilters
  set: (patch: Partial<InboxFilters>) => void
  inbox: InboxPull[] | undefined
}) {
  const selected = filters.repos
  const onChange = (repos: string[]) => set({ repos })
  const [q, setQ] = useState('')
  const { repos, loading } = useRepoChoices(open, inbox)
  const owners = useMemo(() => {
    const all = [...filters.owners, ...repos.map((r) => r.split('/')[0])]
    return [...new Set(all)]
  }, [repos, filters.owners])
  const typedOwner = /^[\w.-]+$/.test(q.trim()) && !owners.some((o) => o.toLowerCase() === q.trim().toLowerCase()) ? q.trim() : null
  const toggleOwner = (o: string) => set({ owners: filters.owners.includes(o) ? filters.owners.filter((x) => x !== o) : [...filters.owners, o] })
  const needle = q.trim().toLowerCase()
  const typed = /^[\w.-]+\/[\w.-]+$/.test(q.trim()) ? q.trim() : null
  const list = useMemo(() => {
    const all = [...selected, ...repos.filter((r) => !selected.includes(r))]
    return needle ? all.filter((r) => r.toLowerCase().includes(needle)) : all
  }, [repos, selected, needle])
  const toggle = (r: string) => onChange(selected.includes(r) ? selected.filter((x) => x !== r) : [...selected, r])

  return (
    <BottomSheet open={open} onClose={onClose} title="Repositories">
      <div className="ifl-repos">
        <section className="ifl-where">
          <h3>Organizations</h3>
          <div className="ifl-wrap">
            {owners.map((o) => {
              const on = filters.owners.includes(o)
              return (
                <button key={o} type="button" aria-pressed={on} className={`ifl-pick ifl-pick-sm${on ? ' is-on' : ''}`} onClick={() => toggleOwner(o)}>
                  {o}
                </button>
              )
            })}
            {typedOwner && (
              <button type="button" className="ifl-pick ifl-pick-sm" onClick={() => toggleOwner(typedOwner)}>
                <Icon name="plus" size={13} />
                {typedOwner}
              </button>
            )}
          </div>
        </section>
        <section className="ifl-where">
          <h3>Visibility</h3>
          <Segmented value={filters.visibility} options={VISIBILITY} onChange={(visibility) => set({ visibility })} />
        </section>
        <h3 className="ifl-where-title">Repositories</h3>
        <label className="ifl-search">
          <Icon name="search" size={17} />
          <input
            placeholder="Find, or type an organization or owner/name"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
        </label>
        <div className="ifl-repo-list">
          {typed && !list.some((r) => r.toLowerCase() === typed.toLowerCase()) && (
            <button type="button" className="ifl-repo" onClick={() => toggle(typed)}>
              <span className="ifl-check" />
              <span className="ifl-repo-name">
                Add <strong>{typed}</strong>
              </span>
            </button>
          )}
          {list.map((r) => {
            const on = selected.includes(r)
            const [owner, name] = r.split('/')
            return (
              <button key={r} type="button" className={`ifl-repo${on ? ' is-on' : ''}`} onClick={() => toggle(r)} aria-pressed={on}>
                <span className="ifl-check">{on && <Icon name="check" size={14} strokeWidth={3} />}</span>
                <span className="ifl-repo-name">
                  <span className="muted">{owner}/</span>
                  <strong>{name}</strong>
                </span>
              </button>
            )
          })}
          {loading && <div className="muted ifl-note">Loading your repositories…</div>}
          {!loading && list.length === 0 && !typed && <div className="muted ifl-note">No repository matches.</div>}
        </div>
        <div className="ifl-sheet-actions">
          <button type="button" className="btn" onClick={() => set({ repos: [], owners: [], visibility: 'any' })} disabled={!selected.length && !filters.owners.length && filters.visibility === 'any'}>
            Everywhere
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </BottomSheet>
  )
}
