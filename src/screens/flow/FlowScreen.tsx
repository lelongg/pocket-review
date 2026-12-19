import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { get as idbGet, set as idbSet } from 'idb-keyval'
import { rest as clientRest } from '../../api/client'
import { useViewer } from '../../api/viewer'
import { ErrorBox } from '../../components/ErrorBox'
import { Icon } from '../../components/Icon'
import { TopBar } from '../../components/TopBar'
import { useMyRepos } from '../actions/api'
import { formatLocation, parseConfig, parseLocation, saveLocation, savedLocation, stages, type Config, type ConfigLocation, type FlowConfig } from './config'
import { loadFlow, type FlowData, type Progress, type PullRequest } from './load'
import { compare, currentSoak, daysBetween, descendingByDefault, isAlert, isStale, nestEmbedded, stageText, summarize, furthestStep, type SortKey } from './model'
import { configureSource, forgetFresh } from './source'
import { FlowDetail } from './FlowDetail'
import { RobotsView } from './RobotsView'
import './Flow.css'

configureSource(clientRest, { get: (k) => idbGet(k), set: (k, v) => idbSet(k, v) })

function useFlowConfig(location: ConfigLocation | null) {
  return useQuery({
    queryKey: ['flow-config', location && formatLocation(location)],
    enabled: !!location,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const l = location as ConfigLocation
      const text = await clientRest<string>(`/repos/${l.owner}/${l.repo}/contents/${l.path.split('/').map(encodeURIComponent).join('/')}${l.ref ? `?ref=${encodeURIComponent(l.ref)}` : ''}`, {
        accept: 'application/vnd.github.raw',
        text: true,
      })
      return parseConfig(text)
    },
  })
}

function useFlowData(flow: FlowConfig | undefined, config: Config | undefined) {
  const [progress, setProgress] = useState<Progress | null>(null)
  const query = useQuery({
    queryKey: ['flow-data', flow?.name, flow && JSON.stringify(flow)],
    enabled: !!flow && !!config,
    staleTime: 60_000,
    refetchInterval: (config?.refreshMinutes ?? 5) * 60_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      forgetFresh()
      try {
        return await loadFlow(flow as FlowConfig, config as Config, setProgress)
      } finally {
        setProgress(null)
      }
    },
  })
  return { ...query, progress }
}

type StageFilter = 'all' | 'none' | string

interface Filters {
  q: string
  mine: boolean
  inFlow: boolean
  alerts: boolean
  stage: StageFilter
  counts: boolean
  sort: SortKey
  desc: boolean
}

function useFilters(): [Filters, (patch: Partial<Filters>) => void] {
  const [params, setParams] = useSearchParams()
  const sort = (params.get('sort') as SortKey | null) ?? 'progress'
  const filters: Filters = {
    q: params.get('q') ?? '',
    mine: params.get('mine') === '1',
    inFlow: params.get('flow') === '1',
    alerts: params.get('alerts') === '1',
    stage: params.get('stage') ?? 'all',
    counts: params.get('counts') === '1',
    sort,
    desc: params.get('dir') ? params.get('dir') === 'desc' : descendingByDefault(sort),
  }
  const set = (patch: Partial<Filters>) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        const f = { ...filters, ...patch }
        const put = (k: string, v: string | null) => (v ? next.set(k, v) : next.delete(k))
        put('q', f.q || null)
        put('mine', f.mine ? '1' : null)
        put('flow', f.inFlow ? '1' : null)
        put('alerts', f.alerts ? '1' : null)
        put('stage', f.stage !== 'all' ? f.stage : null)
        put('counts', f.counts ? '1' : null)
        put('sort', f.sort !== 'progress' ? f.sort : null)
        put('dir', f.desc === descendingByDefault(f.sort) ? null : f.desc ? 'desc' : 'asc')
        return next
      },
      { replace: true },
    )
  }
  return [filters, set]
}

function ago(ms: number, now: number) {
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  return `${Math.floor(s / 3600)} h ago`
}

export function FlowScreen() {
  const [location, setLocation] = useState(savedLocation)
  const { name, number } = useParams()
  const navigate = useNavigate()
  const cfg = useFlowConfig(location)
  const config = cfg.data
  const flow = config?.flows.find((f) => f.name === name) ?? config?.flows[0]

  useEffect(() => {
    if (config && flow && name !== flow.name) navigate(`/flow/${encodeURIComponent(flow.name)}`, { replace: true })
  }, [config, flow, name, navigate])

  if (!location) return <FlowSetup onSet={setLocation} />
  return (
    <div className="flow-screen">
      {cfg.isError && (
        <>
          <TopBar back="/" title="Flow" subtitle={formatLocation(location)} />
          <main className="fl-main">
            <ErrorBox error={cfg.error} title="Couldn’t read the pr-flow configuration" onRetry={() => cfg.refetch()} />
            <button className="btn" onClick={() => (saveLocation(null), setLocation(null))}>
              Use another configuration
            </button>
          </main>
        </>
      )}
      {cfg.isPending && <TopBar back="/" title="Flow" subtitle="Reading the configuration…" />}
      {config && flow && <FlowBody key={flow.name} config={config} flow={flow} location={location} number={number ? Number(number) : null} onReset={() => (saveLocation(null), setLocation(null))} />}
    </div>
  )
}

function FlowBody({ config, flow, location, number, onReset }: { config: Config; flow: FlowConfig; location: ConfigLocation; number: number | null; onReset: () => void }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const data = useFlowData(flow, config)
  const viewer = useViewer()
  const [filters, setFilters] = useFilters()
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === 'robots' ? 'robots' : 'prs'
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  const nowS = now / 1000
  const me = viewer.data?.login
  const isMine = useCallback((pr: PullRequest) => pr.author === me || config.alsoMine.includes(pr.author), [me, config.alsoMine])
  const d = data.data ?? data.progress?.partial

  const rows = useMemo(() => {
    if (!d) return []
    const needle = filters.q.trim().toLowerCase()
    const idx = d.pullRequests
      .map((_, i) => i)
      .filter((i) => {
        const pr = d.pullRequests[i]
        if (filters.alerts && !isAlert(flow, pr, config.staleAfterDays, nowS)) return false
        if (filters.stage !== 'all') {
          const step = furthestStep(flow, pr)
          if (filters.stage === 'none' ? step !== null : filters.stage.startsWith('!') ? step?.stage === filters.stage.slice(1) : step?.stage !== filters.stage) return false
        }
        if (filters.mine && !isMine(pr)) return false
        if (filters.inFlow && !pr.isInFlow) return false
        return !needle || pr.title.toLowerCase().includes(needle) || pr.author.toLowerCase().includes(needle) || `#${pr.number}`.includes(needle) || pr.headBranch.toLowerCase().includes(needle)
      })
    idx.sort((a, b) => {
      const o = compare(flow, config.staleAfterDays, nowS, filters.sort, d.pullRequests[a], d.pullRequests[b])
      return filters.desc ? -o : o
    })
    return nestEmbedded(d.pullRequests, idx)
  }, [d, filters, flow, config.staleAfterDays, nowS, isMine])

  const alerts = d ? d.pullRequests.filter((p) => isAlert(flow, p, config.staleAfterDays, nowS)).length : 0
  const selected = d && number !== null ? d.pullRequests.find((p) => p.number === number) : undefined
  const base = `/flow/${encodeURIComponent(flow.name)}`
  const search = params.toString() ? `?${params.toString()}` : ''
  const open = (n: number) => navigate(`${base}/${n}${search}`)
  const close = () => navigate(`${base}${search}`)
  const stageList = stages(flow)
  const sortKeys: { key: SortKey; label: string }[] = [
    { key: 'progress', label: 'Progress' },
    { key: 'number', label: 'Number' },
    { key: 'author', label: 'Author' },
    { key: 'title', label: 'Title' },
    ...(flow.branches.length ? [{ key: 'stage' as SortKey, label: 'Stage' }] : []),
    { key: 'soak', label: 'Since' },
    ...flow.deployments.targets.map((t, i) => ({ key: `target:${i}` as SortKey, label: t.name })),
  ]
  const busy = data.isFetching

  return (
    <>
      <TopBar
        back="/"
        title="Flow"
        subtitle={
          data.progress ? (
            <span className="fl-progress-text">
              {data.progress.step} · {data.progress.calls} requests
            </span>
          ) : d ? (
            `${flow.repository} · ${ago(d.loadedAt, now)}`
          ) : (
            flow.repository
          )
        }
        actions={
          <>
            <button className="icon-btn" aria-label="Refresh" title="Refresh" disabled={busy} onClick={() => qc.refetchQueries({ queryKey: ['flow-data', flow.name] })}>
              <Icon name="refresh" size={21} className={busy ? 'fl-spin' : undefined} />
            </button>
          </>
        }
      >
        {config.flows.length > 1 && (
          <nav className="fl-tabs" role="tablist">
            {config.flows.map((f) => (
              <Link key={f.name} role="tab" aria-selected={f.name === flow.name} className={`fl-tab${f.name === flow.name ? ' is-on' : ''}`} to={`/flow/${encodeURIComponent(f.name)}`}>
                {f.name}
                {f.name === flow.name && alerts > 0 && <span className="fl-tab-alerts">{alerts}</span>}
              </Link>
            ))}
          </nav>
        )}
        <div className="fl-filters">
          <label className="fl-search">
            <Icon name="search" size={16} className="fg-muted" />
            <input type="search" value={filters.q} placeholder="Title, author, #number" onChange={(e) => setFilters({ q: e.target.value })} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
          </label>
          <div className="fl-chips">
            <button className={`ac-chip${view === 'robots' ? ' is-on' : ''}`} onClick={() => setParams((p) => (view === 'robots' ? p.delete('view') : p.set('view', 'robots'), p), { replace: true })}>
              Robots
            </button>
            <button className={`ac-chip${filters.mine ? ' is-on' : ''}`} onClick={() => setFilters({ mine: !filters.mine })}>
              Mine
            </button>
            <button className={`ac-chip${filters.inFlow ? ' is-on' : ''}`} onClick={() => setFilters({ inFlow: !filters.inFlow })}>
              In the flow
            </button>
            <button className={`ac-chip${filters.alerts ? ' is-on fl-chip-danger' : ''}`} onClick={() => setFilters({ alerts: !filters.alerts })}>
              Alerts{alerts ? ` ${alerts}` : ''}
            </button>
            <label className={`ac-chip ac-select${filters.stage !== 'all' ? ' is-on' : ''}`}>
              <select value={filters.stage} onChange={(e) => setFilters({ stage: e.target.value })} aria-label="Stage">
                <option value="all">Every stage</option>
                {stageList.map((s) => (
                  <option key={s} value={s}>
                    {s} only
                  </option>
                ))}
                {stageList.length > 1 && <option value={`!${stageList[stageList.length - 1]}`}>Not in {stageList[stageList.length - 1]}</option>}
                <option value="none">In no stage</option>
              </select>
              <Icon name="chevronDown" size={14} />
            </label>
            <label className={`ac-chip ac-select${filters.sort !== 'progress' ? ' is-on' : ''}`}>
              <select value={filters.sort} onChange={(e) => setFilters({ sort: e.target.value as SortKey, desc: descendingByDefault(e.target.value as SortKey) })} aria-label="Sort">
                {sortKeys.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
              <Icon name="chevronDown" size={14} />
            </label>
            <button className="ac-chip" aria-label={filters.desc ? 'Descending' : 'Ascending'} onClick={() => setFilters({ desc: !filters.desc })}>
              {filters.desc ? '↓' : '↑'}
            </button>
            <button className={`ac-chip${filters.counts ? ' is-on' : ''}`} onClick={() => setFilters({ counts: !filters.counts })}>
              {filters.counts ? 'k/n' : 'Days'}
            </button>
          </div>
        </div>
      </TopBar>
      <main className="fl-main">
        {data.isError && <ErrorBox error={data.error} title="Couldn’t load the flow" onRetry={() => data.refetch()} />}
        {!d && data.isPending && <Loading progress={data.progress} />}
        {d?.partial && (
          <div className="fl-partial">
            <div className="fl-loading-bar">
              <span />
            </div>
            <p className="muted">Still reading the deployment history: the days fill in as it goes, and merged pull requests come after prod.</p>
          </div>
        )}
        {d && view === 'prs' && (
          <>
            <p className="fl-legend muted">
              {new Set(rows.map(([i]) => i)).size} of {d.pullRequests.length}: open pull requests, and merged ones until {flow.keepInProdDays} d after reaching prod
            </p>
            <div className={`fl-table${flow.branches.length ? '' : ' no-stage'}`} style={{ ['--fl-targets' as string]: flow.deployments.targets.length }}>
              <div className="fl-head" role="row">
                <span>PR</span>
                <span>Author</span>
                <span>Title</span>
                {flow.branches.length > 0 && <span>Stage</span>}
                <span>Since</span>
                {flow.deployments.targets.map((t) => (
                  <span key={t.name}>{t.name}</span>
                ))}
              </div>
              {rows.map(([i, depth], k) => (
                <Row key={`${i}-${k}`} pr={d.pullRequests[i]} depth={depth} flow={flow} config={config} now={nowS} counts={filters.counts} onOpen={open} />
              ))}
              {!rows.length && <p className="fl-empty muted">No pull request matches.</p>}
            </div>
            <Footer d={d} flow={flow} location={location} onReset={onReset} />
          </>
        )}
        {d && view === 'robots' && <RobotsView data={d} flow={flow} visible={new Set(rows.map(([i]) => i))} now={nowS} onOpen={open} />}
      </main>
      {d && selected && <FlowDetail pr={selected} data={d} flow={flow} config={config} now={nowS} onClose={close} onOpen={open} />}
    </>
  )
}

function Footer({ d, flow, location, onReset }: { d: FlowData; flow: FlowConfig; location: ConfigLocation; onReset: () => void }) {
  const truncated = d.targets.filter((t) => t.truncated).map((t) => t.name)
  return (
    <footer className="fl-footer muted">
      {truncated.length > 0 && <p>History of {truncated.join(', ')} read back 180 days: older pins are not counted.</p>}
      <p>
        Configuration: {formatLocation(location)} · {flow.deployments.repository} · {d.calls} requests ·{' '}
        <button className="link-btn" onClick={onReset}>
          change
        </button>
      </p>
    </footer>
  )
}

function Loading({ progress }: { progress: Progress | null }) {
  return (
    <div className="fl-loading card">
      <div className="fl-loading-bar">
        <span />
      </div>
      <p>{progress ? progress.step : 'Starting'}…</p>
      <p className="muted">
        {progress ? `${progress.calls} requests so far. ` : ''}The first load reads the deployment history and caches it, later ones only read what changed.
      </p>
    </div>
  )
}

function DeploymentCell({ pins, counts, now }: { pins: (import('./load').Pin | null)[]; counts: boolean; now: number }) {
  const s = summarize(pins)
  if (s.kind === 'absent') return <span className="fl-cell muted">·</span>
  if (s.kind === 'partial') return <span className="fl-cell tone-warning">{counts ? `${s.deployed}/${s.total}` : `${daysBetween(s.first.timestamp, now)} d`}</span>
  return <span className="fl-cell tone-success">{counts ? `${pins.length}/${pins.length}` : `${daysBetween(s.first.timestamp, now)} d`}</span>
}

function Row({ pr, depth, flow, config, now, counts, onOpen }: { pr: PullRequest; depth: number; flow: FlowConfig; config: Config; now: number; counts: boolean; onOpen: (n: number) => void }) {
  const stage = stageText(flow, pr)
  const soak = currentSoak(flow, pr)
  const stale = !!soak && isStale(flow, pr, soak, config.staleAfterDays, now)
  return (
    <button className={`fl-row${depth ? ' is-nested' : ''}`} style={{ ['--depth' as string]: depth }} onClick={() => onOpen(pr.number)}>
      <span className="fl-num muted">#{pr.number}</span>
      <span className="fl-author">{pr.author}</span>
      <span className="fl-title">
        {depth > 0 && <span className="fl-tree muted">└ </span>}
        {pr.stackedOn !== null && pr.isBehindBase && <span className="tone-warning">behind #{pr.stackedOn} </span>}
        {pr.overlaps.length > 0 && <span className="tone-warning fl-overlap">⚠ {pr.overlaps.length} </span>}
        {pr.isDraft && <em className="muted">draft </em>}
        {pr.isMerged && <em className="tone-done">merged </em>}
        <span className={pr.isDraft ? 'muted' : undefined}>{pr.title}</span>
      </span>
      {flow.branches.length > 0 && <span className={`fl-stage tone-${stage.tone}`}>{stage.text}</span>}
      <span className={`fl-soak${stale ? ' tone-danger is-stale' : ''}`}>{soak ? `${stale ? '! ' : ''}${daysBetween(soak.entered.timestamp, now)} d` : <span className="muted">·</span>}</span>
      <span className="fl-targets">
        {flow.deployments.targets.map((t, ti) => (
          <span key={t.name} className="fl-target">
            <span className="fl-target-name muted">{t.name}</span>
            <DeploymentCell pins={pr.deployments[ti] ?? []} counts={counts} now={now} />
          </span>
        ))}
      </span>
    </button>
  )
}

function FlowSetup({ onSet }: { onSet: (l: ConfigLocation) => void }) {
  const [value, setValue] = useState('')
  const repos = useMyRepos()
  const parsed = parseLocation(value)
  const guesses = (repos.data ?? []).filter((r) => r.name === 'pr-flow').map((r) => `${r.full_name}/config.toml`)
  const input = useRef<HTMLInputElement>(null)
  const use = (l: ConfigLocation | null) => {
    if (!l) return
    saveLocation(l)
    onSet(l)
  }
  return (
    <div className="flow-screen">
      <TopBar back="/" title="Flow" subtitle="Where each pull request stands in the test flow" />
      <main className="fl-main fl-setup">
        <section className="card fl-setup-card">
          <h2 className="ck-h2">pr-flow configuration</h2>
          <p className="muted">
            This screen reads the same <code>config.toml</code> as pr-flow: the repositories, their branches, robots and clusters. Point it at that file on GitHub, it is read with your account.
          </p>
          {guesses.map((g) => (
            <button key={g} className="fl-guess" onClick={() => use(parseLocation(g))}>
              <Icon name="file" size={16} className="fg-muted" />
              <span>{g}</span>
              <Icon name="chevronRight" size={16} className="fg-muted" />
            </button>
          ))}
          <form
            className="ac-picker-form"
            onSubmit={(e) => {
              e.preventDefault()
              use(parsed)
            }}
          >
            <Icon name="file" size={18} className="fg-muted" />
            <input
              ref={input}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="owner/repo/config.toml or a GitHub link"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
            />
          </form>
          <button className="btn btn-primary" disabled={!parsed} onClick={() => use(parsed)}>
            Use this file
          </button>
        </section>
      </main>
    </div>
  )
}
