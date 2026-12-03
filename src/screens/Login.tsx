import { useState } from 'react'
import { rest, setToken } from '../api/client'
import type { User } from '../api/types'
import './Login.css'

const NEW_TOKEN_URL =
  'https://github.com/settings/tokens/new?scopes=repo,read:org&description=Pocket%20Review'

export function Login() {
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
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
          with the <code>repo</code> and <code>read:org</code> scopes, or a fine-grained token with read/write access to
          Pull requests and read access to Contents, Commit statuses and Checks.
        </p>
        <p className="muted">
          The token is stored only in this browser and is sent only to api.github.com.
        </p>
      </div>
    </div>
  )
}
