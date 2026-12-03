import { useEffect, useState } from 'react'
import { rest, setToken } from '../api/client'
import type { User } from '../api/types'
import { fetchOAuthClientId, startOAuth, takeOAuthError } from '../api/oauth'
import './Login.css'

const NEW_TOKEN_URL = 'https://github.com/settings/tokens/new?scopes=repo,read:org&description=Pocket%20Review'

export function Login() {
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(takeOAuthError)
  const [clientId, setClientId] = useState<string | null | undefined>(undefined)
  const [showToken, setShowToken] = useState(false)

  useEffect(() => {
    fetchOAuthClientId().then(setClientId)
  }, [])
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const token = value.trim()
    if (!token) return
    setBusy(true)
    setError(null)
    setToken(token)
    try {
      await rest<User>('/user')
      window.location.reload()
    } catch (err) {
      setToken(null)
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  return (
    <div className="login">
      <img src="./favicon.svg" alt="" width={72} height={72} className="login-logo" />
      <h1>Pocket Review</h1>
      <p className="muted">Review GitHub pull requests comfortably from your phone.</p>
      {clientId && (
        <div className="login-oauth">
          <button className="btn btn-primary btn-block login-github" onClick={() => startOAuth(clientId)}>
            <svg width="20" height="20" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
            </svg>
            Sign in with GitHub
          </button>
          {!showToken && (
            <button className="btn btn-ghost btn-block muted" onClick={() => setShowToken(true)}>
              Use a personal access token instead
            </button>
          )}
          {error && !showToken && <div className="login-error">{error}</div>}
        </div>
      )}
      {(showToken || clientId === null) && (
        <>
          <form onSubmit={submit} className="login-form">
            <label htmlFor="token">GitHub personal access token</label>
            <input
              id="token"
              type="password"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="ghp_… or github_pat_…"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            {error && <div className="login-error">{error}</div>}
            <button className="btn btn-primary btn-block" disabled={busy || !value.trim()}>
              {busy ? 'Checking…' : 'Sign in'}
            </button>
          </form>
          <div className="login-help card">
            <p>
              <a href={NEW_TOKEN_URL} target="_blank" rel="noreferrer">
                Create a classic token
              </a>{' '}
              with the <code>repo</code> and <code>read:org</code> scopes, or a fine-grained token with read/write
              access to Pull requests and read access to Contents, Commit statuses and Checks.
            </p>
            <p className="muted">The token is stored only in this browser and is sent only to api.github.com.</p>
          </div>
        </>
      )}
    </div>
  )
}
