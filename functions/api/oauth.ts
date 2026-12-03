interface Env {
  GITHUB_CLIENT_ID?: string
  GITHUB_CLIENT_SECRET?: string
}

interface Context {
  request: Request
  env: Env
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })

export const onRequestGet = ({ env }: Context) => {
  if (!env.GITHUB_CLIENT_ID) return json({ error: 'not_configured' }, 404)
  return json({ client_id: env.GITHUB_CLIENT_ID })
}

export const onRequestPost = async ({ request, env }: Context) => {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) return json({ error: 'not_configured' }, 500)
  let payload: { code?: unknown; redirect_uri?: unknown }
  try {
    payload = await request.json()
  } catch {
    return json({ error: 'invalid_request' }, 400)
  }
  if (typeof payload.code !== 'string' || !payload.code) return json({ error: 'invalid_request' }, 400)
  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'pocket-review' },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code: payload.code,
      ...(typeof payload.redirect_uri === 'string' ? { redirect_uri: payload.redirect_uri } : {}),
    }),
  })
  const body = (await res.json().catch(() => ({ error: 'bad_gateway' }))) as {
    access_token?: string
    scope?: string
    token_type?: string
    error?: string
    error_description?: string
  }
  if (!res.ok || body.error || !body.access_token) {
    return json({ error: body.error ?? 'exchange_failed', error_description: body.error_description }, 400)
  }
  return json({ access_token: body.access_token, scope: body.scope, token_type: body.token_type })
}
