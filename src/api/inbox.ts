import { keepPreviousData, useQuery } from '@tanstack/react-query'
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
  repository: { nameWithOwner: string }
  author: { login: string; avatarUrl: string } | null
  labels: { nodes: { name: string; color: string }[] } | null
  commits: { nodes: { commit: { statusCheckRollup: CheckRollup | null } }[] }
  viewerLatestReview: { state: string } | null
}

interface SearchResult {
  issueCount: number
  nodes: (InboxPull | Record<string, never>)[]
}

const FIELDS = `
  issueCount
  nodes {
    ... on PullRequest {
      id number title url isDraft state updatedAt additions deletions totalCommentsCount reviewDecision baseRefName headRefName
      repository { nameWithOwner }
      author { login avatarUrl }
      labels(first: 4) { nodes { name color } }
      commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 1) { checkRunCount checkRunCountsByState { state count } statusContextCount statusContextCountsByState { state count } } } } } }
      viewerLatestReview { state }
    }
  }`

export interface InboxResult {
  count: number
  pulls: InboxPull[]
}

export type InboxData = Record<string, InboxResult>

export function useInbox(queries: { id: string; query: string }[]) {
  const key = queries.map((q) => [q.id, q.query])
  return useQuery({
    queryKey: ['inbox', key],
    enabled: queries.length > 0,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const vars = queries.map((_, i) => `$q${i}: String!`).join(', ')
      const body = queries.map((_, i) => `  q${i}: search(query: $q${i}, type: ISSUE, first: 40) {${FIELDS}\n  }`).join('\n')
      const data = await graphql<Record<string, SearchResult>>(`query Inbox(${vars}) {\n${body}\n}`, Object.fromEntries(queries.map((q, i) => [`q${i}`, q.query])))
      const out: InboxData = {}
      queries.forEach((q, i) => {
        const r = data[`q${i}`]
        out[q.id] = { count: r.issueCount, pulls: r.nodes.filter((n): n is InboxPull => 'number' in n) }
      })
      return out
    },
    refetchOnWindowFocus: true,
    refetchInterval: 5 * 60_000,
  })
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
