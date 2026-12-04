import { useEffect, useState } from 'react'

export type CheckFilter = 'any' | 'failure' | 'pending' | 'success'
export type ReviewFilter = 'any' | 'none' | 'required' | 'approved' | 'changes_requested'
export type DraftFilter = 'any' | 'ready' | 'draft'
export type SortFilter = 'updated' | 'created' | 'comments' | 'reactions'
export type GroupBy = 'repo' | 'status' | 'checks' | 'review' | 'label' | 'author'

export interface InboxFilters {
  text: string
  repos: string[]
  author: string
  label: string
  draft: DraftFilter
  checks: CheckFilter
  review: ReviewFilter
  sort: SortFilter
  group: GroupBy[]
}

export const DEFAULT_FILTERS: InboxFilters = {
  text: '',
  repos: [],
  author: '',
  label: '',
  draft: 'any',
  checks: 'any',
  review: 'any',
  sort: 'updated',
  group: [],
}

const KEY = 'pocket-review.inbox-filters'

export function normalizeFilters(raw: Partial<InboxFilters> & { group?: unknown }): InboxFilters {
  const g = raw.group
  const group = Array.isArray(g) ? (g as GroupBy[]) : typeof g === 'string' && g !== 'none' ? [g as GroupBy] : []
  return { ...DEFAULT_FILTERS, ...raw, group }
}

function load(): InboxFilters {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return DEFAULT_FILTERS
    return { ...normalizeFilters(JSON.parse(raw)), text: '' }
  } catch {
    return DEFAULT_FILTERS
  }
}

export function useInboxFilters() {
  const [filters, setFilters] = useState<InboxFilters>(load)
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ ...filters, text: '' }))
    } catch {
      return
    }
  }, [filters])
  return [filters, setFilters] as const
}

function quote(v: string) {
  return /[\s"]/.test(v) ? `"${v.replace(/"/g, '')}"` : v
}

export function filterQuery(f: InboxFilters): string {
  const parts: string[] = []
  if (f.text.trim()) parts.push(f.text.trim())
  for (const r of f.repos) parts.push(`repo:${r}`)
  if (f.author.trim()) parts.push(`author:${f.author.trim().replace(/^@/, '')}`)
  if (f.label.trim()) parts.push(`label:${quote(f.label.trim())}`)
  if (f.draft === 'ready') parts.push('draft:false')
  if (f.draft === 'draft') parts.push('draft:true')
  if (f.checks !== 'any') parts.push(`status:${f.checks}`)
  if (f.review !== 'any') parts.push(`review:${f.review}`)
  return parts.join(' ')
}

export function sortQualifier(f: InboxFilters): string {
  return `sort:${f.sort}-desc`
}

export function activeCount(f: InboxFilters): number {
  return (
    f.repos.length +
    (f.author.trim() ? 1 : 0) +
    (f.label.trim() ? 1 : 0) +
    (f.draft !== 'any' ? 1 : 0) +
    (f.checks !== 'any' ? 1 : 0) +
    (f.review !== 'any' ? 1 : 0) +
    (f.sort !== 'updated' ? 1 : 0)
  )
}
