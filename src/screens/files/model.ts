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
    const sa = a.filename.split('/')
    const sb = b.filename.split('/')
    for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
      if (sa[i] === sb[i]) continue
      const fa = i === sa.length - 1
      const fb = i === sb.length - 1
      if (fa !== fb) return fa ? 1 : -1
      return sa[i].localeCompare(sb[i])
    }
    return sa.length - sb.length
  })
}

export interface TreeFile {
  file: PullFile
  index: number
}

export interface TreeDir {
  name: string
  path: string
  dirs: TreeDir[]
  files: TreeFile[]
}

export function buildTree(items: TreeFile[]): TreeDir {
  const root: TreeDir = { name: '', path: '', dirs: [], files: [] }
  for (const item of items) {
    const parts = item.file.filename.split('/')
    let node = root
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join('/')
      let next = node.dirs.find((d) => d.path === path)
      if (!next) {
        next = { name: parts[i], path, dirs: [], files: [] }
        node.dirs.push(next)
      }
      node = next
    }
    node.files.push(item)
  }
  const compact = (d: TreeDir): TreeDir => {
    let cur = d
    while (cur.files.length === 0 && cur.dirs.length === 1) {
      const only = cur.dirs[0]
      cur = { ...only, name: `${cur.name}/${only.name}` }
    }
    return { ...cur, dirs: cur.dirs.map(compact) }
  }
  return { ...root, dirs: root.dirs.map(compact) }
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
