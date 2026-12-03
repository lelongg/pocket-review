import { setToken } from './client'

const STATE_KEY = 'pocket-review.oauth-state'
const ERROR_KEY = 'pocket-review.oauth-error'

export const OAUTH_CLIENT_ID = import.meta.env.VITE_GITHUB_CLIENT_ID as string | undefined
const EXCHANGE_URL = (import.meta.env.VITE_OAUTH_EXCHANGE_URL as string | undefined) ?? './api/oauth'

function redirectUri(): string {
  return window.location.origin + window.location.pathname
}

export function startOAuth() {
  if (!OAUTH_CLIENT_ID) return
  const state = crypto.randomUUID()
  sessionStorage.setItem(STATE_KEY, state)
  const params = new URLSearchParams({
    client_id: OAUTH_CLIENT_ID,
    redirect_uri: redirectUri(),
    scope: 'repo read:org',
    state,
    allow_signup: 'false',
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
  window.history.replaceState(null, '', redirectUri() + window.location.hash)
  const expected = sessionStorage.getItem(STATE_KEY)
  sessionStorage.removeItem(STATE_KEY)
  try {
    if (githubError) throw new Error(githubError)
    if (!expected || params.get('state') !== expected) throw new Error('Sign-in expired, please try again.')
    const res = await fetch(EXCHANGE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, redirect_uri: redirectUri() }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || !body.access_token)
      throw new Error(body.error_description ?? body.error ?? `Sign-in failed (HTTP ${res.status})`)
    setToken(body.access_token)
  } catch (err) {
    sessionStorage.setItem(ERROR_KEY, err instanceof Error ? err.message : String(err))
  }
}
