import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useSearchParams } from 'react-router-dom'
import { getToken, restAll } from '../api/client'
import type { PullFile } from '../api/types'
import type { NavClient } from './client'
import type { CodeTap, NavContext } from './index'
import { NavSheet, type NavActions, type NavView } from './NavSheet'
import type { ChangedFile, EngineStatus, IndexProgress, Loc, Side, TapRequest, WarmMode } from './protocol'
import { langForPath } from './engine/paths'
import { warmMode } from './warmMode'
import { useCodePrefs } from '../lib/codePrefs'
import { navigable } from './words'
import { codeSource, type CodeSource } from '../screens/files/codeSource'

let clientPromise: Promise<NavClient> | null = null

function loadClient(): Promise<NavClient> {
  clientPromise ??= import('./client').then((m) => m.navClient())
  return clientPromise
}

const noProgress = () => () => {}

export function useNav(ctx: NavContext) {
  const { prRef, baseSha, headSha } = ctx
  const [client, setClient] = useState<NavClient | null>(null)
  const [stack, setStack] = useState<NavView[]>([])
  const [open, setOpen] = useState(false)
  const keyRef = useRef(0)
  const [, setSearchParams] = useSearchParams()
  const { navStart } = useCodePrefs()
  const modeRef = useRef<WarmMode>('off')

  const files = useQuery({
    queryKey: ['pull', prRef.owner, prRef.repo, prRef.number, 'files'],
    queryFn: () => restAll<PullFile>(`/repos/${prRef.owner}/${prRef.repo}/pulls/${prRef.number}/files`, 30),
  })

  const changed = useMemo<ChangedFile[]>(
    () => (files.data ?? []).map((f) => ({ filename: f.filename, previous_filename: f.previous_filename, status: f.status })),
    [files.data],
  )

  const prPaths = useMemo(() => {
    const right = new Set<string>()
    const left = new Set<string>()
    for (const f of changed) {
      if (f.status !== 'removed') right.add(f.filename)
      if (f.status !== 'added') left.add(f.previous_filename ?? f.filename)
    }
    return { RIGHT: right, LEFT: left } as Record<Side, Set<string>>
  }, [changed])

  const changedRef = useRef(changed)
  useEffect(() => {
    changedRef.current = changed
  }, [changed])

  useEffect(() => {
    let alive = true
    let started = false
    const start = () =>
      Promise.all([loadClient(), warmMode(navStart)]).then(([c, warm]) => {
        if (!alive) return
        started = true
        modeRef.current = warm
        c.init({ token: getToken(), owner: prRef.owner, repo: prRef.repo, headSha, baseSha, changed: changedRef.current, warm })
        setClient(c)
      })
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }
    if (w.requestIdleCallback) w.requestIdleCallback(start, { timeout: 2500 })
    else setTimeout(start, 600)
    const connection = (navigator as Navigator & { connection?: EventTarget }).connection
    const onChange = () => {
      if (started) void start()
    }
    connection?.addEventListener('change', onChange)
    return () => {
      alive = false
      connection?.removeEventListener('change', onChange)
    }
  }, [prRef.owner, prRef.repo, headSha, baseSha, navStart])

  useEffect(() => {
    if (client && changed.length) client.changed(changed)
  }, [client, changed])

  const progress = useSyncExternalStore(
    client ? (fn) => client.subscribe(fn) : noProgress,
    () => client?.progress,
  )
  const engines = useSyncExternalStore(
    client ? (fn) => client.subscribe(fn) : noProgress,
    () => client?.engines,
  )

  const update = useCallback((key: number, patch: Partial<NavView>) => {
    setStack((s) => s.map((v) => (v.key === key ? ({ ...v, ...patch } as NavView) : v)))
  }, [])

  const loadRefs = useCallback(
    (key: number, c: NavClient, target: NonNullable<Extract<NavView, { kind: 'symbol' }>['res']>['target']) => {
      c.references(target).then(
        (refs) => update(key, { refs }),
        (e: Error) => update(key, { refsError: e.message }),
      )
    },
    [update],
  )

  const runResolve = useCallback(
    (key: number, tap: TapRequest) => {
      loadClient()
        .then(async (c) => {
          if (!client) {
            c.init({ token: getToken(), owner: prRef.owner, repo: prRef.repo, headSha, baseSha, changed: changedRef.current, warm: modeRef.current })
            setClient(c)
          }
          const res = await c.resolve(tap)
          update(key, { res, error: undefined, refs: undefined })
          loadRefs(key, c, res.target)
        })
        .catch((e: Error) => update(key, { error: e.message }))
    },
    [client, prRef.owner, prRef.repo, headSha, baseSha, update, loadRefs],
  )

  const pushTap = useCallback(
    (tap: TapRequest, reset: boolean) => {
      const key = ++keyRef.current
      const view: NavView = { kind: 'symbol', key, tap, tab: 'def' }
      setStack((s) => (reset ? [view] : [...s, view]))
      setOpen(true)
      runResolve(key, tap)
    },
    [runResolve],
  )

  const tapAt = useCallback(
    (tap: CodeTap, reset: boolean): boolean => {
      let { word, column } = tap
      if (word.startsWith('$') && word.length > 1) {
        word = word.slice(1)
        column += 1
      }
      if (!navigable(tap.path, word)) return false
      pushTap({ path: tap.path, side: tap.side, line: tap.line, column, word }, reset)
      return true
    },
    [pushTap],
  )

  const onCodeTap = useCallback((tap: CodeTap) => tapAt(tap, true), [tapAt])

  const sources = useRef(new Map<string, Promise<CodeSource>>())
  const source = useCallback(
    (side: Side, path: string): Promise<CodeSource> => {
      const scope = `${prRef.owner}/${prRef.repo}@${side === 'LEFT' ? baseSha : headSha}`
      const id = `${scope}:${path}`
      const cache = sources.current
      let p = cache.get(id)
      if (!p) {
        p = loadClient()
          .then((c) => c.peek(side, path, 1, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER))
          .then((r) => codeSource(scope, path, r.lines.join('\n')))
        cache.set(id, p)
        p.catch(() => cache.delete(id))
        while (cache.size > 60) cache.delete(cache.keys().next().value!)
      }
      return p
    },
    [prRef.owner, prRef.repo, headSha, baseSha],
  )

  const loadPeek = useCallback(
    (key: number, side: Side, path: string) => {
      source(side, path).then(
        (src) => update(key, { src, error: undefined }),
        (e: Error) => update(key, { error: e.message }),
      )
    },
    [update, source],
  )

  const goTo = useCallback(
    (side: Side, path: string, line: number) => {
      setOpen(false)
      setStack([])
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        next.set('file', path)
        next.set('line', String(Math.max(1, line)))
        next.set('side', side === 'LEFT' ? 'L' : 'R')
        return next
      })
    },
    [setSearchParams],
  )

  const actions: NavActions = useMemo(
    () => ({
      inPr: (side, path) => prPaths[side].has(path),
      open: (loc: Pick<Loc, 'side' | 'path' | 'line'> & { column?: number; endColumn?: number }, peek?: boolean) => {
        if (!peek && prPaths[loc.side].has(loc.path)) {
          goTo(loc.side, loc.path, loc.line)
          return
        }
        const key = ++keyRef.current
        setStack((s) => [
          ...s,
          { kind: 'peek', key, side: loc.side, path: loc.path, line: loc.line, column: loc.column, endColumn: loc.endColumn },
        ])
        loadPeek(key, loc.side, loc.path)
      },
      goTo,
      tap: (tap) => tapAt(tap, false),
      source,
      back: () => setStack((s) => s.slice(0, -1)),
      close: () => {
        setOpen(false)
        setStack([])
      },
      setTab: (key, tab) => update(key, { tab }),
      retry: (view) => {
        update(view.key, { error: undefined, res: undefined })
        runResolve(view.key, view.tap)
      },
    }),
    [prPaths, goTo, loadPeek, tapAt, source, update, runResolve],
  )

  const top = stack[stack.length - 1]
  const topSide: Side = top ? (top.kind === 'symbol' ? top.tap.side : top.side) : 'RIGHT'
  const sideProgress: IndexProgress | undefined = progress?.[topSide]

  const retried = useRef(new Set<number>())
  useEffect(() => {
    if (!top || top.kind !== 'symbol' || !sideProgress || sideProgress.running || !client) return
    if (retried.current.has(top.key)) return
    if (top.res?.partial) {
      retried.current.add(top.key)
      runResolve(top.key, top.tap)
    } else if (top.res && top.refs?.partial) {
      retried.current.add(top.key)
      loadRefs(top.key, client, top.res.target)
    }
  }, [top, sideProgress, client, runResolve, loadRefs])

  const topLang = top ? langForPath(top.kind === 'symbol' ? top.tap.path : top.path) : null
  const engine: EngineStatus | undefined = topLang ? Object.values(engines ?? {}).find((e) => e.langs.includes(topLang)) : undefined

  const upgraded = useRef(new Set<number>())
  useEffect(() => {
    if (!top || top.kind !== 'symbol' || engine?.state !== 'ready' || !top.res || top.res.via === 'lsp') return
    if (upgraded.current.has(top.key)) return
    upgraded.current.add(top.key)
    runResolve(top.key, top.tap)
  }, [top, engine?.state, runResolve])

  const sheet = open && top ? <NavSheet stack={stack} actions={actions} progress={sideProgress} engine={engine} /> : null
  return { onCodeTap, sheet }
}
