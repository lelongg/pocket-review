import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useSearchParams } from 'react-router-dom'
import { getToken, restAll } from '../api/client'
import type { PullFile } from '../api/types'
import type { NavClient } from './client'
import type { CodeTap, NavContext } from './index'
import { NavSheet, type NavActions, type NavView } from './NavSheet'
import type { ChangedFile, IndexProgress, Loc, Side, TapRequest } from './protocol'
import { navigable } from './words'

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
    const start = () =>
      loadClient().then((c) => {
        if (!alive) return
        c.init({ token: getToken(), owner: prRef.owner, repo: prRef.repo, headSha, baseSha, changed: changedRef.current })
        setClient(c)
      })
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }
    if (w.requestIdleCallback) w.requestIdleCallback(start, { timeout: 2500 })
    else setTimeout(start, 600)
    return () => {
      alive = false
    }
  }, [prRef.owner, prRef.repo, headSha, baseSha])

  useEffect(() => {
    if (client && changed.length) client.changed(changed)
  }, [client, changed])

  const progress = useSyncExternalStore(
    client ? (fn) => client.subscribe(fn) : noProgress,
    () => client?.progress,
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
            c.init({ token: getToken(), owner: prRef.owner, repo: prRef.repo, headSha, baseSha, changed: changedRef.current })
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

  const onCodeTap = useCallback(
    (tap: CodeTap): boolean => {
      let { word, column } = tap
      if (word.startsWith('$') && word.length > 1) {
        word = word.slice(1)
        column += 1
      }
      if (!navigable(tap.path, word)) return false
      pushTap({ path: tap.path, side: tap.side, line: tap.line, column, word }, true)
      return true
    },
    [pushTap],
  )

  const loadPeek = useCallback(
    (key: number, side: Side, path: string, line: number, before: number, after: number) => {
      loadClient()
        .then((c) => c.peek(side, path, line, before, after))
        .then(
          (data) => update(key, { data, error: undefined }),
          (e: Error) => update(key, { error: e.message }),
        )
    },
    [update],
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
          { kind: 'peek', key, side: loc.side, path: loc.path, line: loc.line, column: loc.column, endColumn: loc.endColumn, before: 12, after: 28 },
        ])
        loadPeek(key, loc.side, loc.path, loc.line, 12, 28)
      },
      goTo,
      tap: (tap) => {
        if (navigable(tap.path, tap.word)) pushTap(tap, false)
      },
      back: () => setStack((s) => s.slice(0, -1)),
      close: () => {
        setOpen(false)
        setStack([])
      },
      setTab: (key, tab) => update(key, { tab }),
      more: (view, dir) => {
        const before = dir === 'up' ? view.before + 40 : view.before
        const after = dir === 'down' ? view.after + 60 : view.after
        update(view.key, { before, after })
        loadPeek(view.key, view.side, view.path, view.line, before, after)
      },
      retry: (view) => {
        update(view.key, { error: undefined, res: undefined })
        runResolve(view.key, view.tap)
      },
    }),
    [prPaths, goTo, loadPeek, pushTap, update, runResolve],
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

  const sheet = open && top ? <NavSheet stack={stack} actions={actions} progress={sideProgress} /> : null
  return { onCodeTap, sheet }
}
