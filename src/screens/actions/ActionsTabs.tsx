import { Link } from 'react-router-dom'
import type { RepoRef } from './api'

export function ActionsTabs({ repo, active }: { repo: RepoRef; active: 'runs' | 'scheduling' }) {
  const base = `/${repo.owner}/${repo.repo}/actions`
  const tabs = [
    { id: 'runs', label: 'Runs', to: base },
    { id: 'scheduling', label: 'Scheduling', to: `${base}/scheduling` },
  ] as const
  return (
    <nav className="ac-tabs" role="tablist">
      {tabs.map((t) => (
        <Link key={t.id} role="tab" aria-selected={active === t.id} replace to={t.to} className={`ac-tab${active === t.id ? ' is-active' : ''}`}>
          {t.label}
        </Link>
      ))}
    </nav>
  )
}
