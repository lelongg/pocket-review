import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { graphql, restAll } from '../../api/client'
import type { PrRef, PullFile, PullRequest, ReviewComment } from '../../api/types'
import { submit } from '../../offline/outbox'
import type { Side } from '../../review/store'

export type ViewedState = 'VIEWED' | 'UNVIEWED' | 'DISMISSED'
export type ViewedMap = Record<string, ViewedState>

const key = (ref: PrRef, ...rest: string[]) => ['pull', ref.owner, ref.repo, ref.number, ...rest]

export function filesQuery(ref: PrRef) {
  return { queryKey: key(ref, 'files'), queryFn: () => restAll<PullFile>(`/repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/files`, 30) }
}

export function useFiles(ref: PrRef) {
  return useQuery(filesQuery(ref))
}

export function reviewCommentsQuery(ref: PrRef) {
  return {
    queryKey: key(ref, 'review-comments'),
    queryFn: () => restAll<ReviewComment>(`/repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/comments`),
  }
}

export function useReviewComments(ref: PrRef) {
  return useQuery(reviewCommentsQuery(ref))
}

const VIEWED_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      files(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { path viewerViewedState }
      }
    }
  }
}`

interface ViewedPage {
  repository: {
    pullRequest: {
      files: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null }
        nodes: { path: string; viewerViewedState: ViewedState }[]
      } | null
    } | null
  } | null
}

async function fetchViewed(ref: PrRef): Promise<ViewedMap> {
  const map: ViewedMap = {}
  let after: string | null = null
  for (let i = 0; i < 40; i++) {
    const data: ViewedPage = await graphql<ViewedPage>(VIEWED_QUERY, { owner: ref.owner, repo: ref.repo, number: ref.number, after })
    const files = data.repository?.pullRequest?.files
    if (!files) break
    for (const n of files.nodes) map[n.path] = n.viewerViewedState
    if (!files.pageInfo.hasNextPage) break
    after = files.pageInfo.endCursor
  }
  return map
}

export function viewedQuery(ref: PrRef) {
  return { queryKey: key(ref, 'viewed'), queryFn: () => fetchViewed(ref), staleTime: 60_000 }
}

export function useViewedStates(ref: PrRef) {
  return useQuery(viewedQuery(ref))
}

const MARK = `mutation($id: ID!, $path: String!) { markFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId } }`
const UNMARK = `mutation($id: ID!, $path: String!) { unmarkFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId } }`

export function useSetViewed(ref: PrRef, pr: PullRequest) {
  const qc = useQueryClient()
  const k = key(ref, 'viewed')
  return useMutation({
    mutationFn: ({ path, viewed }: { path: string; viewed: boolean }) =>
      graphql(viewed ? MARK : UNMARK, { id: pr.node_id, path }),
    onMutate: async ({ path, viewed }) => {
      await qc.cancelQueries({ queryKey: k })
      const prev = qc.getQueryData<ViewedMap>(k)
      qc.setQueryData<ViewedMap>(k, (m) => ({ ...m, [path]: viewed ? 'VIEWED' : 'UNVIEWED' }))
      return { prev }
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(k, ctx.prev)
    },
  })
}

export interface NewComment {
  body: string
  path: string
  line: number
  side: Side
  startLine?: number
  startSide?: Side
}

export function usePostComment(ref: PrRef, pr: PullRequest) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (c: NewComment) =>
      submit<ReviewComment>({
        kind: 'review-comment',
        ref,
        path: `/repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/comments`,
        body: {
          body: c.body,
          commit_id: pr.head.sha,
          path: c.path,
          line: c.line,
          side: c.side,
          ...(c.startLine !== undefined ? { start_line: c.startLine, start_side: c.startSide ?? c.side } : {}),
        },
        text: c.body,
        restore: { comments: [{ path: c.path, line: c.line, side: c.side, startLine: c.startLine, startSide: c.startSide, body: c.body }] },
      }),
    onSuccess: (res) => {
      if (!res.queued) return qc.invalidateQueries({ queryKey: key(ref, 'review-comments') })
    },
  })
}

export function useReply(ref: PrRef) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: string }) =>
      submit<ReviewComment>({
        kind: 'reply',
        ref,
        path: `/repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/comments/${id}/replies`,
        body: { body },
        text: body,
      }),
    onSuccess: (res) => {
      if (!res.queued) return qc.invalidateQueries({ queryKey: key(ref, 'review-comments') })
    },
  })
}
