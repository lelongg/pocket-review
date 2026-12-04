import { isNetworkError, reportNetworkError, reportNetworkOk } from '../offline/network'

const TOKEN_KEY = 'pocket-review.token'
const API = 'https://api.github.com'

export class GitHubError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    return
  }
}

function headers(extra?: Record<string, string>): Record<string, string> {
  const token = getToken()
  return {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  }
}

async function send(input: string, init: RequestInit): Promise<Response> {
  try {
    const res = await fetch(input, init)
    reportNetworkOk()
    return res
  } catch (e) {
    if (!isNetworkError(e)) throw e
    if (await reachable()) throw new GitHubError(0, 'GitHub dropped this request without an answer. It may be too heavy: narrow the filters and try again.')
    reportNetworkError()
    throw e
  }
}

async function reachable(): Promise<boolean> {
  try {
    await fetch(API + '/rate_limit', { cache: 'no-store' })
    return true
  } catch {
    return false
  }
}

async function fail(res: Response): Promise<never> {
  let message = res.statusText
  try {
    const body = await res.json()
    message = body.message ?? message
    if (Array.isArray(body.errors) && body.errors.length) {
      message += ': ' + body.errors.map((e: string | { message?: string; code?: string }) => (typeof e === 'string' ? e : e.message ?? e.code)).join(', ')
    }
  } catch {
    message = message || `HTTP ${res.status}`
  }
  throw new GitHubError(res.status, message)
}

export async function rest<T>(
  path: string,
  init: { method?: string; body?: unknown; accept?: string; text?: boolean } = {},
): Promise<T> {
  const res = await send(path.startsWith('http') ? path : API + path, {
    method: init.method ?? 'GET',
    headers: headers({
      ...(init.accept ? { Accept: init.accept } : {}),
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    }),
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  })
  if (!res.ok) await fail(res)
  if (res.status === 204) return undefined as T
  const type = res.headers.get('content-type') ?? ''
  return (type.includes('json') && !init.text ? res.json() : res.text()) as Promise<T>
}

export async function restAll<T>(path: string, max = 10): Promise<T[]> {
  const out: T[] = []
  const sep = path.includes('?') ? '&' : '?'
  for (let page = 1; page <= max; page++) {
    const batch = await rest<T[]>(`${path}${sep}per_page=100&page=${page}`)
    out.push(...batch)
    if (batch.length < 100) break
  }
  return out
}

export async function graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const res = await send(API + '/graphql', {
    method: 'POST',
    headers: headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ query, variables }),
  })
  if (!res.ok) await fail(res)
  const body = await res.json()
  if (body.errors?.length) {
    throw new GitHubError(200, body.errors.map((e: { message: string }) => e.message).join('; '))
  }
  return body.data as T
}
