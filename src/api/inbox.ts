import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { graphql } from './client'

export type SectionId = 'review' | 'mine' | 'involved' | 'recent'

export const SECTIONS: { id: SectionId; label: string; query: string; badge: boolean }[] = [
  { id: 'review', label: 'To review', query: 'is:open is:pr review-requested:@me archived:false sort:updated-desc', badge: true },
  { id: 'mine', label: 'Mine', query: 'is:open is:pr author:@me archived:false sort:updated-desc', badge: true },
  { id: 'involved', label: 'Involved', query: 'is:open is:pr involves:@me archived:false -author:@me sort:updated-desc', badge: true },
  { id: 'recent', label: 'Recent', query: 'is:pr involves:@me sort:updated-desc', badge: false },
]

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

const QUERY = `query Inbox(${SECTIONS.map((s) => `$${s.id}: String!`).join(', ')}) {
${SECTIONS.map((s) => `  ${s.id}: search(query: $${s.id}, type: ISSUE, first: 40) {${FIELDS}\n  }`).join('\n')}
}`

export type InboxData = Record<SectionId, { count: number; pulls: InboxPull[] }>

export function useInbox(extra = '', sort = 'sort:updated-desc') {
  return useQuery({
    queryKey: extra || sort !== 'sort:updated-desc' ? ['inbox', extra, sort] : ['inbox'],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const vars = Object.fromEntries(
        SECTIONS.map((s) => [s.id, `${s.query.replace(/sort:\S+/, sort)}${extra ? ` ${extra}` : ''}`]),
      )
      const data = await graphql<Record<SectionId, SearchResult>>(QUERY, vars)
      const out = {} as InboxData
      for (const s of SECTIONS) {
        const r = data[s.id]
        out[s.id] = {
          count: r.issueCount,
          pulls: r.nodes.filter((n): n is InboxPull => 'number' in n),
        }
      }
      return out
    },
    refetchOnWindowFocus: true,
    refetchInterval: 5 * 60_000,
  })
}

const SEARCH_ONE = `query View($q: String!) {
  search(query: $q, type: ISSUE, first: 60) {${FIELDS}
  }
}`

export function useSearchPulls(query: string | null) {
  return useQuery({
    queryKey: ['inbox-view', query],
    enabled: !!query,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const data = await graphql<{ search: SearchResult }>(SEARCH_ONE, { q: query })
      return { count: data.search.issueCount, pulls: data.search.nodes.filter((n): n is InboxPull => 'number' in n) }
    },
    refetchOnWindowFocus: true,
    refetchInterval: 5 * 60_000,
  })
}

export function sectionQuery(id: SectionId, extra: string, sort: string) {
  const s = SECTIONS.find((x) => x.id === id)!
  return `${s.query.replace(/sort:\S+/, sort)}${extra ? ` ${extra}` : ''}`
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
