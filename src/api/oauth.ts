import { setToken } from './client'

const PENDING_KEY = 'pocket-review.oauth-pending'
const ERROR_KEY = 'pocket-review.oauth-error'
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
  localStorage.setItem(PENDING_KEY, JSON.stringify({ state, hash: window.location.hash }))
  const params = new URLSearchParams({
    client_id: clientId,
    scope: 'repo read:org',
    state,
  })
  window.location.assign(`https://github.com/login/oauth/authorize?${params}`)
}

function takePending(): { state?: string; hash?: string } | null {
  const raw = localStorage.getItem(PENDING_KEY)
  localStorage.removeItem(PENDING_KEY)
  try {
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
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
  const pending = takePending()
  window.history.replaceState(null, '', appUrl() + (pending?.hash || window.location.hash))
  const expected = pending?.state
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
