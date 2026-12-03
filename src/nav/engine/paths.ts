import type { LangId } from '../protocol.ts'

const EXT: Record<string, LangId> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  rs: 'rust',
  nix: 'nix',
  nu: 'nu',
}

export function langForPath(path: string): LangId | null {
  const base = basename(path)
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return null
  return EXT[base.slice(dot + 1).toLowerCase()] ?? null
}

const SKIP_DIRS = new Set([
  'node_modules',
  'vendor',
  'vendored',
  'third_party',
  'third-party',
  'dist',
  'build',
  'out',
  'target',
  'generated',
  '__generated__',
  'coverage',
  '.git',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '.direnv',
  '.yarn',
  'bower_components',
])

export const MAX_FILE_SIZE = 300 * 1024

export function isIndexable(path: string, size: number): boolean {
  if (size > MAX_FILE_SIZE) return false
  if (!langForPath(path)) return false
  const parts = path.split('/')
  for (let i = 0; i < parts.length - 1; i++) if (SKIP_DIRS.has(parts[i])) return false
  const base = parts[parts.length - 1]
  if (/\.min\.[cm]?js$/.test(base) || /\.bundle\.js$/.test(base) || /[.-]generated\./.test(base)) return false
  return true
}

export function dirname(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

export function basename(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? path : path.slice(i + 1)
}

export function stem(path: string): string {
  const b = basename(path)
  const i = b.indexOf('.')
  return i <= 0 ? b : b.slice(0, i)
}

export function joinPath(dir: string, rel: string): string | null {
  const out = dir ? dir.split('/') : []
  for (const part of rel.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (!out.length) return null
      out.pop()
    } else out.push(part)
  }
  return out.join('/')
}

export function sharedPrefixDepth(a: string, b: string): number {
  const pa = a.split('/')
  const pb = b.split('/')
  let i = 0
  while (i < pa.length - 1 && i < pb.length - 1 && pa[i] === pb[i]) i++
  return i
}
