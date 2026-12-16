import { useInfiniteQuery, useQueries, useQuery } from '@tanstack/react-query'
import { rest } from '../../api/client'
import type { Job } from '../../api/checks'
import type { WorkflowRun } from '../ci/api'

export interface RepoRef {
  owner: string
  repo: string
}

export interface Repo {
  full_name: string
  default_branch: string
  private: boolean
  pushed_at: string
  owner: { login: string; avatar_url: string }
  name: string
  html_url: string
}

export interface Workflow {
  id: number
  name: string
  path: string
  state: string
  html_url: string
}

export interface Run extends WorkflowRun {
  display_title: string
  actor: { login: string; avatar_url: string } | null
  triggering_actor?: { login: string; avatar_url: string } | null
  head_commit: { message: string; author?: { name: string } } | null
  pull_requests: { number: number }[]
  head_repository?: { owner: { login: string } } | null
}

export interface RunFilters {
  workflow?: number
  branch?: string
  status?: 'failure' | 'in_progress' | 'success'
  actor?: string
  event?: string
}

export function repoKey(r: RepoRef, ...rest: (string | number)[]) {
  return ['repo', r.owner, r.repo, ...rest] as const
}

const base = (r: RepoRef) => `/repos/${r.owner}/${r.repo}`

export function useRepo(r: RepoRef) {
  return useQuery({
    queryKey: repoKey(r, 'info'),
    staleTime: 10 * 60_000,
    queryFn: () => rest<Repo>(base(r)),
  })
}

export function useWorkflows(r: RepoRef) {
  return useQuery({
    queryKey: repoKey(r, 'workflows'),
    staleTime: 10 * 60_000,
    queryFn: async () => (await rest<{ workflows: Workflow[] }>(`${base(r)}/actions/workflows?per_page=100`)).workflows,
  })
}

const PAGE = 30
const live = (s: string) => s !== 'completed'

function runsPath(r: RepoRef, f: RunFilters, page: number) {
  const q = new URLSearchParams({ per_page: String(PAGE), page: String(page) })
  if (f.branch) q.set('branch', f.branch)
  if (f.status) q.set('status', f.status)
  if (f.actor) q.set('actor', f.actor)
  if (f.event) q.set('event', f.event)
  return f.workflow ? `${base(r)}/actions/workflows/${f.workflow}/runs?${q}` : `${base(r)}/actions/runs?${q}`
}

export function useRuns(r: RepoRef, f: RunFilters) {
  return useInfiniteQuery({
    queryKey: repoKey(r, 'runs', JSON.stringify(f)),
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const res = await rest<{ total_count: number; workflow_runs: Run[] }>(runsPath(r, f, pageParam))
      return { page: pageParam, total: res.total_count, runs: res.workflow_runs }
    },
    getNextPageParam: (last) => (last.page * PAGE < last.total && last.runs.length === PAGE ? last.page + 1 : undefined),
    refetchInterval: (q) => (q.state.data?.pages[0]?.runs.some((x) => live(x.status)) ? 8000 : 30_000),
  })
}

export function useHealth(r: RepoRef, workflows: Workflow[], branch: string | undefined) {
  const results = useQueries({
    queries: workflows.map((w) => ({
      queryKey: repoKey(r, 'health', w.id, branch ?? ''),
      enabled: !!branch,
      staleTime: 60_000,
      refetchInterval: 60_000,
      queryFn: async () =>
        (
          await rest<{ workflow_runs: Run[] }>(
            `${base(r)}/actions/workflows/${w.id}/runs?branch=${encodeURIComponent(branch!)}&exclude_pull_requests=true&per_page=20`,
          )
        ).workflow_runs,
    })),
  })
  return workflows.map((w, i) => ({ workflow: w, runs: results[i]?.data, loading: results[i]?.isPending ?? true }))
}

export function useRun(r: RepoRef, id: number) {
  return useQuery({
    queryKey: repoKey(r, 'run', id),
    queryFn: () => rest<Run>(`${base(r)}/actions/runs/${id}`),
    refetchInterval: (q) => (q.state.data && live(q.state.data.status) ? 5000 : false),
  })
}

export function useRunJobs(r: RepoRef, run: Run | undefined, enabled = true) {
  return useQuery({
    queryKey: repoKey(r, 'run-jobs', run?.id ?? 0, run?.run_attempt ?? 0, run?.status ?? ''),
    enabled: !!run && enabled,
    staleTime: run && !live(run.status) ? Infinity : 0,
    refetchInterval: run && live(run.status) ? 5000 : false,
    queryFn: async () => (await rest<{ jobs: Job[] }>(`${base(r)}/actions/runs/${run!.id}/jobs?per_page=100`)).jobs,
  })
}

export function useMyRepos() {
  return useQuery({
    queryKey: ['my-repos'],
    staleTime: 10 * 60_000,
    queryFn: () => rest<Repo[]>(`/user/repos?sort=pushed&per_page=40&affiliation=owner,collaborator,organization_member`),
  })
}

export function cancelRun(r: RepoRef, id: number) {
  return rest<void>(`${base(r)}/actions/runs/${id}/cancel`, { method: 'POST' })
}

export function rerunRun(r: RepoRef, id: number, failedOnly: boolean) {
  return rest<void>(`${base(r)}/actions/runs/${id}/${failedOnly ? 'rerun-failed-jobs' : 'rerun'}`, { method: 'POST' })
}

const RECENT_KEY = 'pocket-review.actions-recent'

export function recentRepos(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
  } catch {
    return []
  }
}

export function rememberRepo(full: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([full, ...recentRepos().filter((x) => x !== full)].slice(0, 8)))
  } catch {
    void 0
  }
}

export function useBranchPull(r: RepoRef, run: Run | undefined) {
  const head = run && !run.pull_requests.length && run.event.startsWith('pull_request') ? `${run.head_repository?.owner.login ?? r.owner}:${run.head_branch}` : undefined
  return useQuery({
    queryKey: repoKey(r, 'branch-pull', head ?? ''),
    enabled: !!head,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const list = await rest<{ number: number; head: { sha: string } }[]>(`${base(r)}/pulls?state=all&per_page=10&head=${encodeURIComponent(head!)}`)
      return list.find((p) => p.head.sha === run!.head_sha)?.number ?? list[0]?.number ?? 0
    },
  })
}
