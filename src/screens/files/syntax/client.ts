import { useEffect, useState } from 'react'
import type { SyntaxLang } from './languages'

export const MAX_HIGHLIGHT_CHARS = 500_000
export const MAX_HIGHLIGHT_LINES = 20_000

type Lines = string[] | null

interface Job {
  lang: SyntaxLang
  text: string
  resolve: (lines: Lines) => void
}

let worker: Worker | null = null
let workerBroken = typeof Worker === 'undefined'
let seq = 0
const jobs = new Map<number, Job>()
const cache = new Map<string, Promise<Lines>>()
const CACHE_SIZE = 40

function onMainThread(lang: SyntaxLang, text: string): Promise<Lines> {
  return import('./engine').then((m) => m.highlightLines(lang, text)).catch(() => null)
}

function breakWorker() {
  workerBroken = true
  worker?.terminate()
  worker = null
  const pending = [...jobs.values()]
  jobs.clear()
  for (const j of pending) onMainThread(j.lang, j.text).then(j.resolve)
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
  worker.onmessage = (e: MessageEvent<{ id: number; lines: Lines }>) => {
    const job = jobs.get(e.data.id)
    if (!job) return
    jobs.delete(e.data.id)
    job.resolve(e.data.lines)
  }
  worker.onerror = breakWorker
  worker.onmessageerror = breakWorker
  return worker
}

function run(lang: SyntaxLang, text: string): Promise<Lines> {
  const w = getWorker()
  if (!w) return onMainThread(lang, text)
  return new Promise((resolve) => {
    const id = ++seq
    jobs.set(id, { lang, text, resolve })
    w.postMessage({ id, lang, text })
  })
}

export function highlightFile(key: string, lang: SyntaxLang, text: string): Promise<Lines> {
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  const p = run(lang, text)
  cache.set(key, p)
  p.then((lines) => {
    if (!lines) cache.delete(key)
  })
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
  return p
}

export function tooBigToHighlight(text: string, lineCount: number): boolean {
  return text.length > MAX_HIGHLIGHT_CHARS || lineCount > MAX_HIGHLIGHT_LINES
}

export function useHighlightedLines(key: string | null, lang: SyntaxLang | null, text: string | undefined, lineCount: number): Lines {
  const [state, setState] = useState<{ key: string; lines: Lines } | null>(null)
  const enabled = !!key && !!lang && text != null && !tooBigToHighlight(text, lineCount)
  const engine = lang?.engine
  const id = lang?.id
  useEffect(() => {
    if (!enabled || !key || !engine || !id || text == null) return
    let alive = true
    highlightFile(key, { engine, id } as SyntaxLang, text).then((lines) => {
      if (alive) setState({ key, lines })
    })
    return () => {
      alive = false
    }
  }, [enabled, key, engine, id, text])
  return enabled && state?.key === key ? state.lines : null
}
