import { useSyncExternalStore } from 'react'

export interface CodePrefs {
  fontSize: number
  wrap: boolean
  tabSize: number
  flip: boolean
  navStart: NavStart
  layout: DiffLayout
}

export type NavStart = 'auto' | 'always' | 'tap'
export const NAV_STARTS: readonly NavStart[] = ['auto', 'always', 'tap']

export type DiffLayout = 'auto' | 'unified' | 'split'
export const DIFF_LAYOUTS: readonly DiffLayout[] = ['auto', 'unified', 'split']
export const SPLIT_QUERY = '(min-width: 1200px)'

export const FONT_SIZE_MIN = 9
export const FONT_SIZE_MAX = 22
export const FONT_SIZE_STEP = 0.5
export const TAB_SIZES = [2, 4, 8] as const

export const DEFAULT_CODE_PREFS: CodePrefs = { fontSize: 12.5, wrap: true, tabSize: 4, flip: false, navStart: 'auto', layout: 'auto' }

const KEYS = {
  fontSize: 'pocket-review.code-font-size',
  wrap: 'pocket-review.diff-wrap',
  tabSize: 'pocket-review.code-tab-size',
  flip: 'pocket-review.diff-flip',
  navStart: 'pocket-review.nav-start',
  layout: 'pocket-review.diff-layout',
} as const

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    void 0
  }
}

function clampSize(n: number): number {
  const snapped = Math.round(n / FONT_SIZE_STEP) * FONT_SIZE_STEP
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, snapped))
}

function load(): CodePrefs {
  const size = Number(read(KEYS.fontSize))
  const tab = Number(read(KEYS.tabSize))
  return {
    fontSize: read(KEYS.fontSize) !== null && Number.isFinite(size) ? clampSize(size) : DEFAULT_CODE_PREFS.fontSize,
    wrap: read(KEYS.wrap) !== '0',
    tabSize: (TAB_SIZES as readonly number[]).includes(tab) ? tab : DEFAULT_CODE_PREFS.tabSize,
    flip: read(KEYS.flip) === '1',
    navStart: (NAV_STARTS as readonly string[]).includes(read(KEYS.navStart) ?? '') ? (read(KEYS.navStart) as NavStart) : DEFAULT_CODE_PREFS.navStart,
    layout: (DIFF_LAYOUTS as readonly string[]).includes(read(KEYS.layout) ?? '') ? (read(KEYS.layout) as DiffLayout) : DEFAULT_CODE_PREFS.layout,
  }
}

let current = load()
const listeners = new Set<() => void>()

export function applyCodePrefs(prefs: CodePrefs = current) {
  const style = document.documentElement.style
  style.setProperty('--code-size', `${prefs.fontSize}px`)
  style.setProperty('--code-tab', String(prefs.tabSize))
}

export function getCodePrefs(): CodePrefs {
  return current
}

export function setCodePrefs(patch: Partial<CodePrefs>) {
  const next = { ...current, ...patch }
  next.fontSize = clampSize(next.fontSize)
  if (next.fontSize !== current.fontSize) {
    write(KEYS.fontSize, next.fontSize === DEFAULT_CODE_PREFS.fontSize ? null : String(next.fontSize))
  }
  if (next.wrap !== current.wrap) write(KEYS.wrap, next.wrap ? '1' : '0')
  if (next.tabSize !== current.tabSize) {
    write(KEYS.tabSize, next.tabSize === DEFAULT_CODE_PREFS.tabSize ? null : String(next.tabSize))
  }
  if (next.flip !== current.flip) write(KEYS.flip, next.flip ? '1' : '0')
  if (next.navStart !== current.navStart) write(KEYS.navStart, next.navStart === DEFAULT_CODE_PREFS.navStart ? null : next.navStart)
  if (next.layout !== current.layout) write(KEYS.layout, next.layout === DEFAULT_CODE_PREFS.layout ? null : next.layout)
  current = next
  applyCodePrefs(current)
  listeners.forEach((l) => l())
}

export function resetCodePrefs() {
  setCodePrefs(DEFAULT_CODE_PREFS)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key && (Object.values(KEYS) as string[]).includes(e.key)) {
      current = load()
      applyCodePrefs(current)
      listeners.forEach((l) => l())
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useCodePrefs(): CodePrefs {
  return useSyncExternalStore(subscribe, getCodePrefs)
}
