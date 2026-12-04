import type { InboxPull } from '../../api/inbox'
import type { GroupBy } from './filters'

export interface PullNode {
  pull: InboxPull
  depth: number
  kids: number
  ancestors: string[]
}

export interface PullGroup {
  key: string
  title: string
  color?: string
  level: number
  count: number
  groups: PullGroup[]
  nodes: PullNode[]
}

function ciState(p: InboxPull) {
  return p.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null
}

const CHECKS_ORDER = ['Failing', 'Running', 'Passing', 'No checks']
const REVIEW_ORDER = ['Changes requested', 'Review required', 'No review', 'Approved']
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
  const walk = (p: InboxPull, ancestors: string[]): number => {
    if (seen.has(p)) return 0
    seen.add(p)
    const node: PullNode = { pull: p, depth: ancestors.length, kids: 0, ancestors }
    out.push(node)
    for (const c of children.get(p) ?? []) node.kids += 1 + walk(c, [...ancestors, p.id])
    return node.kids
  }
  for (const p of pulls) if (!parent.has(p)) walk(p, [])
  for (const p of pulls) walk(p, [])
  return out
}

function checksOf(p: InboxPull) {
  const ci = ciState(p)
  if (ci === 'FAILURE' || ci === 'ERROR') return 'Failing'
  if (ci === 'PENDING' || ci === 'EXPECTED') return 'Running'
  if (ci === 'SUCCESS') return 'Passing'
  return 'No checks'
}

function reviewOf(p: InboxPull) {
  if (p.reviewDecision === 'CHANGES_REQUESTED') return 'Changes requested'
  if (p.reviewDecision === 'APPROVED') return 'Approved'
  if (p.reviewDecision === 'REVIEW_REQUIRED') return 'Review required'
  return 'No review'
}

const ORDER: Partial<Record<GroupBy, string[]>> = { visibility: ['Public', 'Private'], status: STATUS_ORDER, checks: CHECKS_ORDER, review: REVIEW_ORDER }

const OTHER = '\uffff'

function bucketsOf(p: InboxPull, by: GroupBy, chosen: string[]): { key: string; title: string; color?: string }[] {
  if (by === 'repo') return [{ key: p.repository.nameWithOwner, title: p.repository.nameWithOwner }]
  if (by === 'owner') {
    const owner = p.repository.nameWithOwner.split('/')[0]
    return [{ key: owner, title: owner }]
  }
  if (by === 'visibility') return p.repository.isPrivate ? [{ key: 'Private', title: 'Private' }] : [{ key: 'Public', title: 'Public' }]
  if (by === 'author') {
    const login = p.author?.login ?? 'ghost'
    return [{ key: login, title: login }]
  }
  if (by === 'status') return [{ key: statusOf(p), title: statusOf(p) }]
  if (by === 'checks') return [{ key: checksOf(p), title: checksOf(p) }]
  if (by === 'review') return [{ key: reviewOf(p), title: reviewOf(p) }]
  const all = p.labels?.nodes ?? []
  const labels = chosen.length ? all.filter((l) => chosen.includes(l.name)) : all
  if (!labels.length) return [{ key: OTHER, title: 'Other' }]
  return labels.map((l) => ({ key: `l:${l.name}`, title: l.name, color: l.color }))
}

function split(pulls: InboxPull[], levels: GroupBy[], level: number, prefix: string, depth: number, chosen: string[]): PullGroup[] {
  const by = levels[level]
  const groups = new Map<string, { title: string; color?: string; pulls: InboxPull[] }>()
  for (const p of pulls) {
    for (const b of bucketsOf(p, by, chosen)) {
      const g = groups.get(b.key) ?? { title: b.title, color: b.color, pulls: [] }
      g.pulls.push(p)
      groups.set(b.key, g)
    }
  }
  const order = ORDER[by]
  const rank = (k: string) => (k === OTHER ? 1 : 0)
  const chosenAt = (k: string) => chosen.indexOf(k.slice(2))
  const list = [...groups.entries()].sort(([ka, a], [kb, b]) =>
    order
      ? order.indexOf(ka) - order.indexOf(kb)
      : rank(ka) - rank(kb) || (by === 'label' && chosen.length ? chosenAt(ka) - chosenAt(kb) : 0) || b.pulls.length - a.pulls.length || ka.localeCompare(kb),
  )
  const last = level === levels.length - 1
  if (list.length === 1) {
    const [[k, g]] = list
    const key = `${prefix}/${by}:${k}`
    if (!last) return split(g.pulls, levels, level + 1, key, depth, chosen)
    return [{ key, title: '', level: depth, count: g.pulls.length, groups: [], nodes: stack(g.pulls) }]
  }
  return list.map(([k, g]) => {
    const key = `${prefix}/${by}:${k}`
    return {
      key,
      title: g.title,
      color: g.color,
      level: depth,
      count: g.pulls.length,
      groups: last ? [] : split(g.pulls, levels, level + 1, key, depth + 1, chosen),
      nodes: last ? stack(g.pulls) : [],
    }
  })
}

export function groupPulls(pulls: InboxPull[], levels: GroupBy[], chosen: string[] = []): PullGroup[] {
  if (!levels.length) return [{ key: 'all', title: '', level: 0, count: pulls.length, groups: [], nodes: stack(pulls) }]
  return split(pulls, levels, 0, '', 0, chosen)
}

export function foldKeys(groups: PullGroup[]): string[] {
  const out: string[] = []
  const visit = (g: PullGroup) => {
    if (g.title) out.push(g.key)
    g.groups.forEach(visit)
    for (const n of g.nodes) if (n.kids) out.push(`stack:${g.key}:${n.pull.id}`)
  }
  groups.forEach(visit)
  return out
}
