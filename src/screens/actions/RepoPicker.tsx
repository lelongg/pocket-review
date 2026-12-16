import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Avatar } from '../../components/Avatar'
import { ErrorBox } from '../../components/ErrorBox'
import { Icon } from '../../components/Icon'
import { TopBar } from '../../components/TopBar'
import { relativeTime } from '../../lib/time'
import { recentRepos, useMyRepos } from './api'
import './Actions.css'

const FULL = /^(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/.*)?$/

export function RepoPicker() {
  const navigate = useNavigate()
  const [value, setValue] = useState('')
  const mine = useMyRepos()
  const recent = recentRepos()
  const m = FULL.exec(value.trim())
  const q = value.trim().toLowerCase()
  const list = (mine.data ?? []).filter((r) => !q || r.full_name.toLowerCase().includes(q))
  return (
    <div className="actions-screen">
      <TopBar back="/" title="Actions" subtitle="Pick a repository" />
      <main className="ac-picker">
        <form
          className="ac-picker-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (m) navigate(`/${m[1]}/${m[2]}/actions`)
            else if (list[0]) navigate(`/${list[0].full_name}/actions`)
          }}
        >
          <Icon name="search" size={18} className="fg-muted" />
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="owner/repo or a GitHub link"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
          />
        </form>
        {!q && recent.length > 0 && (
          <section className="card ac-picker-list">
            <h2 className="ck-h2">Recent</h2>
            <ul>
              {recent.map((full) => (
                <li key={full}>
                  <Link to={`/${full}/actions`} className="ac-picker-row">
                    <Icon name="repo" size={18} className="fg-muted" />
                    <span className="ac-picker-name">{full}</span>
                    <Icon name="chevronRight" size={16} className="fg-muted" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
        {mine.isError && <ErrorBox error={mine.error} title="Couldn’t load your repositories" onRetry={() => mine.refetch()} />}
        {!mine.isError && (
        <section className="card ac-picker-list">
          <h2 className="ck-h2">Recently pushed</h2>
          <ul>
            {mine.isPending &&
              [0, 1, 2, 3].map((i) => (
                <li key={i} className="ac-picker-row">
                  <span className="skeleton" style={{ height: 14, flex: 1 }} />
                </li>
              ))}
            {list.map((r) => (
              <li key={r.full_name}>
                <Link to={`/${r.full_name}/actions`} className="ac-picker-row">
                  <Avatar src={r.owner.avatar_url} size={20} alt={r.owner.login} />
                  <span className="ac-picker-name">{r.full_name}</span>
                  <span className="muted ac-picker-time">{relativeTime(r.pushed_at)}</span>
                  <Icon name="chevronRight" size={16} className="fg-muted" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
        )}
      </main>
    </div>
  )
}
