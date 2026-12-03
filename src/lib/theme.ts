export type Theme = 'system' | 'light' | 'dark'

const KEY = 'pocket-review.theme'
const COLORS = { light: '#ffffff', dark: '#0d1117' }

export function getTheme(): Theme {
  try {
    const v = localStorage.getItem(KEY)
    if (v === 'light' || v === 'dark') return v
  } catch {
    return 'system'
  }
  return 'system'
}

export function applyTheme(theme: Theme) {
  const root = document.documentElement
  if (theme === 'system') delete root.dataset.theme
  else root.dataset.theme = theme
  root.style.colorScheme = theme === 'system' ? '' : theme
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
    const media = meta.getAttribute('media') ?? ''
    const own = media.includes('dark') ? COLORS.dark : COLORS.light
    meta.content = theme === 'system' ? own : COLORS[theme]
  })
}

export function setTheme(theme: Theme) {
  try {
    if (theme === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, theme)
  } catch {
    void 0
  }
  applyTheme(theme)
}
