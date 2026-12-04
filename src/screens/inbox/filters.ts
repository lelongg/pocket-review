export type CheckFilter = 'any' | 'failure' | 'pending' | 'success'
export type ReviewFilter = 'any' | 'none' | 'required' | 'approved' | 'changes_requested'
export type DraftFilter = 'any' | 'ready' | 'draft'
export type SortFilter = 'updated' | 'created' | 'comments' | 'reactions'
export type StateFilter = 'open' | 'merged' | 'closed' | 'all'
export type MeFilter = 'any' | 'review' | 'author' | 'assigned' | 'mentioned' | 'involved' | 'others'
export type VisibilityFilter = 'any' | 'public' | 'private'
export type GroupBy = 'owner' | 'visibility' | 'repo' | 'status' | 'checks' | 'review' | 'label' | 'author'

export interface InboxFilters {
  text: string
  state: StateFilter
  me: MeFilter
  repos: string[]
  owners: string[]
  visibility: VisibilityFilter
  author: string
  label: string
  draft: DraftFilter
  checks: CheckFilter
  review: ReviewFilter
  sort: SortFilter
  group: GroupBy[]
  groupLabels: string[]
}

export const DEFAULT_FILTERS: InboxFilters = {
  text: '',
  state: 'open',
  me: 'involved',
  repos: [],
  owners: [],
  visibility: 'any',
  author: '',
  label: '',
  draft: 'any',
  checks: 'any',
  review: 'any',
  sort: 'updated',
  group: [],
  groupLabels: [],
}

export function normalizeFilters(raw: Partial<InboxFilters> & { group?: unknown }): InboxFilters {
  const g = raw.group
  const group = Array.isArray(g) ? (g as GroupBy[]) : typeof g === 'string' && g !== 'none' ? [g as GroupBy] : []
  return { ...DEFAULT_FILTERS, ...raw, group }
}

function quote(v: string) {
  return /[\s"]/.test(v) ? `"${v.replace(/"/g, '')}"` : v
}

const ME: Record<MeFilter, string> = {
  any: '',
  review: 'review-requested:@me',
  author: 'author:@me',
  assigned: 'assignee:@me',
  mentioned: 'mentions:@me',
  involved: 'involves:@me',
  others: 'involves:@me -author:@me',
}

const STATE: Record<StateFilter, string> = { open: 'is:open', merged: 'is:merged', closed: 'is:closed is:unmerged', all: '' }

export function tooBroad(f: InboxFilters): boolean {
  return f.me === 'any' && !f.repos.length && !f.owners.length
}

export function viewQuery(f: InboxFilters): string {
  return ['is:pr', STATE[f.state], ME[f.me], 'archived:false', filterQuery(f), `sort:${f.sort}-desc`].filter(Boolean).join(' ')
}

function filterQuery(f: InboxFilters): string {
  const parts: string[] = []
  if (f.text.trim()) parts.push(f.text.trim())
  for (const r of f.repos) parts.push(`repo:${r}`)
  for (const o of f.owners) parts.push(`user:${o}`)
  if (f.visibility !== 'any') parts.push(`is:${f.visibility}`)
  if (f.author.trim()) parts.push(`author:${f.author.trim().replace(/^@/, '')}`)
  if (f.label.trim()) parts.push(`label:${quote(f.label.trim())}`)
  if (f.draft === 'ready') parts.push('draft:false')
  if (f.draft === 'draft') parts.push('draft:true')
  if (f.checks !== 'any') parts.push(`status:${f.checks}`)
  if (f.review !== 'any') parts.push(`review:${f.review}`)
  return parts.join(' ')
}

export function activeCount(f: InboxFilters): number {
  return (
    (f.me !== 'any' ? 1 : 0) +
    (f.state !== 'all' ? 1 : 0) +
    f.repos.length +
    f.owners.length +
    (f.visibility !== 'any' ? 1 : 0) +
    (f.author.trim() ? 1 : 0) +
    (f.label.trim() ? 1 : 0) +
    (f.draft !== 'any' ? 1 : 0) +
    (f.checks !== 'any' ? 1 : 0) +
    (f.review !== 'any' ? 1 : 0) +
    (f.sort !== 'updated' ? 1 : 0)
  )
}
