interface Context {
  request: Request
}

const REPO = /^[\w.-]+\/[\w.-]+$/
const JOB = /^\d{1,20}$/

const text = (body: string | ReadableStream | null, status: number, type = 'text/plain; charset=utf-8') =>
  new Response(body, { status, headers: { 'Content-Type': type, 'Cache-Control': 'private, no-store' } })

export const onRequestGet = async ({ request }: Context) => {
  const url = new URL(request.url)
  const repo = url.searchParams.get('repo') ?? ''
  const job = url.searchParams.get('job') ?? ''
  const auth = request.headers.get('Authorization')
  if (!REPO.test(repo) || !JOB.test(job)) return text('invalid_request', 400)
  if (!auth) return text('unauthorized', 401)
  const res = await fetch(`https://api.github.com/repos/${repo}/actions/jobs/${job}/logs`, {
    headers: {
      Authorization: auth,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'pocket-review',
    },
    redirect: 'manual',
  })
  const location = res.headers.get('Location')
  if (res.status >= 300 && res.status < 400 && location) {
    const log = await fetch(location, { headers: { 'User-Agent': 'pocket-review' } })
    if (!log.ok) return text(`logs_unavailable ${log.status}`, 502)
    return text(log.body, 200)
  }
  if (res.ok) return text(res.body, 200)
  return text(await res.text(), res.status, res.headers.get('Content-Type') ?? 'text/plain')
}
