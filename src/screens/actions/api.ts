import { useEffect, useReducer, useRef, useState } from 'react'
import { useInfiniteQuery, useQueries, useQuery } from '@tanstack/react-query'
import { get as idbGet, set as idbSet } from 'idb-keyval'
import { GitHubError, rest } from '../../api/client'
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
  pull_requests: { number: number; base?: { ref: string } }[]
  head_repository?: { owner: { login: string } } | null
}

export interface RunFilters {
  workflow?: number
  branch?: string
  status?: 'failure' | 'in_progress' | 'success'
  actor?: string
  event?: string
  sha?: string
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
  if (f.sha) q.set('head_sha', f.sha)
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

export function useJobsOfRuns(r: RepoRef, runs: Run[]) {
  const results = useQueries({
    queries: runs.map((run) => ({
      queryKey: repoKey(r, 'run-jobs', run.id, run.run_attempt, run.status),
      staleTime: live(run.status) ? 0 : Infinity,
      refetchInterval: live(run.status) ? 15_000 : (false as const),
      queryFn: async () => (await rest<{ jobs: Job[] }>(`${base(r)}/actions/runs/${run.id}/jobs?per_page=100`)).jobs,
    })),
  })
  const map = new Map(runs.map((run, i) => [run.id, results[i]?.data]))
  return (run: Run) => map.get(run.id)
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

const WINDOW_PAGES = 10

export function useRecentRuns(r: RepoRef, hours: number) {
  return useQuery({
    queryKey: repoKey(r, 'recent-runs', hours),
    queryFn: async () => {
      const since = new Date(Date.now() - hours * 3600_000).toISOString().replace(/\.\d+Z$/, 'Z')
      const runs: Run[] = []
      let total = 0
      for (let page = 1; page <= WINDOW_PAGES; page++) {
        const res = await rest<{ total_count: number; workflow_runs: Run[] }>(`${base(r)}/actions/runs?per_page=100&page=${page}&created=${encodeURIComponent(`>=${since}`)}`)
        total = res.total_count
        runs.push(...res.workflow_runs)
        if (res.workflow_runs.length < 100) break
      }
      return { runs, total, since: +new Date(since) }
    },
    refetchInterval: (q) => (q.state.data?.runs.some((x) => live(x.status)) ? 6000 : 30_000),
  })
}

const memory = new Map<string, Job[]>()
const jobsKey = (owner: string, repo: string, run: Run) => `${owner}/${repo}:${run.id}:${run.run_attempt}`
const WORKERS = 4

function slim(j: Job): Job {
  return {
    id: j.id,
    run_id: j.run_id,
    run_attempt: j.run_attempt,
    name: j.name,
    status: j.status,
    conclusion: j.conclusion,
    html_url: j.html_url,
    created_at: j.created_at,
    started_at: j.started_at,
    completed_at: j.completed_at,
    runner_name: j.runner_name,
    runner_group_name: j.runner_group_name,
    labels: j.labels,
  }
}

async function allJobs(r: RepoRef, run: Run): Promise<Job[]> {
  const jobs: Job[] = []
  for (let page = 1; ; page++) {
    const res = await rest<{ total_count: number; jobs: Job[] }>(`${base(r)}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100&page=${page}`)
    jobs.push(...res.jobs.map(slim))
    if (res.jobs.length < 100 || jobs.length >= res.total_count) return jobs
  }
}

const quotaHit = (e: unknown) => e instanceof GitHubError && (e.status === 403 || e.status === 429) && /rate limit/i.test(e.message) && !/secondary/i.test(e.message)
const throttled = (e: unknown) => e instanceof GitHubError && (e.status === 403 || e.status === 429) && /secondary/i.test(e.message)

export interface JobsProgress {
  jobsOf: (run: Run) => Job[] | undefined
  loaded: number
  total: number
  quotaReset: number | null
  failed: number
}

export function useWindowJobs(r: RepoRef, runs: Run[]): JobsProgress {
  const [, bump] = useReducer((x: number) => x + 1, 0)
  const [quotaReset, setQuotaReset] = useState<number | null>(null)
  const [failed, setFailed] = useState(0)
  const [resume, setResume] = useState(0)
  const { owner, repo } = r
  const keyOf = (run: Run) => jobsKey(owner, repo, run)
  const signature = runs.map((run) => `${run.id}:${run.run_attempt}:${run.status}:${run.updated_at}`).join(',')
  const runsRef = useRef(runs)
  useEffect(() => {
    runsRef.current = runs
  })

  useEffect(() => {
    let stopped = false
    const target = { owner, repo }
    const key0 = (run: Run) => jobsKey(owner, repo, run)
    const todo = runsRef.current.filter((run) => run.status !== 'completed' || !memory.get(key0(run))?.every((j) => j.status === 'completed'))
    let next = 0
    let changed = 0
    const flush = () => {
      if (changed) bump()
      changed = 0
    }
    const timer = setInterval(flush, 400)
    async function worker() {
      while (!stopped && next < todo.length) {
        const run = todo[next++]
        const key = key0(run)
        try {
          if (run.status === 'completed') {
            const cached = await idbGet<Job[]>(`jobs:${key}`).catch(() => undefined)
            if (cached) {
              memory.set(key, cached)
              changed++
              continue
            }
          }
          const jobs = await allJobs(target, run)
          memory.set(key, jobs)
          changed++
          if (run.status === 'completed' && jobs.every((j) => j.status === 'completed')) idbSet(`jobs:${key}`, jobs).catch(() => undefined)
        } catch (e) {
          if (quotaHit(e)) {
            stopped = true
            const limits = await rest<{ resources: { core: { reset: number } } }>('/rate_limit').catch(() => null)
            const at = limits ? limits.resources.core.reset * 1000 : Date.now() + 3600_000
            setQuotaReset(at)
            setTimeout(() => {
              setQuotaReset(null)
              setResume((n) => n + 1)
            }, Math.max(0, at - Date.now()) + 5000)
            return
          }
          if (throttled(e)) {
            todo.push(run)
            await new Promise((ok) => setTimeout(ok, 60_000))
            continue
          }
          setFailed((n) => n + 1)
        }
      }
    }
    Promise.all(Array.from({ length: WORKERS }, worker)).then(flush)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [owner, repo, signature, resume])

  return {
    jobsOf: (run) => memory.get(keyOf(run)),
    loaded: runs.filter((run) => memory.has(keyOf(run))).length,
    total: runs.length,
    quotaReset,
    failed,
  }
}

export function useWorkflowFiles(r: RepoRef, files: { path: string; ref: string }[]) {
  const results = useQueries({
    queries: files.map((f) => ({
      queryKey: repoKey(r, 'workflow-file', f.path, f.ref),
      staleTime: /^[0-9a-f]{40}$/.test(f.ref) ? Infinity : 5 * 60_000,
      retry: false,
      queryFn: async () => {
        const content = await rest<string>(`${base(r)}/contents/${f.path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(f.ref)}`, {
          accept: 'application/vnd.github.raw+json',
          text: true,
        })
        const { parseSpec } = await import('./scheduling')
        return parseSpec(f.path, content)
      },
    })),
  })
  const map = new Map(files.map((f, i) => [`${f.path}@${f.ref}`, results[i]]))
  return {
    fileOf: (path: string, ref: string) => map.get(`${path}@${ref}`)?.data,
    failed: (path: string, ref: string) => !!map.get(`${path}@${ref}`)?.isError,
  }
}

export interface Runner {
  id: number
  name: string
  status: string
  busy: boolean
  labels: { name: string }[]
}

export function useRunners(r: RepoRef) {
  return useQuery({
    queryKey: repoKey(r, 'runners'),
    retry: false,
    staleTime: 30_000,
    refetchInterval: 30_000,
    queryFn: async () => (await rest<{ runners: Runner[] }>(`${base(r)}/actions/runners?per_page=100`)).runners,
  })
}
