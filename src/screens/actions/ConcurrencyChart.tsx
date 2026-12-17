import { useEffect, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import * as echarts from 'echarts/core'
import { CustomChart } from 'echarts/charts'
import { DataZoomComponent, GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { CustomSeriesRenderItemAPI, CustomSeriesRenderItemParams, CustomSeriesRenderItemReturn } from 'echarts/types/dist/shared'
import { formatSeconds } from '../ci/analysis'
import type { RepoRef } from './api'
import type { Member, Slot } from './scheduling'

echarts.use([CustomChart, GridComponent, DataZoomComponent, TooltipComponent, CanvasRenderer])

type Kind = 'wait' | 'hold' | 'blocked' | 'done' | 'failed' | 'cancelled'

interface Seg {
  lane: number
  from: number
  to: number
  kind: Kind
  m: Member
}

const ms = (s: string | null | undefined) => (s ? +new Date(s) : NaN)
const ROW = 18

function heldFrom(m: Member) {
  if (m.job) return ms(m.job.started_at)
  return ms(m.run.run_started_at)
}

function segments(m: Member, lane: number, now: number): Seg[] {
  const created = ms(m.created_at)
  const status = m.status
  const end = status === 'completed' ? ms(m.job?.completed_at ?? m.run.updated_at) : now
  if (status === 'completed') {
    if (m.conclusion === 'cancelled') return [{ lane, from: created, to: end, kind: 'cancelled', m }]
    if (m.conclusion === 'skipped') return []
    const start = heldFrom(m)
    const out: Seg[] = []
    if (start > created + 1000) out.push({ lane, from: created, to: start, kind: 'wait', m })
    out.push({ lane, from: Number.isFinite(start) ? start : created, to: end, kind: m.conclusion === 'failure' ? 'failed' : 'done', m })
    return out
  }
  if (status === 'in_progress' || status === 'queued') {
    const start = heldFrom(m)
    const out: Seg[] = []
    const s = Number.isFinite(start) ? start : created
    if (s > created + 1000) out.push({ lane, from: created, to: s, kind: 'wait', m })
    out.push({ lane, from: s, to: now, kind: m.blockedBy ? 'blocked' : 'hold', m })
    return out
  }
  return [{ lane, from: created, to: now, kind: 'wait', m }]
}

function color(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888'
}

const label = (m: Member) => (m.job ? `${m.run.name} › ${m.job.name}` : m.run.name)

export function ConcurrencyChart({ repo, slots, titles, now, bottleneck }: { repo: RepoRef; slots: Slot[]; titles: string[]; now: number; bottleneck: Set<Slot> }) {
  const el = useRef<HTMLDivElement>(null)
  const chart = useRef<echarts.ECharts | null>(null)
  const userZoomed = useRef(false)
  const navigate = useNavigate()
  const { segs, links, start, rows } = useMemo(() => {
    const rows: { slot: number; title: string | null }[] = []
    const rowOf = new Map<Member, number>()
    const segs: Seg[] = []
    slots.forEach((s, i) => {
      rows.push({ slot: i, title: titles[i] })
      const ends: number[] = []
      const base = rows.length
      const spans = s.all
        .filter((m) => m.status !== 'completed')
        .map((m) => ({ m, segs: segments(m, 0, now) }))
        .filter((x) => x.segs.length)
        .map((x) => ({ ...x, from: Math.min(...x.segs.map((g) => g.from)), to: Math.max(...x.segs.map((g) => g.to)) }))
        .sort((a, b) => Number(s.holders.includes(b.m)) - Number(s.holders.includes(a.m)) || a.from - b.from)
      for (const x of spans) {
        let r = ends.findIndex((e) => e < x.from)
        if (r < 0) {
          r = ends.length
          ends.push(0)
          rows.push({ slot: i, title: null })
        }
        ends[r] = x.to
        rowOf.set(x.m, base + r)
        for (const g of x.segs) segs.push({ ...g, lane: base + r })
      }
    })
    const links = slots.flatMap((s) =>
      s.holders
        .filter((h) => h.blockedBy)
        .map((h) => {
          const mine = h.blockedBy!.slot.all.find((m) => m.kind === 'job' && m.run.id === h.run.id)
          return { from: rowOf.get(h) ?? -1, to: mine ? (rowOf.get(mine) ?? -1) : -1 }
        })
        .filter((l) => l.from >= 0 && l.to >= 0),
    )
    const live = segs.filter((g) => g.to >= now - 1000).map((g) => g.from)
    const start = Math.min(...(live.length ? live : segs.map((g) => g.from))) - 60_000
    return { segs, links, start, rows }
  }, [slots, titles, now])

  useEffect(() => {
    if (!el.current) return
    const c = echarts.init(el.current, undefined, { renderer: 'canvas' })
    chart.current = c
    const zr = c.getZr()
    const touched = () => { userZoomed.current = true }
    zr.on('mousewheel', touched)
    zr.on('mousedown', touched)
    const ro = new ResizeObserver(() => c.resize())
    ro.observe(el.current)
    return () => {
      ro.disconnect()
      c.dispose()
      chart.current = null
    }
  }, [])

  useEffect(() => {
    const c = chart.current
    if (!c) return
    c.off('click')
    c.on('click', (p) => {
      const seg = segs[p.dataIndex as number]
      if (p.seriesIndex === 0 && seg) navigate(`/${repo.owner}/${repo.repo}/actions/runs/${seg.m.run.id}${seg.m.job ? `?job=${seg.m.job.id}` : ''}`)
    })
  }, [segs, navigate, repo])

  useEffect(() => {
    const c = chart.current
    if (!c) return
    const fg = color('--fg')
    const muted = color('--fg-muted')
    const danger = color('--danger')
    const warning = color('--warning')
    const success = color('--success')
    const border = color('--border')
    const fill: Record<Kind, string> = { wait: danger, hold: warning, blocked: warning, done: success, failed: danger, cancelled: muted }
    const renderBar = (params: CustomSeriesRenderItemParams, api: CustomSeriesRenderItemAPI): CustomSeriesRenderItemReturn => {
      const seg = segs[params.dataIndex]
      const a = api.coord([seg.from, seg.lane])
      const b = api.coord([seg.to, seg.lane])
      const h = seg.kind === 'wait' || seg.kind === 'blocked' ? 5 : 11
      const y = a[1] - h / 2
      const cs = params.coordSys as unknown as { x: number; y: number; width: number; height: number }
      const shape = echarts.graphic.clipRectByRect(
        { x: a[0], y, width: Math.max(2, b[0] - a[0]), height: h },
        { x: cs.x, y: cs.y, width: cs.width, height: cs.height },
      )
      if (!shape) return null
      const style =
        seg.kind === 'wait'
          ? { fill: danger, opacity: 0.45 }
          : seg.kind === 'cancelled'
            ? { fill: 'transparent', stroke: muted, lineWidth: 1, lineDash: [3, 2] }
            : seg.kind === 'blocked'
              ? { fill: danger, opacity: 0.45 }
              : seg.kind === 'done' || seg.kind === 'failed'
                ? { fill: fill[seg.kind], opacity: 0.55 }
                : { fill: fill[seg.kind] }
      return { type: 'rect', shape: { ...shape, r: 3 }, style }
    }
    const renderLink = (params: CustomSeriesRenderItemParams, api: CustomSeriesRenderItemAPI): CustomSeriesRenderItemReturn => {
      const l = links[params.dataIndex]
      const a = api.coord([now, l.from])
      const b = api.coord([now, l.to])
      return {
        type: 'line',
        shape: { x1: a[0] - 4, y1: a[1], x2: b[0] - 4, y2: b[1] },
        style: { stroke: danger, lineWidth: 1.5, lineDash: [4, 3] },
      }
    }
    c.setOption(
      {
        animation: false,
        grid: { left: 8, right: 12, top: 8, bottom: 52 },
        tooltip: {
          trigger: 'item',
          confine: true,
          formatter: (p: { seriesIndex: number; dataIndex: number }) => {
            if (p.seriesIndex !== 0) return 'Blocked by the job queue it points to'
            const s = segs[p.dataIndex]
            const what = { wait: 'waiting', hold: 'holds the slot', blocked: 'waiting: its job is queued in the queue the dashed line points to', done: 'held the slot', failed: 'held the slot, failed', cancelled: 'cancelled by a newer run' }[s.kind]
            return `<b>${label(s.m)}</b><br/>${s.m.run.head_branch} · ${what}<br/>${formatSeconds((s.to - s.from) / 1000)}`
          },
        },
        xAxis: {
          type: 'time',
          min: Math.min(...segs.map((g) => g.from)) - 60_000,
          max: now + 30_000,
          axisLabel: { color: muted, fontSize: 10, hideOverlap: true },
          axisLine: { lineStyle: { color: border } },
          splitLine: { show: true, lineStyle: { color: border, opacity: 0.4 } },
        },
        yAxis: {
          type: 'category',
          inverse: true,
          data: rows.map((r) => r.title ?? ''),
          axisTick: { show: false },
          axisLine: { show: false },
          splitLine: { show: true, interval: (i: number) => i > 0 && rows[i].title !== null, lineStyle: { color: border, opacity: 0.7 } },
          axisLabel: {
            inside: true,
            interval: 0,
            fontSize: 11,
            fontWeight: 600,
            color: (_: unknown, i: number) => (bottleneck.has(slots[rows[i].slot]) ? danger : fg),
            formatter: (v: string) => v,
          },
          z: 10,
        },
        dataZoom: userZoomed.current ? undefined : [
          { type: 'inside', xAxisIndex: 0, filterMode: 'weakFilter', startValue: start, endValue: now + 30_000, zoomOnMouseWheel: true, moveOnMouseMove: true, moveOnMouseWheel: false },
          { type: 'slider', xAxisIndex: 0, filterMode: 'weakFilter', height: 18, bottom: 8, startValue: start, endValue: now + 30_000, labelFormatter: '', borderColor: border, fillerColor: 'rgba(127,127,127,0.15)' },
        ],
        series: [
          { type: 'custom', renderItem: renderBar, encode: { x: [0, 1], y: 2 }, data: segs.map((g) => [g.from, g.to, g.lane]), clip: true },
          { type: 'custom', renderItem: renderLink, data: links.map((l) => [now, l.from, l.to]), silent: false, z: 5 },
        ],
      },
      { notMerge: false, replaceMerge: ['series'] },
    )
  }, [segs, links, rows, now, start, slots, bottleneck])

  return <div ref={el} className="sc-cchart" style={{ height: rows.length * ROW + 64 }} />
}
