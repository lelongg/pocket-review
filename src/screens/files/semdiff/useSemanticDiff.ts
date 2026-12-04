import { useEffect, useMemo, useState } from 'react'
import type { DiffLine } from '../patch'
import type { DifftasticInput } from './difftastic'
import { computeSemDiff, type InputLine, type SemDiff } from './engine'

const SYNC_LIMIT = 1500
const STRUCTURAL_MAX_CHARS = 400_000
const CACHE_SIZE = 60
const STRUCTURAL_TIMEOUT_MS = 15_000

interface Reply {
  id: number
  result: SemDiff | null
  structural: boolean
}

let worker: Worker | null = null
let workerBroken = typeof Worker === 'undefined'
let seq = 0
const pending = new Map<number, (r: Reply | null) => void>()
const cache = new Map<string, SemDiff>()
const unstructured = new Set<string>()

function inWorker(lines: InputLine[], structural: DifftasticInput | null): Promise<Reply | null> {
  if (!workerBroken && !worker) {
    try {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (e: MessageEvent<Reply>) => {
        pending.get(e.data.id)?.(e.data)
        pending.delete(e.data.id)
      }
      worker.onerror = () => {
        workerBroken = true
        worker?.terminate()
        worker = null
        for (const resolve of pending.values()) resolve(null)
        pending.clear()
      }
    } catch {
      workerBroken = true
    }
  }
  if (!worker) return Promise.resolve(null)
  const w = worker
  return new Promise((resolve) => {
    const id = ++seq
    const timer = structural ? setTimeout(() => restart(w), STRUCTURAL_TIMEOUT_MS) : 0
    pending.set(id, (r) => {
      clearTimeout(timer)
      resolve(r)
    })
    w.postMessage({ id, lines, structural })
  })
}

function restart(w: Worker) {
  if (worker !== w) return
  w.terminate()
  worker = null
  const waiting = [...pending.values()]
  pending.clear()
  for (const resolve of waiting) resolve(null)
}

function inputOf(lines: DiffLine[]): InputLine[] {
  return lines.map(({ kind, text, hunk, oldNo, newNo }) => ({ kind, text, hunk, oldNo, newNo }))
}

function structuralAllowed(input: DifftasticInput | null): input is DifftasticInput {
  if (!input) return false
  if (input.oldText.length + input.newText.length > STRUCTURAL_MAX_CHARS) return false
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
  return !conn?.saveData && typeof DecompressionStream !== 'undefined'
}

function remember(key: string, value: SemDiff) {
  cache.delete(key)
  cache.set(key, value)
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
}

export function useSemanticDiff(lines: DiffLine[], key: string | null, structural: DifftasticInput | null): SemDiff | null {
  const cached = key ? cache.get(key) : undefined
  const sync = useMemo(
    () => (cached || lines.length > SYNC_LIMIT ? null : safe(() => computeSemDiff(inputOf(lines)))),
    [lines, cached],
  )
  const [async, setAsync] = useState<{ lines: DiffLine[]; key: string | null; result: SemDiff | null } | null>(null)
  const wantStructural = structuralAllowed(structural) && !(key && unstructured.has(key))
  useEffect(() => {
    if (cached) return
    if (lines.length <= SYNC_LIMIT && !wantStructural) return
    let alive = true
    inWorker(inputOf(lines), wantStructural ? structural : null).then((reply) => {
      if (key && wantStructural && !reply?.structural) unstructured.add(key)
      if (!reply?.result) return
      if (key && reply.structural) remember(key, reply.result)
      if (alive) setAsync({ lines, key, result: reply.result })
    })
    return () => {
      alive = false
    }
  }, [lines, key, cached, wantStructural, structural])
  if (cached) return cached
  const fresh = async?.lines === lines && async.key === key ? async.result : null
  return fresh ?? sync
}

function safe<T>(f: () => T): T | null {
  try {
    return f()
  } catch {
    return null
  }
}
