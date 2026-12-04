import { setToken } from './client'

const STATE_KEY = 'pocket-review.oauth-state'
const ERROR_KEY = 'pocket-review.oauth-error'
const RETURN_KEY = 'pocket-review.oauth-return'
const ENDPOINT = (import.meta.env.VITE_OAUTH_ENDPOINT as string | undefined) ?? './api/oauth'

function appUrl(): string {
  return window.location.origin + window.location.pathname
}

export async function fetchOAuthClientId(): Promise<string | null> {
  try {
    const res = await fetch(ENDPOINT, { headers: { Accept: 'application/json' } })
    if (!res.ok) return null
    const body = await res.json()
    return typeof body.client_id === 'string' ? body.client_id : null
  } catch {
    return null
  }
}

export function startOAuth(clientId: string) {
  const state = crypto.randomUUID()
  sessionStorage.setItem(STATE_KEY, state)
  sessionStorage.setItem(RETURN_KEY, window.location.hash)
  const params = new URLSearchParams({
    client_id: clientId,
    scope: 'repo read:org',
    state,
  })
  window.location.assign(`https://github.com/login/oauth/authorize?${params}`)
}

export function takeOAuthError(): string | null {
  const error = sessionStorage.getItem(ERROR_KEY)
  sessionStorage.removeItem(ERROR_KEY)
  return error
}

export async function completeOAuth(): Promise<void> {
  const params = new URLSearchParams(window.location.search)
  const code = params.get('code')
  const githubError = params.get('error_description') ?? params.get('error')
  if (!code && !githubError) return
  window.history.replaceState(null, '', appUrl() + (sessionStorage.getItem(RETURN_KEY) || window.location.hash))
  sessionStorage.removeItem(RETURN_KEY)
  const expected = sessionStorage.getItem(STATE_KEY)
  sessionStorage.removeItem(STATE_KEY)
  try {
    if (githubError) throw new Error(githubError)
    if (!expected || params.get('state') !== expected) throw new Error('Sign-in expired, please try again.')
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || !body.access_token) {
      throw new Error(body.error_description ?? body.error ?? `Sign-in failed (HTTP ${res.status})`)
    }
    setToken(body.access_token)
  } catch (err) {
    sessionStorage.setItem(ERROR_KEY, err instanceof Error ? err.message : String(err))
  }
}
