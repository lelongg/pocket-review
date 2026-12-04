import { useEffect, useMemo, useState } from 'react'
import type { DiffLine } from '../patch'
import { computeSemDiff, type InputLine, type SemDiff } from './engine'

const SYNC_LIMIT = 1500

let worker: Worker | null = null
let seq = 0
const pending = new Map<number, (r: SemDiff | null) => void>()

function inWorker(lines: InputLine[]): Promise<SemDiff | null> {
  try {
    worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  } catch {
    return Promise.resolve(computeSemDiff(lines))
  }
  worker.onmessage = (e: MessageEvent<{ id: number; result: SemDiff | null }>) => {
    pending.get(e.data.id)?.(e.data.result)
    pending.delete(e.data.id)
  }
  return new Promise((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    worker!.postMessage({ id, lines })
  })
}

function inputOf(lines: DiffLine[]): InputLine[] {
  return lines.map(({ kind, text, hunk, oldNo, newNo }) => ({ kind, text, hunk, oldNo, newNo }))
}

export function useSemanticDiff(lines: DiffLine[]): SemDiff | null {
  const sync = useMemo(() => (lines.length <= SYNC_LIMIT ? safe(() => computeSemDiff(inputOf(lines))) : null), [lines])
  const [async, setAsync] = useState<{ lines: DiffLine[]; result: SemDiff | null } | null>(null)
  useEffect(() => {
    if (lines.length <= SYNC_LIMIT) return
    let alive = true
    inWorker(inputOf(lines)).then((result) => alive && setAsync({ lines, result }))
    return () => {
      alive = false
    }
  }, [lines])
  return sync ?? (async?.lines === lines ? async.result : null)
}

function safe<T>(f: () => T): T | null {
  try {
    return f()
  } catch {
    return null
  }
}
