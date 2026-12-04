import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { GitHubError, rest } from '../../api/client'
import type { PullFile, PullRequest } from '../../api/types'

export interface FileSource {
  repo: string
  fallbackRepo: string
  sha: string
  path: string
}

export interface FileContent {
  text: string
  lines: string[]
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

async function fetchRaw(repo: string, sha: string, path: string): Promise<string> {
  return rest<string>(`/repos/${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(sha)}`, {
    accept: 'application/vnd.github.raw',
    text: true,
  })
}

async function fetchContent(src: FileSource): Promise<FileContent> {
  let raw: string
  try {
    raw = await fetchRaw(src.repo, src.sha, src.path)
  } catch (e) {
    if (src.repo === src.fallbackRepo || !(e instanceof GitHubError) || (e.status !== 404 && e.status !== 403)) throw e
    raw = await fetchRaw(src.fallbackRepo, src.sha, src.path)
  }
  const text = raw.includes('\r') ? raw.replace(/\r\n?/g, '\n') : raw
  return { text, lines: text.split('\n') }
}

function contentKey(src: FileSource) {
  const [owner, repo] = src.repo.split('/')
  return ['blob', owner, repo, src.sha, src.path]
}

export function contentOptions(src: FileSource) {
  return {
    queryKey: contentKey(src),
    queryFn: () => fetchContent(src),
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: 1,
  }
}

export function fileSources(pr: PullRequest, file: PullFile): { head: FileSource | null; base: FileSource | null } {
  const baseRepo = pr.base.repo.full_name
  const headRepo = pr.head.repo?.full_name ?? baseRepo
  return {
    head: file.status === 'removed' ? null : { repo: headRepo, fallbackRepo: baseRepo, sha: pr.head.sha, path: file.filename },
    base:
      file.status === 'added'
        ? null
        : { repo: baseRepo, fallbackRepo: baseRepo, sha: pr.base.sha, path: file.previous_filename ?? file.filename },
  }
}

export function fetchFileContent(qc: QueryClient, src: FileSource) {
  return qc.fetchQuery(contentOptions(src))
}

export function useFileContent(src: FileSource | null, enabled = true) {
  return useQuery({
    ...contentOptions(src ?? { repo: '_/_', fallbackRepo: '_/_', sha: '', path: '' }),
    enabled: enabled && !!src,
  })
}

export function prefetchFileContent(qc: QueryClient, pr: PullRequest, file: PullFile | undefined) {
  if (!file?.patch) return
  const { head, base } = fileSources(pr, file)
  if (head) void qc.prefetchQuery(contentOptions(head))
  if (base && file.deletions > 0) void qc.prefetchQuery(contentOptions(base))
}

export function usePrefetchFileContent(pr: PullRequest, file: PullFile | undefined) {
  const qc = useQueryClient()
  useEffect(() => {
    const t = window.setTimeout(() => prefetchFileContent(qc, pr, file), 600)
    return () => window.clearTimeout(t)
  }, [qc, pr, file])
}
