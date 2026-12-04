import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useChecks, type CheckState, type FullPull } from '../../api/pull'
import type { PrRef } from '../../api/types'
import { ErrorBox } from '../../components/ErrorBox'
import { Icon } from '../../components/Icon'
import { CheckIcon } from './CheckIcon'

function summarize(counts: Record<CheckState, number>, total: number): { state: CheckState; title: string; detail: string } {
  const parts: string[] = []
  if (counts.failure) parts.push(`${counts.failure} failing`)
  if (counts.pending) parts.push(`${counts.pending} in progress`)
  if (counts.success) parts.push(`${counts.success} successful`)
  if (counts.neutral + counts.skipped) parts.push(`${counts.neutral + counts.skipped} skipped or neutral`)
  const detail = parts.join(' · ')
  if (counts.failure) return { state: 'failure', title: counts.failure === 1 ? '1 check failed' : `${counts.failure} checks failed`, detail }
  if (counts.pending) return { state: 'pending', title: 'Checks in progress', detail }
  if (total === 0) return { state: 'neutral', title: 'No checks', detail: 'No status checks were reported for the latest commit.' }
  return { state: 'success', title: 'All checks passed', detail }
}

export function ChecksCard({ prRef, pr }: { prRef: PrRef; pr: FullPull }) {
  const checks = useChecks(prRef, pr.head.sha)
  const [open, setOpen] = useState(false)

  if (checks.isPending)
    return (
      <section className="card ov-card">
        <div className="ov-row">
          <span className="skeleton" style={{ width: 20, height: 20, borderRadius: 10 }} />
          <span className="skeleton" style={{ flex: 1, height: 16 }} />
        </div>
      </section>
    )
  if (checks.isError) return <ErrorBox error={checks.error} title="Couldn’t load checks" onRetry={() => checks.refetch()} />

  const items = checks.data
  const counts: Record<CheckState, number> = { success: 0, failure: 0, pending: 0, neutral: 0, skipped: 0 }
  for (const c of items) counts[c.state]++
  const sum = summarize(counts, items.length)

  return (
    <section className="card ov-card">
      <button className="ov-row ov-toggle" onClick={() => setOpen(!open)} disabled={!items.length} aria-expanded={open}>
        <span className={`ov-status-icon status-${sum.state}`}>
          <CheckIcon state={sum.state} size={18} />
        </span>
        <span className="ov-row-main">
          <span className="ov-row-title">{sum.title}</span>
          {sum.detail && <span className="ov-row-sub">{sum.detail}</span>}
        </span>
        {items.length > 0 && <Icon name="chevronDown" size={20} className={`ov-chevron ${open ? 'is-open' : ''}`} />}
      </button>
      {items.length > 0 && <div className="ov-progress">{(['success', 'pending', 'failure', 'neutral', 'skipped'] as CheckState[]).map((s) => counts[s] > 0 && <span key={s} className={`ov-progress-${s}`} style={{ flex: counts[s] }} />)}</div>}
      {open && (
        <ul className="ov-list">
          {items.map((c) => (
            <li key={c.id}>
              {c.id.startsWith('run-') ? (
                <Link className="ov-list-row" to={`/${prRef.owner}/${prRef.repo}/pull/${prRef.number}/checks/${c.id.slice(4)}`}>
                  <CheckIcon state={c.state} size={16} />
                  <span className="ov-row-main">
                    <span className="ov-check-name">{c.name}</span>
                    {c.description && <span className="ov-row-sub">{c.description}</span>}
                  </span>
                  <Icon name="chevronRight" size={18} className="fg-muted" />
                </Link>
              ) : (
                <a className="ov-list-row" href={c.url ?? undefined} target="_blank" rel="noreferrer">
                  <CheckIcon state={c.state} size={16} />
                  <span className="ov-row-main">
                    <span className="ov-check-name">{c.name}</span>
                    {c.description && <span className="ov-row-sub">{c.description}</span>}
                  </span>
                  {c.url && <Icon name="external" size={16} className="fg-muted" />}
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
