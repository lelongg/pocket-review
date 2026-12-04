interface Context {
  request: Request
}

const REPO = /^[\w.-]+\/[\w.-]+$/
const SHA = /^[0-9a-f]{40}$/

const text = (body: string, status: number) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' } })

export const onRequestGet = async ({ request }: Context) => {
  const url = new URL(request.url)
  const repo = url.searchParams.get('repo') ?? ''
  const sha = url.searchParams.get('sha') ?? ''
  if (!REPO.test(repo) || !SHA.test(sha)) return text('invalid_request', 400)
  const auth = request.headers.get('Authorization')
  const res = await fetch(`https://api.github.com/repos/${repo}/tarball/${sha}`, {
    headers: {
      ...(auth ? { Authorization: auth } : {}),
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'pocket-review',
    },
    redirect: 'manual',
  })
  const location = res.headers.get('Location')
  const archive = res.status >= 300 && res.status < 400 && location ? await fetch(location, { headers: { 'User-Agent': 'pocket-review' } }) : res
  if (!archive.ok || !archive.body) return text(`tarball_unavailable ${archive.status}`, archive.status === 404 ? 404 : 502)
  return new Response(archive.body, {
    status: 200,
    headers: { 'Content-Type': 'application/gzip', 'Cache-Control': `private, max-age=${60 * 60 * 24 * 7}, immutable` },
  })
}
