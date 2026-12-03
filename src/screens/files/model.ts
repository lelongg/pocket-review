import type { PullFile, ReviewComment } from '../../api/types'

export interface Thread {
  root: ReviewComment
  replies: ReviewComment[]
}

export interface FileThreads {
  anchored: Map<string, Thread[]>
  outdated: Thread[]
  count: number
}

export function splitPath(path: string): { dir: string; base: string } {
  const i = path.lastIndexOf('/')
  return i < 0 ? { dir: '', base: path } : { dir: path.slice(0, i), base: path.slice(i + 1) }
}

export function sortFiles(files: PullFile[]): PullFile[] {
  return [...files].sort((a, b) => {
    const pa = splitPath(a.filename)
    const pb = splitPath(b.filename)
    if (pa.dir !== pb.dir) {
      if (!pa.dir) return 1
      if (!pb.dir) return -1
      return pa.dir.localeCompare(pb.dir)
    }
    return pa.base.localeCompare(pb.base)
  })
}

export function groupThreads(comments: ReviewComment[]): Map<string, Thread[]> {
  const byId = new Map<number, Thread>()
  const sorted = [...comments].sort((a, b) => a.created_at.localeCompare(b.created_at))
  const byPath = new Map<string, Thread[]>()
  for (const c of sorted) {
    if (c.in_reply_to_id && byId.has(c.in_reply_to_id)) {
      const t = byId.get(c.in_reply_to_id)!
      t.replies.push(c)
      byId.set(c.id, t)
      continue
    }
    const t: Thread = { root: c, replies: [] }
    byId.set(c.id, t)
    const list = byPath.get(c.path) ?? []
    list.push(t)
    byPath.set(c.path, list)
  }
  return byPath
}

export function threadsForFile(threads: Thread[] | undefined, validKeys: Set<string>): FileThreads {
  const anchored = new Map<string, Thread[]>()
  const outdated: Thread[] = []
  for (const t of threads ?? []) {
    const k = t.root.line != null ? `${t.root.side}:${t.root.line}` : null
    if (k && validKeys.has(k)) {
      const list = anchored.get(k) ?? []
      list.push(t)
      anchored.set(k, list)
    } else {
      outdated.push(t)
    }
  }
  return { anchored, outdated, count: threads?.length ?? 0 }
}

export async function githubFileAnchor(htmlUrl: string, path: string): Promise<string> {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path))
    const hex = Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
    return `${htmlUrl}/files#diff-${hex}`
  } catch {
    return `${htmlUrl}/files`
  }
}
