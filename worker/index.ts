import { onRequestGet as getLogs } from '../functions/api/logs'
import { onRequestGet as getTarball } from '../functions/api/tarball'
import { onRequestGet, onRequestPost } from '../functions/api/oauth'

interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> }
  GITHUB_CLIENT_ID?: string
  GITHUB_CLIENT_SECRET?: string
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/api/oauth') {
      if (request.method === 'GET') return onRequestGet({ request, env })
      if (request.method === 'POST') return onRequestPost({ request, env })
      return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, POST' } })
    }
    if (url.pathname === '/api/logs') {
      if (request.method === 'GET') return getLogs({ request })
      return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET' } })
    }
    if (url.pathname === '/api/tarball') {
      if (request.method === 'GET') return getTarball({ request })
      return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET' } })
    }
    return env.ASSETS.fetch(request)
  },
}
