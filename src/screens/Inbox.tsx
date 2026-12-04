import { useEffect, useState, type CSSProperties } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { SECTIONS, sectionQuery, useInbox, useSearchPulls, type SectionId } from '../api/inbox'
import { useViewer } from '../api/viewer'
import { usePrefetchPulls } from '../offline/prefetch'
import { Avatar } from '../components/Avatar'
import { ErrorBox } from '../components/ErrorBox'
import { Icon } from '../components/Icon'
import { PullToRefresh } from '../components/PullToRefresh'
import { TopBar } from '../components/TopBar'
import { InboxOpenSheet } from './InboxOpenSheet'
import { InboxRow, InboxRowSkeleton } from './InboxRow'
import { filterQuery, sortQualifier, useInboxFilters } from './inbox/filters'
import { InboxFilterBar } from './inbox/InboxFilterBar'
import { groupPulls, type PullGroup } from './inbox/grouping'
import { useInboxViews } from './inbox/views'
import { ViewSheet } from './inbox/ViewSheet'
import { TabsSheet } from './inbox/TabsSheet'
import { orderTabs, useTabLayout } from './inbox/tabs'
import type { InboxFilters } from './inbox/filters'
import './Inbox.css'

const SECTION_KEY = 'pocket-review.inbox-section'

const EMPTY: Record<SectionId, { title: string; text: string }> = {
  review: { title: 'Inbox zero', text: 'Nobody is waiting on your review right now. New requests will land here.' },
  mine: { title: 'No open pull requests', text: 'Pull requests you open will show up here with their checks and reviews.' },
  involved: { title: 'All quiet', text: 'Pull requests where you are mentioned, assigned or commenting will appear here.' },
  recent: { title: 'No recent activity', text: 'Pull requests you have touched lately will show up here.' },
}

function loadActive(): string {
  try {
    return localStorage.getItem(SECTION_KEY) ?? 'review'
  } catch {
    return 'review'
  }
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
      {!shut && g.nodes.map((n) => <InboxRow key={`${g.key}:${n.pull.id}`} pull={n.pull} depth={n.depth} />)}
    </section>
  )
}

export function Inbox() {
  const viewer = useViewer()
  const { views, add: addView, update: updateView, remove: removeView } = useInboxViews()
  const [layout, setLayout] = useTabLayout()
  const [tabsSheet, setTabsSheet] = useState(false)
  const allTabs = orderTabs(
    [...SECTIONS.map((s) => ({ id: s.id, label: s.label, view: false })), ...views.map((v) => ({ id: v.id, label: v.name, view: true }))],
    layout.order,
  )
  const shownTabs = allTabs.filter((t) => !layout.hidden.includes(t.id))
  const [stored, setActive] = useState<string>(loadActive)
  const active = shownTabs.some((t) => t.id === stored) ? stored : (shownTabs[0]?.id ?? 'review')
  const view = views.find((v) => v.id === active) ?? null
  const section: SectionId = view ? view.base : SECTIONS.some((s) => s.id === active) ? (active as SectionId) : 'review'
  const [loose, setLoose] = useInboxFilters()
  const filters = view ? view.filters : loose
  const setFilters = (f: InboxFilters) => (view ? updateView(view.id, { filters: f }) : setLoose(f))
  const inbox = useInbox(view ? '' : filterQuery(loose), view ? undefined : sortQualifier(loose))
  const unfiltered = useInbox()
  const viewQ = useSearchPulls(view ? sectionQuery(view.base, filterQuery(view.filters), sortQualifier(view.filters)) : null)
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

  const current = view ? viewQ : inbox
  const data = view ? viewQ.data : inbox.data?.[section]
  const groups = data ? groupPulls(data.pulls, filters.group) : undefined
  const filtersOn = !!view || !!filterQuery(filters) || filters.sort !== 'updated'
  usePrefetchPulls(unfiltered.data?.review.pulls)

  return (
    <div className="inbox">
      <TopBar
        title="Pull requests"
        actions={
          <>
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
          {shownTabs.map((t) => {
            if (t.view) {
              const v = views.find((x) => x.id === t.id)!
              return (
                <button
                  key={v.id}
                  role="tab"
                  aria-selected={active === v.id}
                  className={`inbox-tab is-view ${active === v.id ? 'is-active' : ''}`}
                  onClick={() => (active === v.id ? setViewSheet('edit') : select(v.id))}
                >
                  {v.name}
                  {active === v.id && viewQ.data && <span className="badge">{viewQ.data.count > 99 ? '99+' : viewQ.data.count}</span>}
                </button>
              )
            }
            const s = SECTIONS.find((x) => x.id === t.id)!
            const count = inbox.data?.[s.id].count
            return (
              <button
                key={s.id}
                role="tab"
                aria-selected={active === s.id}
                className={`inbox-tab ${active === s.id ? 'is-active' : ''}`}
                onClick={() => select(s.id)}
              >
                {s.label}
                {s.badge && count !== undefined && count > 0 && (
                  <span className={`badge ${s.id === 'review' ? 'badge-accent' : ''}`}>{count > 99 ? '99+' : count}</span>
                )}
              </button>
            )
          })}
          <button type="button" className="inbox-tab inbox-tab-add" aria-label="Save as a view" title="Save as a view" onClick={() => setViewSheet('new')}>
            <Icon name="plus" size={18} />
          </button>
          <button type="button" className="inbox-tab inbox-tab-add" aria-label="Arrange tabs" title="Arrange tabs" onClick={() => setTabsSheet(true)}>
            <Icon name="edit" size={16} />
          </button>
        </nav>
        <InboxFilterBar key={view?.id ?? 'loose'} filters={filters} onChange={setFilters} inbox={unfiltered.data} />
      </TopBar>

      <PullToRefresh onRefresh={() => current.refetch()}>
        <main className={`inbox-list${current.isPlaceholderData ? ' is-stale' : ''}`}>
          {current.isPending && Array.from({ length: 7 }, (_, i) => <InboxRowSkeleton key={i} />)}
          {current.isError && !current.data && <ErrorBox error={current.error} onRetry={() => current.refetch()} title="Couldn’t load pull requests" />}
          {data && data.pulls.length === 0 && filtersOn && (
            <div className="inbox-empty">
              <h2>No matching pull requests</h2>
              <p className="muted">Nothing in this tab matches the search and filters.</p>
            </div>
          )}
          {data && data.pulls.length === 0 && !filtersOn && (
            <div className="inbox-empty">
              <div className="inbox-empty-icon">
                <Icon name={section === 'review' ? 'check' : 'inbox'} size={30} />
              </div>
              <h2>{EMPTY[section].title}</h2>
              <p className="muted">{EMPTY[section].text}</p>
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
            <p className="inbox-more muted">Showing the {data.pulls.length} most recently updated of {data.count}.</p>
          )}
        </main>
      </PullToRefresh>

      <TabsSheet open={tabsSheet} tabs={allTabs} layout={layout} onChange={setLayout} onClose={() => setTabsSheet(false)} />

      {viewSheet && (
        <ViewSheet
          open
          title={viewSheet === 'new' ? 'New view' : 'Edit view'}
          initialName={viewSheet === 'edit' && view ? view.name : ''}
          initialBase={section}
          onClose={() => setViewSheet(null)}
          onSave={(name, base) => {
            if (viewSheet === 'edit' && view) updateView(view.id, { name, base })
            else select(addView({ name, base, filters: { ...filters } }))
          }}
          onDelete={viewSheet === 'edit' && view ? () => {
            removeView(view.id)
            select(shownTabs.find((t) => t.id !== view.id)?.id ?? view.base)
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
