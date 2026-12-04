import type { InboxPull } from '../../api/inbox'
import type { GroupBy } from './filters'

export interface PullNode {
  pull: InboxPull
  depth: number
}

export interface PullGroup {
  key: string
  title: string
  color?: string
  nodes: PullNode[]
}

function ciState(p: InboxPull) {
  return p.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null
}

const STATUS_ORDER = ['Failing checks', 'Changes requested', 'Waiting for review', 'Approved', 'Draft', 'Merged', 'Closed']

function statusOf(p: InboxPull) {
  if (p.state === 'MERGED') return 'Merged'
  if (p.state === 'CLOSED') return 'Closed'
  if (p.isDraft) return 'Draft'
  const ci = ciState(p)
  if (ci === 'FAILURE' || ci === 'ERROR') return 'Failing checks'
  if (p.reviewDecision === 'CHANGES_REQUESTED') return 'Changes requested'
  if (p.reviewDecision === 'APPROVED') return 'Approved'
  return 'Waiting for review'
}

export function stack(pulls: InboxPull[]): PullNode[] {
  const byHead = new Map<string, InboxPull>()
  for (const p of pulls) if (p.headRefName && p.state === 'OPEN') byHead.set(`${p.repository.nameWithOwner}:${p.headRefName}`, p)
  const parent = new Map<InboxPull, InboxPull>()
  for (const p of pulls) {
    const up = p.baseRefName ? byHead.get(`${p.repository.nameWithOwner}:${p.baseRefName}`) : undefined
    if (up && up !== p) parent.set(p, up)
  }
  const children = new Map<InboxPull, InboxPull[]>()
  for (const [child, up] of parent) children.set(up, [...(children.get(up) ?? []), child])
  const out: PullNode[] = []
  const seen = new Set<InboxPull>()
  const walk = (p: InboxPull, depth: number) => {
    if (seen.has(p)) return
    seen.add(p)
    out.push({ pull: p, depth })
    for (const c of children.get(p) ?? []) walk(c, depth + 1)
  }
  for (const p of pulls) if (!parent.has(p)) walk(p, 0)
  for (const p of pulls) walk(p, 0)
  return out
}

export function groupPulls(pulls: InboxPull[], by: GroupBy): PullGroup[] {
  if (by === 'none') return [{ key: 'all', title: '', nodes: stack(pulls) }]
  const groups = new Map<string, { title: string; color?: string; pulls: InboxPull[] }>()
  const add = (key: string, title: string, p: InboxPull, color?: string) => {
    const g = groups.get(key) ?? { title, color, pulls: [] }
    g.pulls.push(p)
    groups.set(key, g)
  }
  for (const p of pulls) {
    if (by === 'repo') add(p.repository.nameWithOwner, p.repository.nameWithOwner, p)
    else if (by === 'author') add(p.author?.login ?? 'ghost', p.author?.login ?? 'ghost', p)
    else if (by === 'status') {
      const s = statusOf(p)
      add(s, s, p)
    } else {
      const labels = p.labels?.nodes ?? []
      if (!labels.length) add('￿', 'No label', p)
      for (const l of labels) add(`l:${l.name}`, l.name, p, l.color)
    }
  }
  const list = [...groups.entries()].map(([key, g]) => ({ key, title: g.title, color: g.color, nodes: stack(g.pulls) }))
  if (by === 'status') return list.sort((a, b) => STATUS_ORDER.indexOf(a.key) - STATUS_ORDER.indexOf(b.key))
  return list.sort((a, b) => b.nodes.length - a.nodes.length || a.key.localeCompare(b.key))
}
