import { useEffect, useState } from 'react'
import type { FoldSource } from './engine.ts'
import type { FoldRange } from './ranges.ts'

type Ranges = FoldRange[] | null

interface Job {
  src: FoldSource
  resolve: (r: Ranges) => void
}

let worker: Worker | null = null
let workerBroken = typeof Worker === 'undefined'
let seq = 0
const jobs = new Map<number, Job>()
const cache = new Map<string, Promise<Ranges>>()
const CACHE_SIZE = 40

function onMainThread(src: FoldSource): Promise<Ranges> {
  return import('./engine.ts').then((m) => m.computeFolds(src)).catch(() => null)
}

function breakWorker() {
  workerBroken = true
  worker?.terminate()
  worker = null
  const pending = [...jobs.values()]
  jobs.clear()
  for (const j of pending) onMainThread(j.src).then(j.resolve)
}

function getWorker(): Worker | null {
  if (workerBroken) return null
  if (worker) return worker
  try {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  } catch {
    workerBroken = true
    return null
  }
  worker.onmessage = (e: MessageEvent<{ id: number; ranges: Ranges }>) => {
    const job = jobs.get(e.data.id)
    if (!job) return
    jobs.delete(e.data.id)
    job.resolve(e.data.ranges)
  }
  worker.onerror = breakWorker
  worker.onmessageerror = breakWorker
  return worker
}

function run(src: FoldSource): Promise<Ranges> {
  const w = getWorker()
  if (!w) return onMainThread(src)
  return new Promise((resolve) => {
    const id = ++seq
    jobs.set(id, { src, resolve })
    w.postMessage({ id, src })
  })
}

function foldsFor(key: string, src: FoldSource): Promise<Ranges> {
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  const p = run(src)
  cache.set(key, p)
  p.then((r) => {
    if (!r) cache.delete(key)
  })
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
  return p
}

export function useFolds(key: string | null, src: FoldSource | null): Ranges {
  const [state, setState] = useState<{ key: string; ranges: Ranges } | null>(null)
  useEffect(() => {
    if (!key || !src) return
    let alive = true
    foldsFor(key, src).then((ranges) => {
      if (alive) setState({ key, ranges })
    })
    return () => {
      alive = false
    }
  }, [key, src])
  return key && src && state?.key === key ? state.ranges : null
}
