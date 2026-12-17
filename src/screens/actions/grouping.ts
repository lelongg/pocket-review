import type { Run } from './api'

export interface Chain {
  parent: Run
  runs: Run[]
}

export interface Trigger {
  key: string
  sha: string
  event: string
  lead: Run
  runs: Run[]
  chains: Chain[]
  upstream?: string
}

export const BURST = ['workflow_dispatch', 'schedule', 'repository_dispatch']
const WINDOW = 60_000
const SETTLE = 10_000

const t = (s: string) => new Date(s).getTime()
export const isBot = (login: string | undefined) => !!login && login.endsWith('[bot]')
export const starter = (r: Run) => r.triggering_actor ?? r.actor

export function parentOf(run: Run, all: Run[], names: string[] | undefined): Run | undefined {
  const at = t(run.created_at)
  const pool = all.filter(
    (r) => r.id !== run.id && r.head_sha === run.head_sha && r.workflow_id !== run.workflow_id && t(r.created_at) <= at && (!names?.length || names.includes(r.name)),
  )
  const finished = pool.filter((r) => r.status === 'completed' && t(r.updated_at) <= at + SETTLE)
  const pick = (list: Run[], key: (r: Run) => number) => list.sort((a, b) => key(b) - key(a))[0]
  return pick(finished, (r) => t(r.updated_at)) ?? pick(pool, (r) => t(r.created_at))
}

export function groupRuns(all: Run[], shown: Run[], namesOf: (run: Run) => string[] | undefined): Trigger[] {
  const order = new Map(all.map((r, i) => [r.id, i]))
  const asc = [...shown].sort((a, b) => t(a.created_at) - t(b.created_at) || a.id - b.id)
  const triggers: Trigger[] = []
  const byKey = new Map<string, Trigger>()
  const home = new Map<number, Trigger>()
  const open = (key: string, run: Run, upstream?: string) => {
    const g: Trigger = { key, sha: run.head_sha, event: run.event, lead: run, runs: [], chains: [], upstream }
    triggers.push(g)
    byKey.set(key, g)
    return g
  }
  for (const run of asc) {
    if (run.event === 'workflow_run') {
      const names = namesOf(run)
      const parent = parentOf(run, all, names)
      const host = parent && home.get(parent.id)
      if (host) {
        let chain = host.chains.find((c) => c.parent.id === parent.id)
        if (!chain) host.chains.push((chain = { parent, runs: [] }))
        chain.runs.push(run)
        home.set(run.id, host)
      } else {
        const solo = open(`run:${run.id}`, run, parent?.name ?? names?.[0])
        solo.runs.push(run)
        home.set(run.id, solo)
      }
      continue
    }
    let g: Trigger | undefined
    if (BURST.includes(run.event)) {
      const who = starter(run)?.login ?? ''
      g = triggers.find(
        (x) =>
          x.sha === run.head_sha &&
          x.event === run.event &&
          (starter(x.lead)?.login ?? '') === who &&
          t(run.created_at) - Math.max(...x.runs.map((r) => t(r.created_at))) <= WINDOW,
      )
      g ??= open(`run:${run.id}`, run)
    } else {
      const key = [run.head_sha, run.event, run.head_branch, run.pull_requests[0]?.number ?? ''].join('|')
      g = byKey.get(key) ?? open(key, run)
    }
    g.runs.push(run)
    home.set(run.id, g)
  }
  const byOrder = (a: Run, b: Run) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)
  for (const g of triggers) {
    g.runs.sort(byOrder)
    for (const c of g.chains) c.runs.sort(byOrder)
  }
  return triggers.sort((a, b) => t(b.lead.created_at) - t(a.lead.created_at) || b.lead.id - a.lead.id)
}

export function members(g: Trigger): Run[] {
  return [...g.runs, ...g.chains.flatMap((c) => c.runs)]
}
