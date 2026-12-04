import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { SECTIONS, useInbox, type SectionId } from '../api/inbox'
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
import { groupPulls } from './inbox/grouping'
import './Inbox.css'

const SECTION_KEY = 'pocket-review.inbox-section'

const EMPTY: Record<SectionId, { title: string; text: string }> = {
  review: { title: 'Inbox zero', text: 'Nobody is waiting on your review right now. New requests will land here.' },
  mine: { title: 'No open pull requests', text: 'Pull requests you open will show up here with their checks and reviews.' },
  involved: { title: 'All quiet', text: 'Pull requests where you are mentioned, assigned or commenting will appear here.' },
  recent: { title: 'No recent activity', text: 'Pull requests you have touched lately will show up here.' },
}

function loadSection(): SectionId {
  try {
    const v = localStorage.getItem(SECTION_KEY)
    if (SECTIONS.some((s) => s.id === v)) return v as SectionId
  } catch {
    return 'review'
  }
  return 'review'
}

export function Inbox() {
  const viewer = useViewer()
  const [filters, setFilters] = useInboxFilters()
  const inbox = useInbox(filterQuery(filters), sortQualifier(filters))
  const unfiltered = useInbox()
  const [section, setSection] = useState<SectionId>(loadSection)
  const [openSheet, setOpenSheet] = useState(false)
  const [folded, setFolded] = useState<Set<string>>(() => new Set())
  const [params, setParams] = useSearchParams()
  const shared = params.get('open')

  function select(id: SectionId) {
    setSection(id)
    window.scrollTo({ top: 0 })
    try {
      localStorage.setItem(SECTION_KEY, id)
    } catch {
      void 0
    }
  }

  const data = inbox.data?.[section]
  const groups = useMemo(() => (data ? groupPulls(data.pulls, filters.group) : undefined), [data, filters.group])
  const filtersOn = !!filterQuery(filters) || filters.sort !== 'updated'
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
          {SECTIONS.map((s) => {
            const count = inbox.data?.[s.id].count
            return (
              <button
                key={s.id}
                role="tab"
                aria-selected={section === s.id}
                className={`inbox-tab ${section === s.id ? 'is-active' : ''}`}
                onClick={() => select(s.id)}
              >
                {s.label}
                {s.badge && count !== undefined && count > 0 && (
                  <span className={`badge ${s.id === 'review' ? 'badge-accent' : ''}`}>{count > 99 ? '99+' : count}</span>
                )}
              </button>
            )
          })}
        </nav>
        <InboxFilterBar filters={filters} onChange={setFilters} inbox={unfiltered.data} />
      </TopBar>

      <PullToRefresh onRefresh={() => inbox.refetch()}>
        <main className={`inbox-list${inbox.isPlaceholderData ? ' is-stale' : ''}`}>
          {inbox.isPending && Array.from({ length: 7 }, (_, i) => <InboxRowSkeleton key={i} />)}
          {inbox.isError && !inbox.data && <ErrorBox error={inbox.error} onRetry={() => inbox.refetch()} title="Couldn’t load pull requests" />}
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
          {groups?.map((g) => {
            const shut = folded.has(g.key)
            return (
              <section key={g.key} className="inbox-group">
                {g.title && (
                  <button
                    type="button"
                    className="inbox-group-head"
                    aria-expanded={!shut}
                    onClick={() =>
                      setFolded((cur) => {
                        const next = new Set(cur)
                        if (next.has(g.key)) next.delete(g.key)
                        else next.add(g.key)
                        return next
                      })
                    }
                  >
                    <Icon name={shut ? 'chevronRight' : 'chevronDown'} size={14} />
                    {g.color && <span className="label-chip-dot" style={{ background: `#${g.color}` }} />}
                    <span className="inbox-group-title">{g.title}</span>
                    <span className="inbox-group-count">{g.nodes.length}</span>
                  </button>
                )}
                {!shut && g.nodes.map((n) => <InboxRow key={`${g.key}:${n.pull.id}`} pull={n.pull} depth={n.depth} />)}
              </section>
            )
          })}
          {data && data.count > data.pulls.length && (
            <p className="inbox-more muted">Showing the {data.pulls.length} most recently updated of {data.count}.</p>
          )}
        </main>
      </PullToRefresh>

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
