import type { NavStart } from '../lib/codePrefs'
import type { WarmMode } from './protocol'

interface Connection {
  type?: string
  effectiveType?: string
  saveData?: boolean
}

interface Battery {
  charging: boolean
  level: number
}

type Nav = Navigator & { connection?: Connection; getBattery?: () => Promise<Battery> }

export async function warmMode(pref: NavStart): Promise<WarmMode> {
  if (pref === 'tap') return 'off'
  if (pref === 'always') return 'full'
  const nav = navigator as Nav
  const battery = await nav.getBattery?.().catch(() => null)
  if (battery && !battery.charging && battery.level < 0.2) return 'off'
  const c = nav.connection
  if (c?.saveData || c?.type === 'cellular' || c?.effectiveType === '2g' || c?.effectiveType === 'slow-2g') return 'cached'
  return 'full'
}
