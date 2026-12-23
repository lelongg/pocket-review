import { useQuery, type QueryClient } from '@tanstack/react-query'
import { graphql, rest, restAll } from './client'
import type { IssueComment, PrRef, PullRequest, Review, User } from './types'

export type FullPull = PullRequest & {
  merged_by?: User | null
  closed_at?: string | null
  requested_teams?: { name: string; slug: string }[]
  head: PullRequest['head'] & { label?: string; repo: { full_name: string; fork?: boolean } | null }
  base: PullRequest['base'] & { label?: string }
}

export interface RepoInfo {
  full_name: string
  allow_squash_merge?: boolean
  allow_merge_commit?: boolean
  allow_rebase_merge?: boolean
  delete_branch_on_merge?: boolean
  permissions?: { admin?: boolean; push?: boolean; maintain?: boolean }
}

export interface Commit {
  sha: string
  html_url: string
  commit: { message: string; author: { name: string; date: string } | null; committer: { date: string } | null }
  author: User | null
  parents?: { sha: string }[]
}

export type CheckState = 'success' | 'failure' | 'pending' | 'neutral' | 'skipped'

export interface CheckItem {
  id: string
  name: string
  state: CheckState
  description?: string | null
  url?: string | null
}

export interface ThreadComment {
  id: string
  databaseId: number
  body: string
  createdAt: string
  url: string
  diffHunk: string
  author: { login: string; avatarUrl: string } | null
}

export interface ReviewThread {
  id: string
  isResolved: boolean
  isOutdated: boolean
  path: string
  line: number | null
  originalLine: number | null
  startLine: number | null
  diffSide: 'LEFT' | 'RIGHT'
  viewerCanResolve: boolean
  viewerCanUnresolve: boolean
  viewerCanReply: boolean
  resolvedBy: { login: string } | null
  comments: { nodes: ThreadComment[] }
}

export function pullKey(ref: PrRef, ...rest: (string | number)[]) {
  return ['pull', ref.owner, ref.repo, ref.number, ...rest] as const
}

export function invalidatePull(qc: QueryClient, ref: PrRef) {
  return qc.invalidateQueries({ queryKey: pullKey(ref) })
}

function base(ref: PrRef) {
  return `/repos/${ref.owner}/${ref.repo}`
}

export function pullQuery(ref: PrRef) {
  return { queryKey: pullKey(ref), queryFn: () => rest<FullPull>(`${base(ref)}/pulls/${ref.number}`) }
}

export function usePull(ref: PrRef) {
  return useQuery({
    ...pullQuery(ref),
    enabled: ref.number > 0,
    refetchInterval: (q) => {
      const d = q.state.data
      if (d && d.state === 'open' && (d.mergeable === null || d.mergeable_state === 'unknown') && q.state.dataUpdateCount < 6) return 3000
      return false
    },
  })
}

export function useRepo(owner: string, repo: string, enabled = true) {
  return useQuery({
    queryKey: ['repo', owner, repo],
    queryFn: () => rest<RepoInfo>(`/repos/${owner}/${repo}`),
    staleTime: 10 * 60_000,
    enabled,
  })
}

export function reviewsQuery(ref: PrRef) {
  return { queryKey: pullKey(ref, 'review-list'), queryFn: () => restAll<Review>(`${base(ref)}/pulls/${ref.number}/reviews`, 3) }
}

export function useReviews(ref: PrRef) {
  return useQuery(reviewsQuery(ref))
}

export function commitsQuery(ref: PrRef) {
  return { queryKey: pullKey(ref, 'commit-list'), queryFn: () => restAll<Commit>(`${base(ref)}/pulls/${ref.number}/commits`, 3) }
}

export function useCommits(ref: PrRef) {
  return useQuery(commitsQuery(ref))
}

export function issueCommentsQuery(ref: PrRef) {
  return { queryKey: pullKey(ref, 'issue-comments'), queryFn: () => restAll<IssueComment>(`${base(ref)}/issues/${ref.number}/comments`, 5) }
}

export function useIssueComments(ref: PrRef) {
  return useQuery(issueCommentsQuery(ref))
}

interface RunsResponse {
  check_runs: {
    id: number
    name: string
    status: string
    conclusion: string | null
    details_url: string | null
    html_url: string | null
    output?: { title?: string | null }
    app?: { name?: string } | null
  }[]
}

interface StatusResponse {
  statuses: { id: number; context: string; state: string; description: string | null; target_url: string | null }[]
}

function runState(status: string, conclusion: string | null): CheckState {
  if (status !== 'completed') return 'pending'
  switch (conclusion) {
    case 'success':
      return 'success'
    case 'neutral':
      return 'neutral'
    case 'skipped':
      return 'skipped'
    case 'failure':
    case 'timed_out':
    case 'cancelled':
    case 'action_required':
    case 'startup_failure':
    case 'stale':
      return 'failure'
    default:
      return 'neutral'
  }
}

function statusState(s: string): CheckState {
  if (s === 'success') return 'success'
  if (s === 'pending') return 'pending'
  return 'failure'
}

export function useChecks(ref: PrRef, sha: string | undefined) {
  return useQuery({
    queryKey: pullKey(ref, 'checks', sha ?? ''),
    enabled: !!sha,
    refetchInterval: (q) => (q.state.data?.some((c) => c.state === 'pending') ? 20_000 : false),
    queryFn: async () => {
      const [runs, status] = await Promise.allSettled([
        rest<RunsResponse>(`${base(ref)}/commits/${sha}/check-runs?per_page=100`),
        rest<StatusResponse>(`${base(ref)}/commits/${sha}/status?per_page=100`),
      ])
      if (runs.status === 'rejected' && status.status === 'rejected') throw runs.reason
      const items: CheckItem[] = []
      if (runs.status === 'fulfilled') {
        const latest = new Map<string, RunsResponse['check_runs'][number]>()
        for (const r of runs.value.check_runs) if (!latest.has(r.name)) latest.set(r.name, r)
        for (const r of latest.values())
          items.push({
            id: `run-${r.id}`,
            name: r.name,
            state: runState(r.status, r.conclusion),
            description: r.output?.title ?? r.app?.name ?? null,
            url: r.details_url ?? r.html_url,
          })
      }
      if (status.status === 'fulfilled')
        for (const s of status.value.statuses)
          items.push({ id: `status-${s.id}`, name: s.context, state: statusState(s.state), description: s.description, url: s.target_url })
      const order: Record<CheckState, number> = { failure: 0, pending: 1, success: 2, neutral: 3, skipped: 4 }
      return items.sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name))
    },
  })
}

const THREADS_QUERY = `query Threads($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100) {
        nodes {
          id isResolved isOutdated path line originalLine startLine diffSide
          viewerCanResolve viewerCanUnresolve viewerCanReply
          resolvedBy { login }
          comments(first: 50) {
            nodes { id databaseId body createdAt url diffHunk author { login avatarUrl } }
          }
        }
      }
    }
  }
}`

export function reviewThreadsQuery(ref: PrRef) {
  return {
    queryKey: pullKey(ref, 'review-threads'),
    queryFn: async () => {
      const data = await graphql<{ repository: { pullRequest: { reviewThreads: { nodes: ReviewThread[] } } | null } }>(
        THREADS_QUERY,
        { owner: ref.owner, repo: ref.repo, number: ref.number },
      )
      return data.repository.pullRequest?.reviewThreads.nodes ?? []
    },
  }
}

export function useReviewThreads(ref: PrRef) {
  return useQuery(reviewThreadsQuery(ref))
}

export function mergePull(ref: PrRef, body: { merge_method: string; commit_title?: string; commit_message?: string; sha: string }) {
  return rest<{ merged: boolean; message: string; sha: string }>(`${base(ref)}/pulls/${ref.number}/merge`, { method: 'PUT', body })
}

export function setPullState(ref: PrRef, state: 'open' | 'closed') {
  return rest<FullPull>(`${base(ref)}/pulls/${ref.number}`, { method: 'PATCH', body: { state } })
}

export function deleteBranch(fullName: string, branch: string) {
  return rest<void>(`/repos/${fullName}/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`, { method: 'DELETE' })
}

export function markReady(nodeId: string) {
  return graphql(
    `mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { id isDraft } } }`,
    { id: nodeId },
  )
}

export function convertToDraft(nodeId: string) {
  return graphql(
    `mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { id isDraft } } }`,
    { id: nodeId },
  )
}

export function addIssueComment(ref: PrRef, body: string) {
  return rest<IssueComment>(`${base(ref)}/issues/${ref.number}/comments`, { method: 'POST', body: { body } })
}

export function replyToThread(ref: PrRef, commentId: number, body: string) {
  return rest(`${base(ref)}/pulls/${ref.number}/comments/${commentId}/replies`, { method: 'POST', body: { body } })
}

export function setThreadResolved(threadId: string, resolved: boolean) {
  const name = resolved ? 'resolveReviewThread' : 'unresolveReviewThread'
  return graphql(`mutation($id: ID!) { ${name}(input: { threadId: $id }) { thread { id isResolved } } }`, { id: threadId })
}
