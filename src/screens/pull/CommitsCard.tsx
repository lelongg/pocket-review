import { useState } from 'react'
import { useCommits } from '../../api/pull'
import type { PrRef } from '../../api/types'
import { Avatar } from '../../components/Avatar'
import { Icon } from '../../components/Icon'
import { relativeTime } from '../../lib/time'

export function CommitsCard({ prRef, count }: { prRef: PrRef; count: number }) {
  const [open, setOpen] = useState(false)
  const commits = useCommits(prRef)
  const list = commits.data ?? []
  return (
    <section className="card ov-card">
      <button className="ov-row ov-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="ov-status-icon">
          <Icon name="commit" size={18} />
        </span>
        <span className="ov-row-main">
          <span className="ov-row-title">
            {count} commit{count === 1 ? '' : 's'}
          </span>
          {list.length > 0 && (
            <span className="ov-row-sub">Latest: {list[list.length - 1].commit.message.split('\n')[0]}</span>
          )}
        </span>
        <Icon name="chevronDown" size={20} className={`ov-chevron ${open ? 'is-open' : ''}`} />
      </button>
      {open && (
        <ul className="ov-list">
          {commits.isError && (
            <li className="ov-list-row fg-danger">
              Couldn’t load commits.{' '}
              <button className="btn btn-ghost" onClick={() => commits.refetch()}>
                Retry
              </button>
            </li>
          )}
          {commits.isPending && (
            <li className="ov-list-row">
              <span className="skeleton" style={{ width: '70%', height: 14 }} />
            </li>
          )}
          {[...list].reverse().map((c) => (
            <li key={c.sha}>
              <a className="ov-list-row" href={c.html_url} target="_blank" rel="noreferrer">
                {c.author ? (
                  <Avatar src={c.author.avatar_url} size={22} alt="" />
                ) : (
                  <span className="ov-team-avatar" style={{ width: 22, height: 22 }} />
                )}
                <span className="ov-row-main">
                  <span className="ov-commit-msg">{c.commit.message.split('\n')[0]}</span>
                  <span className="ov-row-sub">
                    {c.author?.login ?? c.commit.author?.name} · {c.commit.author ? relativeTime(c.commit.author.date) : ''}
                  </span>
                </span>
                <span className="mono ov-sha">{c.sha.slice(0, 7)}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
