import { onlineManager } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'

const PROBE_URL = 'https://api.github.com/rate_limit'
const PROBE_MS = 15_000

let probeTimer: number | undefined
let probing = false

async function probe() {
  if (probing) return
  probing = true
  try {
    await fetch(PROBE_URL, { cache: 'no-store' })
    onlineManager.setOnline(true)
  } catch {
    schedule()
  } finally {
    probing = false
  }
}

function schedule() {
  window.clearTimeout(probeTimer)
  if (onlineManager.isOnline()) return
  probeTimer = window.setTimeout(() => void probe(), PROBE_MS)
}

export function reportNetworkError() {
  if (!onlineManager.isOnline()) return
  onlineManager.setOnline(false)
  schedule()
}

export function reportNetworkOk() {
  if (!onlineManager.isOnline()) onlineManager.setOnline(true)
}

export function isNetworkError(e: unknown): boolean {
  return e instanceof TypeError
}

export function startNetworkTracking() {
  onlineManager.setOnline(typeof navigator === 'undefined' || navigator.onLine !== false)
  onlineManager.subscribe((online) => {
    if (online) window.clearTimeout(probeTimer)
    else schedule()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !onlineManager.isOnline()) void probe()
  })
  if (!onlineManager.isOnline()) schedule()
}

const subscribe = (fn: () => void) => onlineManager.subscribe(fn)
const snapshot = () => onlineManager.isOnline()

export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
