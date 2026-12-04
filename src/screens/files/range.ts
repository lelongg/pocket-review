import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { structuredPatch } from 'diff'
import { useMemo } from 'react'
import { rest } from '../../api/client'
import { useReviews, type Commit } from '../../api/pull'
import type { PrRef, PullFile, PullRequest } from '../../api/types'
import { useViewer } from '../../api/viewer'
import { fetchFileContent } from './content'

export type RangeSpec = { kind: 'all' } | { kind: 'review' } | { kind: 'commits'; base: string; head: string }

export interface Span {
  base: string
  head: string
}

export interface LastReview {
  sha: string
  at: string
}

export interface RangeFiles {
  files: PullFile[]
  rewritten: boolean
  aheadBy: number
}

const SHA = /^[0-9a-f]{7,40}$/i

export function parseRange(v: string | null): RangeSpec {
  if (v === 'review') return { kind: 'review' }
  const m = v?.split('..')
  if (m && m.length === 2 && SHA.test(m[0]) && SHA.test(m[1])) return { kind: 'commits', base: m[0], head: m[1] }
  return { kind: 'all' }
}

export function formatRange(spec: RangeSpec): string | null {
  if (spec.kind === 'review') return 'review'
  if (spec.kind === 'commits') return `${spec.base}..${spec.head}`
  return null
}

export function useLastReview(ref: PrRef): LastReview | null | undefined {
  const viewer = useViewer()
  const reviews = useReviews(ref)
  return useMemo(() => {
    if (!viewer.data || !reviews.data) return undefined
    let last: LastReview | null = null
    for (const r of reviews.data) {
      if (r.user?.login !== viewer.data.login || r.state === 'PENDING' || !r.commit_id || !r.submitted_at) continue
      if (!last || r.submitted_at > last.at) last = { sha: r.commit_id, at: r.submitted_at }
    }
    return last
  }, [viewer.data, reviews.data])
}

export function commitIndex(commits: Commit[], sha: string): number {
  return commits.findIndex((c) => c.sha === sha || c.sha.startsWith(sha))
}

export function commitsSince(commits: Commit[], review: LastReview): { count: number; rewritten: boolean } {
  const i = commitIndex(commits, review.sha)
  if (i >= 0) return { count: commits.length - 1 - i, rewritten: false }
  const count = commits.filter((c) => (c.commit.committer?.date ?? c.commit.author?.date ?? '') > review.at).length
  return { count, rewritten: true }
}

export function spanOf(commits: Commit[], from: number, to: number): Span | null {
  const lo = Math.min(from, to)
  const hi = Math.max(from, to)
  const parent = commits[lo]?.parents?.[0]?.sha
  const head = commits[hi]?.sha
  return parent && head ? { base: parent, head } : null
}

export function useResolvedSpan(ref: PrRef, pr: PullRequest, spec: RangeSpec): { span: Span | null; pending: boolean } {
  const last = useLastReview(ref)
  if (spec.kind === 'commits') return { span: spec, pending: false }
  if (spec.kind === 'review') {
    if (last === undefined) return { span: null, pending: true }
    if (last) return { span: { base: last.sha, head: pr.head.sha }, pending: false }
  }
  return { span: null, pending: false }
}

interface CompareResponse {
  status: 'ahead' | 'behind' | 'diverged' | 'identical'
  ahead_by: number
  files?: PullFile[]
}

interface TreeResponse {
  truncated: boolean
  tree: { path: string; type: string; sha: string }[]
}

function inPr(prFiles: PullFile[]) {
  const paths = new Set<string>()
  for (const f of prFiles) {
    paths.add(f.filename)
    if (f.previous_filename) paths.add(f.previous_filename)
  }
  return (f: PullFile) => paths.has(f.filename) || (!!f.previous_filename && paths.has(f.previous_filename))
}

const MAX_LINES = 20_000

function toPatch(oldText: string, newText: string): { patch?: string; additions: number; deletions: number } {
  if (oldText.includes('\0') || newText.includes('\0')) return { additions: 0, deletions: 0 }
  const { hunks } = structuredPatch('a', 'b', oldText, newText, '', '', { context: 3 })
  let additions = 0
  let deletions = 0
  const out: string[] = []
  for (const h of hunks) {
    const os = h.oldLines === 0 ? h.oldStart - 1 : h.oldStart
    const ns = h.newLines === 0 ? h.newStart - 1 : h.newStart
    out.push(`@@ -${os},${h.oldLines} +${ns},${h.newLines} @@`)
    for (const l of h.lines) {
      if (l[0] === '+') additions++
      else if (l[0] === '-') deletions++
      out.push(l)
    }
  }
  const tooBig = oldText.split('\n').length > MAX_LINES || newText.split('\n').length > MAX_LINES
  return { patch: tooBig || !out.length ? undefined : out.join('\n'), additions, deletions }
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker))
  return out
}

async function rewrittenFiles(qc: QueryClient, pr: PullRequest, prFiles: PullFile[], span: Span): Promise<PullFile[]> {
  const baseRepo = pr.base.repo.full_name
  const headRepo = pr.head.repo?.full_name ?? baseRepo
  const tree = await rest<TreeResponse>(`/repos/${baseRepo}/git/trees/${span.base}?recursive=1`)
  const old = new Map(tree.tree.filter((t) => t.type === 'blob').map((t) => [t.path, t.sha]))

  const candidates = prFiles.flatMap((f) => {
    const oldPath = old.has(f.filename)
      ? f.filename
      : f.previous_filename && old.has(f.previous_filename)
        ? f.previous_filename
        : tree.truncated
          ? f.previous_filename ?? f.filename
          : null
    if (f.status === 'removed') return oldPath ? [{ f, oldPath }] : []
    if (oldPath && old.get(oldPath) === f.sha) return []
    return [{ f, oldPath }]
  })

  const results = await pool(candidates, 6, async ({ f, oldPath }) => {
    const read = (repo: string, sha: string, path: string) =>
      fetchFileContent(qc, { repo, fallbackRepo: baseRepo, sha, path }).then(
        (c) => c.text,
        () => null,
      )
    const [before, after] = await Promise.all([
      oldPath ? read(baseRepo, span.base, oldPath) : Promise.resolve(null),
      f.status === 'removed' ? Promise.resolve(null) : read(headRepo, span.head, f.filename),
    ])
    if (before === null && after === null) return null
    if (before === after) return null
    const { patch, additions, deletions } = toPatch(before ?? '', after ?? '')
    const status: PullFile['status'] =
      after === null ? 'removed' : before === null ? 'added' : oldPath && oldPath !== f.filename ? 'renamed' : 'modified'
    const file: PullFile = {
      sha: f.sha,
      filename: f.filename,
      status,
      additions,
      deletions,
      changes: additions + deletions,
      patch,
      ...(status === 'renamed' && oldPath ? { previous_filename: oldPath } : {}),
    }
    return file
  })
  return results.filter((f): f is PullFile => !!f)
}

export function useRangeFiles(ref: PrRef, pr: PullRequest, prFiles: PullFile[] | undefined, span: Span | null, onlyPrFiles: boolean) {
  const qc = useQueryClient()
  return useQuery({
    queryKey: ['pull', ref.owner, ref.repo, ref.number, 'range', span?.base ?? '', span?.head ?? '', onlyPrFiles],
    enabled: !!span && !!prFiles,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<RangeFiles> => {
      const s = span!
      const files = prFiles!
      if (s.base === s.head) return { files: [], rewritten: false, aheadBy: 0 }
      const cmp = await rest<CompareResponse>(`/repos/${pr.base.repo.full_name}/compare/${s.base}...${s.head}`)
      if (cmp.status === 'identical') return { files: [], rewritten: false, aheadBy: 0 }
      if (cmp.status === 'ahead') {
        const all = cmp.files ?? []
        return { files: onlyPrFiles ? all.filter(inPr(files)) : all, rewritten: false, aheadBy: cmp.ahead_by }
      }
      return { files: await rewrittenFiles(qc, pr, files, s), rewritten: true, aheadBy: cmp.ahead_by }
    },
  })
}
