export interface User {
  login: string
  avatar_url: string
  html_url: string
  name?: string | null
}

export interface Label {
  name: string
  color: string
}

export interface PullRequest {
  number: number
  title: string
  body: string | null
  state: 'open' | 'closed'
  draft: boolean
  merged: boolean
  mergeable: boolean | null
  mergeable_state: string
  html_url: string
  user: User
  created_at: string
  updated_at: string
  merged_at: string | null
  head: { ref: string; sha: string; repo: { full_name: string } | null }
  base: { ref: string; sha: string; repo: { full_name: string; allow_squash_merge?: boolean; allow_merge_commit?: boolean; allow_rebase_merge?: boolean } }
  additions: number
  deletions: number
  changed_files: number
  commits: number
  comments: number
  review_comments: number
  labels: Label[]
  requested_reviewers: User[]
  node_id: string
}

export interface PullFile {
  sha: string
  filename: string
  previous_filename?: string
  status: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged'
  additions: number
  deletions: number
  changes: number
  patch?: string
}

export interface SearchIssue {
  number: number
  title: string
  html_url: string
  repository_url: string
  user: User
  updated_at: string
  created_at: string
  draft?: boolean
  comments: number
  labels: Label[]
  pull_request?: { url: string }
}

export interface ReviewComment {
  id: number
  node_id: string
  path: string
  line: number | null
  original_line: number | null
  start_line: number | null
  side: 'LEFT' | 'RIGHT'
  body: string
  user: User
  created_at: string
  in_reply_to_id?: number
  diff_hunk: string
  pull_request_review_id: number | null
  html_url: string
}

export interface IssueComment {
  id: number
  body: string
  user: User
  created_at: string
  html_url: string
}

export interface Review {
  id: number
  user: User
  body: string
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING'
  submitted_at: string
  html_url: string
  commit_id?: string | null
}

export interface PrRef {
  owner: string
  repo: string
  number: number
}

export function repoFromUrl(url: string): { owner: string; repo: string } {
  const parts = url.split('/')
  return { owner: parts[parts.length - 2], repo: parts[parts.length - 1] }
}
