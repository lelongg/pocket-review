import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { rest, setToken } from '../api/client'
import { useViewer } from '../api/viewer'
import { Avatar } from '../components/Avatar'
import { ErrorBox } from '../components/ErrorBox'
import { Icon, type IconName } from '../components/Icon'
import { TopBar } from '../components/TopBar'
import { getTheme, setTheme, type Theme } from '../lib/theme'
import { setFlipPref, useFlipPref } from './files/prefs'
import './Settings.css'

interface RateResource {
  limit: number
  remaining: number
  used: number
  reset: number
}

const THEMES: { id: Theme; label: string; icon: IconName }[] = [
  { id: 'system', label: 'System', icon: 'device' },
  { id: 'light', label: 'Light', icon: 'sun' },
  { id: 'dark', label: 'Dark', icon: 'moon' },
]

const RESOURCES: { id: string; label: string }[] = [
  { id: 'core', label: 'REST API' },
  { id: 'graphql', label: 'GraphQL' },
  { id: 'search', label: 'Search' },
]

function RateRow({ label, r }: { label: string; r: RateResource }) {
  const pct = r.limit ? r.remaining / r.limit : 0
  const mins = Math.max(0, Math.ceil((r.reset * 1000 - Date.now()) / 60000))
  const cls = pct < 0.1 ? 'is-low' : pct < 0.3 ? 'is-mid' : ''
  return (
    <div className="rate-row">
      <div className="rate-top">
        <span className="rate-label">{label}</span>
        <span className="rate-value">
          {r.remaining.toLocaleString()} <span className="muted">/ {r.limit.toLocaleString()}</span>
        </span>
      </div>
      <div className={`rate-bar ${cls}`}>
        <span style={{ width: `${pct * 100}%` }} />
      </div>
      <div className="rate-reset muted">Resets in {mins < 1 ? 'under a minute' : `${mins} min`}</div>
    </div>
  )
}

export function Settings() {
  const viewer = useViewer()
  const [theme, setThemeState] = useState<Theme>(getTheme)
  const flip = useFlipPref()
  const rate = useQuery({
    queryKey: ['rate-limit'],
    queryFn: () => rest<{ resources: Record<string, RateResource> }>('/rate_limit'),
    staleTime: 0,
  })

  return (
    <>
      <TopBar title="Settings" back="/" />
      <div className="settings">
        <section className="card settings-account">
          {viewer.data ? (
            <>
              <Avatar src={viewer.data.avatar_url} size={52} />
              <div className="settings-account-text">
                <div className="settings-name">{viewer.data.name ?? viewer.data.login}</div>
                <div className="muted">@{viewer.data.login}</div>
              </div>
            </>
          ) : (
            <>
              <span className="skeleton" style={{ width: 52, height: 52, borderRadius: 26 }} />
              <span className="skeleton" style={{ width: 140, height: 16 }} />
            </>
          )}
        </section>

        <section>
          <h2 className="settings-heading">Appearance</h2>
          <div className="settings-theme" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button
                key={t.id}
                role="radio"
                aria-checked={theme === t.id}
                className={`settings-theme-opt ${theme === t.id ? 'is-active' : ''}`}
                onClick={() => {
                  setTheme(t.id)
                  setThemeState(t.id)
                }}
              >
                <Icon name={t.icon} size={22} />
                {t.label}
              </button>
            ))}
          </div>
        </section>

        <section>
          <h2 className="settings-heading">Diff</h2>
          <label className="card settings-switch">
            <span className="settings-switch-text">
              <span className="settings-switch-title">Hold to see old code</span>
              <span className="muted">Show only the new version of changed lines. Hold the Old button at the bottom of a file to see what they replaced.</span>
            </span>
            <input type="checkbox" role="switch" checked={flip} onChange={(e) => setFlipPref(e.target.checked)} />
          </label>
        </section>

        <section>
          <div className="settings-heading-row">
            <h2 className="settings-heading">API rate limit</h2>
            <button className="icon-btn" aria-label="Refresh rate limit" onClick={() => rate.refetch()}>
              <Icon name="refresh" size={18} className={rate.isFetching ? 'settings-spin' : ''} />
            </button>
          </div>
          {rate.isError ? (
            <ErrorBox error={rate.error} onRetry={() => rate.refetch()} title="Couldn’t load rate limit" />
          ) : (
            <div className="card settings-rate">
              {RESOURCES.map(({ id, label }) =>
                rate.data?.resources[id] ? (
                  <RateRow key={id} label={label} r={rate.data.resources[id]} />
                ) : (
                  <div key={id} className="rate-row">
                    <span className="skeleton" style={{ width: '40%', height: 14 }} />
                    <span className="skeleton" style={{ width: '100%', height: 6, marginTop: 10 }} />
                  </div>
                ),
              )}
            </div>
          )}
        </section>

        <button
          className="btn btn-danger btn-block settings-signout"
          onClick={() => {
            setToken(null)
            window.location.hash = '#/'
            window.location.reload()
          }}
        >
          Sign out
        </button>
        <p className="settings-foot muted">Your token is stored only on this device.</p>
      </div>
    </>
  )
}
