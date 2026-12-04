import { useInfiniteQuery, useQueries, type UseQueryResult } from '@tanstack/react-query'
import { graphql } from './client'

export type CheckState = 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED' | null
export interface CheckRollup {
  state: CheckState
  contexts?: {
    checkRunCount: number
    checkRunCountsByState: { state: string; count: number }[] | null
    statusContextCount: number
    statusContextCountsByState: { state: string; count: number }[] | null
  }
}

export type ReviewDecision = 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null

export interface InboxPull {
  id: string
  number: number
  title: string
  url: string
  isDraft: boolean
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  updatedAt: string
  baseRefName?: string
  headRefName?: string
  additions: number
  deletions: number
  totalCommentsCount: number | null
  reviewDecision: ReviewDecision
  repository: { nameWithOwner: string; isPrivate?: boolean }
  author: { login: string; avatarUrl: string } | null
  labels: { nodes: { name: string; color: string }[] } | null
  commits: { nodes: { commit: { statusCheckRollup: CheckRollup | null } }[] }
  viewerLatestReview: { state: string } | null
}

interface SearchResult {
  issueCount: number
  pageInfo: { hasNextPage: boolean; endCursor: string | null }
  nodes: (InboxPull | Record<string, never>)[]
}

const FIELDS = `
  issueCount
  pageInfo { hasNextPage endCursor }
  nodes {
    ... on PullRequest {
      id number title url isDraft state updatedAt additions deletions totalCommentsCount reviewDecision baseRefName headRefName
      repository { nameWithOwner isPrivate }
      author { login avatarUrl }
      labels(first: 4) { nodes { name color } }
      commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 1) { checkRunCount checkRunCountsByState { state count } statusContextCount statusContextCountsByState { state count } } } } } }
      viewerLatestReview { state }
    }
  }`

export interface InboxResult {
  count: number
  pulls: InboxPull[]
  next: string | null
}

function toResult(r: SearchResult): InboxResult {
  return { count: r.issueCount, pulls: r.nodes.filter((n): n is InboxPull => 'number' in n), next: r.pageInfo.hasNextPage ? r.pageInfo.endCursor : null }
}

const SEARCH = `query Inbox($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 40, after: $after) {${FIELDS}
  }
}`

const SEARCH_MORE = `query InboxMore($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 50, after: $after) {${FIELDS}
  }
}`

export function useMorePulls(query: string | null, after: string | null, on: boolean) {
  return useInfiniteQuery({
    queryKey: ['inbox', 'more', query, after],
    enabled: on && !!query && !!after,
    initialPageParam: after,
    getNextPageParam: (last: InboxResult) => last.next,
    queryFn: async ({ pageParam }) => toResult((await graphql<{ search: SearchResult }>(SEARCH_MORE, { q: query, after: pageParam })).search),
    staleTime: 60_000,
  })
}

export function useInbox(queries: { id: string; query: string | null }[]) {
  const results = useQueries({
    queries: queries.map((q) => ({
      queryKey: ['inbox', q.query],
      enabled: !!q.query,
      queryFn: async (): Promise<InboxResult> => {
        return toResult((await graphql<{ search: SearchResult }>(SEARCH, { q: q.query })).search)
      },
      refetchOnWindowFocus: true,
      refetchInterval: 5 * 60_000,
    })),
  })
  return Object.fromEntries(queries.map((q, i) => [q.id, results[i]])) as Record<string, UseQueryResult<InboxResult>>
}

export function parsePullUrl(input: string): { owner: string; repo: string; number: number } | null {
  const s = input.trim()
  const url = s.match(/github\.com\/([\w.-]+)\/([\w.-]+)\/pulls?\/(\d+)/i)
  if (url) return { owner: url[1], repo: url[2], number: Number(url[3]) }
  const short = s.match(/^([\w.-]+)\/([\w.-]+)#(\d+)$/)
  if (short) return { owner: short[1], repo: short[2], number: Number(short[3]) }
  const path = s.match(/^([\w.-]+)\/([\w.-]+)\/pulls?\/(\d+)/)
  if (path) return { owner: path[1], repo: path[2], number: Number(path[3]) }
  return null
}
