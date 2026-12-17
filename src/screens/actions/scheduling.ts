import { convertWorkflowTemplate, NoOperationTraceWriter, parseWorkflow } from '@actions/workflow-parser'
import { data, Evaluator, Lexer, Parser } from '@actions/expressions'
import { CronExpressionParser } from 'cron-parser'
import type { Job } from '../../api/checks'
import { median } from '../ci/analysis'
import type { RepoRef, Run } from './api'

export type Val = { lit: string } | { expr: string }

export interface Conc {
  group: Val
  cancel: boolean | Val
}

export interface JobSpec {
  id: string
  name: string
  concurrency?: Conc
  runsOn: string
  uses?: string
}

export interface Spec {
  events: Record<string, unknown>
  concurrency?: Conc
  jobs: JobSpec[]
  errors: string[]
}

type Token = { toJSON(): unknown } | undefined
type Json = { type?: number; expr?: string; map?: { Key: unknown; Value: unknown }[]; seq?: unknown[] }

function val(j: unknown): Val | undefined {
  if (typeof j === 'string' || typeof j === 'number' || typeof j === 'boolean') return { lit: String(j) }
  const o = j as Json | null
  if (o?.type === 3 && o.expr) return { expr: o.expr }
}

export function text(j: unknown): string {
  if (j === null || j === undefined) return ''
  if (typeof j !== 'object') return String(j)
  const o = j as Json
  if (o.type === 3) return `\${{ ${o.expr} }}`
  if (o.seq) return o.seq.map(text).join(', ')
  if (o.map) return o.map.map((p) => `${text(p.Key)}: ${text(p.Value)}`).join(', ')
  return ''
}

function conc(token: Token): Conc | undefined {
  if (!token) return
  const j = JSON.parse(JSON.stringify(token)) as Json
  if (j && typeof j === 'object' && j.type === 2 && j.map) {
    let group: Val | undefined
    let cancel: boolean | Val = false
    for (const p of j.map) {
      if (p.Key === 'group') group = val(p.Value)
      if (p.Key === 'cancel-in-progress') cancel = typeof p.Value === 'boolean' ? p.Value : (val(p.Value) ?? false)
    }
    return group && { group, cancel }
  }
  const group = val(j)
  return group && { group, cancel: false }
}

function localWorkflow(ref: string): string | undefined {
  const m = /^\.\/(\.github\/workflows\/[^@]+)$/.exec(ref)
  return m?.[1]
}

export function expandCalls(spec: Spec, calleeOf: (path: string) => Spec | undefined): Spec {
  return {
    ...spec,
    jobs: spec.jobs.flatMap((j) => {
      const callee = j.uses ? calleeOf(j.uses) : undefined
      if (!callee) return [j]
      return callee.jobs.map((c) => ({ ...c, id: `${j.id} / ${c.id}`, name: `${j.name} / ${c.name}` }))
    }),
  }
}

export async function parseSpec(name: string, content: string): Promise<Spec> {
  const parsed = parseWorkflow({ name, content }, new NoOperationTraceWriter())
  if (!parsed.value) return { events: {}, jobs: [], errors: parsed.context.errors.getErrors().map((e) => e.message) }
  const t = await convertWorkflowTemplate(parsed.context, parsed.value)
  return {
    events: JSON.parse(JSON.stringify(t.events ?? {})),
    concurrency: conc(t.concurrency),
    jobs: (t.jobs ?? []).map((j) => ({
      id: j.id.value,
      name: j.name ? text(JSON.parse(JSON.stringify(j.name))) : j.id.value,
      concurrency: conc(j.concurrency),
      runsOn: j.type !== 'job' ? 'reusable workflow' : j['runs-on'] ? text(JSON.parse(JSON.stringify(j['runs-on']))) : '',
      uses: j.type === 'reusableWorkflowJob' ? localWorkflow(j.ref.value) : undefined,
    })),
    errors: (t.errors ?? []).map((e) => e.Message),
  }
}

export function githubContext(run: Run, repo: RepoRef) {
  const pr = run.pull_requests[0]
  const target = run.event === 'pull_request_target'
  const isPr = run.event.startsWith('pull_request')
  const base = pr?.base?.ref ?? ''
  const ref = target ? `refs/heads/${base}` : isPr ? `refs/pull/${pr?.number ?? 0}/merge` : `refs/heads/${run.head_branch}`
  return {
    github: {
      workflow: run.name,
      event_name: run.event,
      sha: run.head_sha,
      run_id: String(run.id),
      run_number: String(run.run_number),
      run_attempt: String(run.run_attempt),
      ref,
      ref_name: ref.replace(/^refs\/(heads|tags)\//, '').replace(/^refs\/pull\//, ''),
      head_ref: isPr ? run.head_branch : '',
      base_ref: isPr ? base : '',
      repository: `${repo.owner}/${repo.repo}`,
      repository_owner: repo.owner,
      actor: run.actor?.login ?? '',
      triggering_actor: run.triggering_actor?.login ?? run.actor?.login ?? '',
      event: pr ? { number: pr.number, pull_request: { number: pr.number, head: { ref: run.head_branch }, base: { ref: base } } } : {},
    },
    inputs: {},
    vars: {},
    env: {},
    matrix: {},
  }
}

export function evaluate(v: Val, ctx: Record<string, unknown>): string | null {
  if ('lit' in v) return v.lit
  try {
    const tokens = new Lexer(v.expr).lex().tokens
    const tree = new Parser(tokens, Object.keys(ctx), []).parse()
    return new Evaluator(tree, JSON.parse(JSON.stringify(ctx), data.reviver)).evaluate().coerceString()
  } catch {
    return null
  }
}

export function cancels(c: Conc, ctx: Record<string, unknown>): boolean {
  if (typeof c.cancel === 'boolean') return c.cancel
  return evaluate(c.cancel, ctx) === 'true'
}

export interface Member {
  key: string
  kind: 'run' | 'job'
  name: string
  run: Run
  job?: Job
  status: string
  conclusion: string | null
  created_at: string
  blockedBy?: { slot: Slot; by: Member | undefined }
}

export interface Slot {
  group: string
  scope: string
  cancel: boolean
  holders: Member[]
  queue: Member[]
  superseded: Member[]
  done: number
  last: number
  root: boolean
  all: Member[]
}

const ACTIVE = new Set(['in_progress', 'queued'])
const WAITING = new Set(['pending', 'waiting', 'requested'])

export function jobMatches(job: Job, spec: JobSpec) {
  return job.name === spec.name || job.name === spec.id || job.name.startsWith(`${spec.name} (`) || job.name.startsWith(`${spec.id} (`)
}

export function slots(repo: RepoRef, runs: Run[], specOf: (r: Run) => Spec | undefined, jobsOf: (r: Run) => Job[] | undefined): Slot[] {
  const map = new Map<string, Slot>()
  const add = (group: string, scope: string, cancel: boolean, m: Member) => {
    const key = `${scope}\u0000${group}`
    let s = map.get(key)
    if (!s) map.set(key, (s = { group, scope, cancel, holders: [], queue: [], superseded: [], done: 0, last: 0, root: false, all: [] }))
    s.cancel ||= cancel
    s.last = Math.max(s.last, +new Date(m.created_at))
    s.all.push(m)
    if (ACTIVE.has(m.status)) s.holders.push(m)
    else if (WAITING.has(m.status)) s.queue.push(m)
    else {
      s.done++
      if (m.conclusion === 'cancelled') s.superseded.push(m)
    }
  }
  for (const run of runs) {
    const spec = specOf(run)
    if (!spec) continue
    const ctx = githubContext(run, repo)
    if (spec.concurrency) {
      const g = evaluate(spec.concurrency.group, ctx)
      if (g)
        add(g, 'workflow', cancels(spec.concurrency, ctx), {
          key: `r${run.id}`,
          kind: 'run',
          name: run.name,
          run,
          status: WAITING.has(run.status) && (jobsOf(run)?.length ?? 0) > 0 ? 'in_progress' : run.status,
          conclusion: run.conclusion,
          created_at: run.created_at,
        })
    }
    const jobSpecs = spec.jobs.filter((j) => j.concurrency)
    if (!jobSpecs.length) continue
    for (const job of jobsOf(run) ?? []) {
      const js = jobSpecs.find((s) => jobMatches(job, s))
      if (!js) continue
      const g = evaluate(js.concurrency!.group, ctx)
      if (g)
        add(g, 'job', cancels(js.concurrency!, ctx), {
          key: `j${job.id}`,
          kind: 'job',
          name: `${run.name} › ${job.name}`,
          run,
          job,
          status: job.status,
          conclusion: job.conclusion,
          created_at: job.created_at ?? run.created_at,
        })
    }
  }
  const list = [...map.values()]
  for (const s of list) {
    s.superseded = s.superseded.filter((m) => +new Date(m.created_at) < s.last)
    s.queue.sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at))
  }
  const jobSlots = list.filter((s) => s.scope === 'job')
  for (const s of list)
    for (const h of s.holders) {
      if (h.kind !== 'run') continue
      const js = jobSlots.find((j) => j.queue.some((m) => m.run.id === h.run.id))
      if (js) h.blockedBy = { slot: js, by: js.holders[0] }
    }
  for (const s of list) s.root = s.queue.length > 0 && !s.holders.some((h) => h.blockedBy)
  return list.sort((a, b) => b.holders.length + b.queue.length - (a.holders.length + a.queue.length) || b.superseded.length - a.superseded.length)
}

export interface Bar {
  job: Job
  run: Run
  queued: number
  start: number
  end: number | null
}

export interface Lane {
  name: string
  bars: Bar[]
}

export interface Pool {
  key: string
  labels: string[]
  hosted: boolean
  bars: Bar[]
  lanes: Lane[]
  waits: number[]
  running: number
  waiting: Bar[]
  peak: number
  depth: { t: number; n: number }[]
}

const SLOW_WAIT = 15_000

const t = (s: string | null | undefined) => (s ? +new Date(s) : NaN)

export function quantile(values: number[], q: number): number | null {
  if (!values.length) return null
  const v = [...values].sort((a, b) => a - b)
  return v[Math.min(v.length - 1, Math.floor(q * v.length))]
}

function sweep(events: { t: number; d: number }[]) {
  events.sort((a, b) => a.t - b.t || a.d - b.d)
  let n = 0
  let peak = 0
  const out: { t: number; n: number }[] = []
  for (const e of events) {
    n += e.d
    peak = Math.max(peak, n)
    out.push({ t: e.t, n })
  }
  return { peak, out }
}

export function pools(runs: Run[], jobsOf: (r: Run) => Job[] | undefined, now: number): Pool[] {
  const map = new Map<string, Pool>()
  for (const run of runs) {
    for (const job of jobsOf(run) ?? []) {
      if (job.conclusion === 'skipped' || !job.labels?.length) continue
      const queued = t(job.created_at)
      if (isNaN(queued)) continue
      const labels = [...job.labels].sort()
      const key = labels.join(' · ')
      let p = map.get(key)
      if (!p) map.set(key, (p = { key, labels, hosted: false, bars: [], lanes: [], waits: [], running: 0, waiting: [], peak: 0, depth: [] }))
      const startRaw = job.status === 'queued' || job.status === 'pending' || job.status === 'waiting' ? NaN : t(job.started_at)
      const start = isNaN(startRaw) || startRaw < queued ? (job.status === 'completed' ? queued : NaN) : startRaw
      const end = job.status === 'completed' ? Math.max(t(job.completed_at) || start, start) : null
      if (job.runner_group_name === 'GitHub Actions' || (job.runner_name ?? '').startsWith('GitHub Actions')) p.hosted = true
      const bar = { job, run, queued, start, end }
      if (isNaN(start)) {
        if (job.status !== 'completed') p.waiting.push(bar)
        continue
      }
      p.bars.push(bar)
      p.waits.push((start - queued) / 1000)
      if (end === null) p.running++
    }
  }
  for (const p of map.values()) {
    p.bars.sort((a, b) => a.start - b.start)
    p.peak = sweep(p.bars.flatMap((b) => [{ t: b.start, d: 1 }, { t: b.end ?? now, d: -1 }])).peak
    p.depth = sweep([...p.bars.filter((b) => b.start - b.queued >= SLOW_WAIT), ...p.waiting].flatMap((b) => [{ t: b.queued, d: 1 }, { t: isNaN(b.start) ? now : b.start, d: -1 }])).out
    if (p.hosted) {
      const lanes: { free: number; bars: Bar[] }[] = []
      for (const b of p.bars) {
        const lane = lanes.find((l) => l.free <= b.start)
        if (lane) {
          lane.bars.push(b)
          lane.free = b.end ?? now
        } else lanes.push({ free: b.end ?? now, bars: [b] })
      }
      p.lanes = lanes.map((l, i) => ({ name: `slot ${i + 1}`, bars: l.bars }))
    } else {
      const byRunner = new Map<string, Bar[]>()
      for (const b of p.bars) {
        const n = b.job.runner_name || 'unknown runner'
        byRunner.set(n, [...(byRunner.get(n) ?? []), b])
      }
      p.lanes = [...byRunner].map(([name, bars]) => ({ name, bars })).sort((a, b) => a.name.localeCompare(b.name))
    }
  }
  return [...map.values()].sort((a, b) => b.bars.length + b.waiting.length - (a.bars.length + a.waiting.length))
}

export function waitSummary(p: Pool) {
  return { p50: median(p.waits), p90: quantile(p.waits, 0.9), max: p.waits.length ? Math.max(...p.waits) : null }
}

export interface Trigger {
  event: string
  detail: string[]
}

const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : [])

export function triggers(spec: Spec): Trigger[] {
  return Object.entries(spec.events).map(([event, raw]) => {
    const c = (raw ?? {}) as Record<string, unknown>
    const detail: string[] = []
    if (event === 'schedule') for (const s of (raw as { cron: string; timezone?: string }[]) ?? []) detail.push(`${s.cron}${s.timezone ? ` (${s.timezone})` : ' (UTC)'}`)
    const pairs: [string, string][] = [
      ['branches', 'branches'],
      ['branches-ignore', 'not branches'],
      ['tags', 'tags'],
      ['tags-ignore', 'not tags'],
      ['paths', 'paths'],
      ['paths-ignore', 'not paths'],
      ['types', 'types'],
      ['workflows', 'after'],
    ]
    for (const [k, label] of pairs) if (list(c[k]).length) detail.push(`${label}: ${list(c[k]).join(', ')}`)
    if (event === 'workflow_dispatch' && c.inputs) detail.push(`inputs: ${Object.keys(c.inputs as object).join(', ')}`)
    return { event, detail }
  })
}

export function nextTicks(spec: Spec, from: number, count = 1): Date[] {
  const crons = (spec.events.schedule as { cron: string; timezone?: string }[] | undefined) ?? []
  const out: Date[] = []
  for (const c of crons) {
    try {
      const it = CronExpressionParser.parse(c.cron, { currentDate: new Date(from), tz: c.timezone ?? 'UTC' })
      for (let i = 0; i < count; i++) out.push(it.next().toDate())
    } catch {
      void 0
    }
  }
  return out.sort((a, b) => +a - +b).slice(0, count)
}

export function scheduleDelay(spec: Spec, run: Run): number | null {
  if (run.event !== 'schedule') return null
  const crons = (spec.events.schedule as { cron: string; timezone?: string }[] | undefined) ?? []
  const at = t(run.created_at)
  let best: number | null = null
  for (const c of crons) {
    try {
      const prev = +CronExpressionParser.parse(c.cron, { currentDate: new Date(at), tz: c.timezone ?? 'UTC' }).prev().toDate()
      const d = (at - prev) / 1000
      if (best === null || d < best) best = d
    } catch {
      void 0
    }
  }
  return best
}

export function upstream(run: Run, spec: Spec | undefined, runs: Run[]): Run | undefined {
  if (run.event !== 'workflow_run' || !spec) return
  const names = list((spec.events.workflow_run as Record<string, unknown> | undefined)?.workflows)
  return runs
    .filter((r) => names.includes(r.name) && r.head_sha === run.head_sha && t(r.created_at) <= t(run.created_at))
    .sort((a, b) => t(b.updated_at) - t(a.updated_at))[0]
}

export const isBot = (login: string | undefined) => !!login && login.endsWith('[bot]')

export function callers(run: Run, runs: Run[]): Run[] {
  const at = t(run.created_at)
  return runs.filter(
    (r) => r.id !== run.id && r.workflow_id !== run.workflow_id && t(r.run_started_at ?? r.created_at) <= at && (r.status !== 'completed' || t(r.updated_at) >= at),
  )
}
