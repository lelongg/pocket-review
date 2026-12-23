import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useInbox, useMorePulls, type InboxPull } from '../api/inbox'
import { useViewer } from '../api/viewer'
import { usePrefetchPulls } from '../offline/prefetch'
import { Avatar } from '../components/Avatar'
import { ErrorBox } from '../components/ErrorBox'
import { Icon } from '../components/Icon'
import { PullToRefresh } from '../components/PullToRefresh'
import { TopBar } from '../components/TopBar'
import { InboxOpenSheet } from './InboxOpenSheet'
import { InboxRow, InboxRowSkeleton } from './InboxRow'
import { activeCount, tooBroad, viewQuery, type MeFilter } from './inbox/filters'
import { InboxFilterBar } from './inbox/InboxFilterBar'
import { foldKeys, groupPulls, type PullGroup } from './inbox/grouping'
import { useDrafts, useInboxViews, type InboxView } from './inbox/views'
import { ViewSheet } from './inbox/ViewSheet'
import { TabsSheet } from './inbox/TabsSheet'
import type { InboxFilters } from './inbox/filters'
import { useHotkeys } from '../lib/hotkeys'
import './Inbox.css'

const SECTION_KEY = 'pocket-review.inbox-section'

const EMPTY: Partial<Record<MeFilter, { title: string; text: string }>> = {
  review: { title: 'Inbox zero', text: 'Nobody is waiting on your review right now. New requests will land here.' },
  author: { title: 'No pull requests', text: 'Pull requests you open will show up here with their checks and reviews.' },
  others: { title: 'All quiet', text: 'Pull requests where you are mentioned, assigned or commenting will appear here.' },
  involved: { title: 'No activity', text: 'Pull requests you have touched will show up here.' },
}

function loadActive(): string {
  try {
    return localStorage.getItem(SECTION_KEY) ?? 'review'
  } catch {
    return 'review'
  }
}

function dedupe(pulls: InboxPull[]) {
  const seen = new Set<string>()
  return pulls.filter((p) => !seen.has(p.id) && !!seen.add(p.id))
}

function GroupSection({ group: g, folded, onToggle }: { group: PullGroup; folded: Set<string>; onToggle: (key: string) => void }) {
  const shut = folded.has(g.key)
  return (
    <section className="inbox-group" style={{ '--level': g.level } as CSSProperties}>
      {g.title && (
        <button type="button" className={`inbox-group-head${g.level ? ' is-sub' : ''}`} aria-expanded={!shut} onClick={() => onToggle(g.key)}>
          <Icon name={shut ? 'chevronRight' : 'chevronDown'} size={14} />
          {g.color && <span className="label-chip-dot" style={{ background: `#${g.color}` }} />}
          <span className="inbox-group-title">{g.title}</span>
          <span className="inbox-group-count">{g.count}</span>
        </button>
      )}
      {!shut && g.groups.map((c) => <GroupSection key={c.key} group={c} folded={folded} onToggle={onToggle} />)}
      {!shut &&
        g.nodes
          .filter((n) => !n.ancestors.some((a) => folded.has(`stack:${g.key}:${a}`)))
          .map((n) => {
            const key = `stack:${g.key}:${n.pull.id}`
            return (
              <InboxRow
                key={`${g.key}:${n.pull.id}`}
                pull={n.pull}
                depth={n.depth}
                fold={n.kids ? { shut: folded.has(key), count: n.kids, onToggle: () => onToggle(key) } : undefined}
              />
            )
          })}
    </section>
  )
}

export function Inbox() {
  const viewer = useViewer()
  const { views, setViews, add: addView, update: updateView, remove: removeView, restoreDefaults } = useInboxViews()
  const [tabsSheet, setTabsSheet] = useState(false)
  const shown = views.filter((v) => !v.hidden)
  const [stored, setActive] = useState<string>(loadActive)
  const view = shown.find((v) => v.id === stored) ?? shown[0] ?? views[0]
  const active = view.id
  const [drafts, setDrafts] = useDrafts()
  const live = (v: InboxView) => drafts[v.id] ?? v.filters
  const filters = live(view)
  const setFilters = (f: InboxFilters) => setDrafts((d) => ({ ...d, [view.id]: f }))
  const saveFilters = () => {
    updateView(view.id, { filters })
    setDrafts((d) => {
      const next = { ...d }
      delete next[view.id]
      return next
    })
  }
  const tabs = useInbox(shown.map((v) => ({ id: v.id, query: tooBroad(live(v)) ? null : viewQuery(live(v)) })))
  const current = tabs[view.id]
  const broad = tooBroad(filters)
  const [viewSheet, setViewSheet] = useState<'new' | 'edit' | null>(null)

  useEffect(() => {
    document.querySelector('.inbox-tab.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, views.length])
  const [openSheet, setOpenSheet] = useState(false)
  const [folded, setFolded] = useState<Set<string>>(() => new Set())
  const [params, setParams] = useSearchParams()
  const shared = params.get('open')

  function select(id: string) {
    setActive(id)
    window.scrollTo({ top: 0 })
    try {
      localStorage.setItem(SECTION_KEY, id)
    } catch {
      void 0
    }
  }

  function toggle(key: string) {
    setFolded((cur) => {
      const next = new Set(cur)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const [moreOn, setMoreOn] = useState<string | null>(null)
  const viewQ = broad ? null : viewQuery(filters)
  const grouped = filters.group.length > 0
  const more = useMorePulls(viewQ, current?.data?.next ?? null, moreOn === viewQ || grouped)
  const first = current?.data
  const extra = more.data?.pages.flatMap((p) => p.pulls) ?? []
  const data = first && { count: first.count, pulls: extra.length ? dedupe([...first.pulls, ...extra]) : first.pulls }
  const hasMore = !!first?.next && (more.data ? more.hasNextPage : true)
  const loadMore = () => {
    if (moreOn !== viewQ && !grouped) setMoreOn(viewQ)
    else if (more.hasNextPage && !more.isFetchingNextPage) void more.fetchNextPage()
  }
  const sentinel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (grouped && more.hasNextPage && !more.isFetching && !more.isError && (data?.pulls.length ?? 0) < 500) void more.fetchNextPage()
  })
  useEffect(() => {
    const el = sentinel.current
    if (!el || !hasMore) return
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && loadMore(), { rootMargin: '600px' })
    io.observe(el)
    return () => io.disconnect()
  })
  const groups = data ? groupPulls(data.pulls, filters.group, filters.groupLabels) : undefined
  const foldable = groups ? foldKeys(groups) : []
  const allShut = foldable.length > 0 && foldable.every((k) => folded.has(k))
  const toggleAll = () => setFolded(allShut ? new Set() : new Set(foldable))
  const empty = EMPTY[filters.me]
  const narrowed = !!filters.text.trim() || activeCount(filters) - (filters.me !== 'any' ? 1 : 0) - (filters.state !== 'all' ? 1 : 0) > 0 || !empty
  const review = shown.find((v) => v.filters.me === 'review' && v.filters.state === 'open')
  const mine = shown.find((v) => v.filters.me === 'author' && v.filters.state === 'open')
  const toReview = review && tabs[review.id]?.data?.pulls
  const own = mine && tabs[mine.id]?.data?.pulls
  usePrefetchPulls(toReview, own)

  const moveRow = (dir: 1 | -1) => {
    const rows = Array.from(document.querySelectorAll<HTMLAnchorElement>('.inbox-list a.inbox-row'))
    if (!rows.length) return
    const at = rows.indexOf(document.activeElement as HTMLAnchorElement)
    const next = rows[at < 0 ? (dir > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + dir))]
    next.focus({ preventScroll: true })
    next.scrollIntoView({ block: 'nearest' })
  }
  const tabKeys = Object.fromEntries(shown.slice(0, 9).map((v, i) => [String(i + 1), () => select(v.id)]))
  useHotkeys({
    j: () => moveRow(1),
    k: () => moveRow(-1),
    o: () => (document.activeElement as HTMLElement | null)?.matches('a.inbox-row') && (document.activeElement as HTMLElement).click(),
    '/': () => document.querySelector<HTMLInputElement>('.inbox input[type="search"]')?.focus(),
    ...tabKeys,
  })

  return (
    <div className="inbox">
      <TopBar
        title="Pull requests"
        actions={
          <>
            <Link to="/actions" className="icon-btn" aria-label="Actions" title="Actions">
              <Icon name="play" size={23} />
            </Link>
            <Link to="/flow" className="icon-btn" aria-label="Flow" title="Flow">
              <Icon name="flow" size={23} />
            </Link>
            <button className="icon-btn" aria-label="Open pull request by URL" onClick={() => setOpenSheet(true)}>
              <Icon name="plus" size={24} />
            </button>
            <Link to="/settings" className="icon-btn" aria-label="Settings">
              {viewer.data ? (
                <Avatar src={viewer.data.avatar_url} size={30} alt={viewer.data.login} />
              ) : (
                <span className="skeleton" style={{ width: 30, height: 30, borderRadius: 15 }} />
              )}
            </Link>
          </>
        }
      >
        <nav className="inbox-tabs" role="tablist">
          {shown.map((v) => {
            const count = tabs[v.id]?.data?.count
            return (
              <button
                key={v.id}
                role="tab"
                aria-selected={active === v.id}
                className={`inbox-tab ${active === v.id ? 'is-active' : ''}`}
                onClick={() => (active === v.id ? setViewSheet('edit') : select(v.id))}
              >
                {v.name}
                {v.filters.state === 'open' && count !== undefined && count > 0 && (
                  <span className={`badge ${v.filters.me === 'review' ? 'badge-accent' : ''}`}>{count > 99 ? '99+' : count}</span>
                )}
              </button>
            )
          })}
          <button type="button" className="inbox-tab inbox-tab-add" aria-label="New tab" title="New tab" onClick={() => setViewSheet('new')}>
            <Icon name="plus" size={18} />
          </button>
          <button type="button" className="inbox-tab inbox-tab-add" aria-label="Arrange tabs" title="Arrange tabs" onClick={() => setTabsSheet(true)}>
            <Icon name="edit" size={16} />
          </button>
        </nav>
        <InboxFilterBar key={view.id} filters={filters} saved={view.filters} onChange={setFilters} onSave={saveFilters} inbox={data?.pulls} foldAll={foldable.length ? { shut: allShut, onToggle: toggleAll } : undefined} />
      </TopBar>

      <PullToRefresh onRefresh={() => current?.refetch()}>
        <main className="inbox-list">
          {broad && (
            <div className="inbox-empty">
              <div className="inbox-empty-icon">
                <Icon name="repo" size={30} />
              </div>
              <h2>Pick repositories</h2>
              <p className="muted">This tab shows all pull requests in the repositories you select. Choose them with the repository button next to the search.</p>
            </div>
          )}
          {!broad && current?.isPending && Array.from({ length: 7 }, (_, i) => <InboxRowSkeleton key={i} />)}
          {current?.isError && !current.data && <ErrorBox error={current.error} onRetry={() => current.refetch()} title="Couldn’t load pull requests" />}
          {data && data.pulls.length === 0 && narrowed && (
            <div className="inbox-empty">
              <h2>No matching pull requests</h2>
              <p className="muted">Nothing in this tab matches the search and filters.</p>
            </div>
          )}
          {data && data.pulls.length === 0 && !narrowed && empty && (
            <div className="inbox-empty">
              <div className="inbox-empty-icon">
                <Icon name={filters.me === 'review' ? 'check' : 'inbox'} size={30} />
              </div>
              <h2>{empty.title}</h2>
              <p className="muted">{empty.text}</p>
              <button className="btn" onClick={() => setOpenSheet(true)}>
                <Icon name="link" size={18} />
                Open a PR by link
              </button>
            </div>
          )}
          {groups?.map((g) => (
            <GroupSection key={g.key} group={g} folded={folded} onToggle={toggle} />
          ))}
          {data && data.count > data.pulls.length && (
            <div ref={sentinel} className="inbox-more">
              {hasMore ? (
                <button type="button" className="btn" onClick={loadMore} disabled={more.isFetching}>
                  {more.isFetching ? 'Loading…' : `Load more (${data.pulls.length} of ${data.count})`}
                </button>
              ) : (
                <span className="muted">GitHub search stops at {data.pulls.length} of {data.count} results. Narrow the filters to see the rest.</span>
              )}
              {more.isError && <span className="muted">Couldn’t load more: {(more.error as Error).message}</span>}
            </div>
          )}
        </main>
      </PullToRefresh>

      <TabsSheet open={tabsSheet} views={views} onChange={setViews} onRestore={restoreDefaults} onClose={() => setTabsSheet(false)} />

      {viewSheet && (
        <ViewSheet
          open
          title={viewSheet === 'new' ? 'New tab' : 'Edit tab'}
          initialName={viewSheet === 'edit' ? view.name : ''}
          onClose={() => setViewSheet(null)}
          onSave={(name) => {
            if (viewSheet === 'edit') updateView(view.id, { name })
            else select(addView({ name, filters: { ...filters } }))
          }}
          onDelete={viewSheet === 'edit' && views.length > 1 ? () => {
            removeView(view.id)
            const next = shown.find((v) => v.id !== view.id) ?? views.find((v) => v.id !== view.id)
            if (next) select(next.id)
          } : undefined}
        />
      )}

      <InboxOpenSheet
        key={shared ?? ''}
        initial={shared ?? ''}
        open={openSheet || shared !== null}
        onClose={() => {
          setOpenSheet(false)
          if (shared !== null) setParams({}, { replace: true })
        }}
      />
    </div>
  )
}
