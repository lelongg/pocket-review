import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useHotkeys } from '../lib/hotkeys'
import { GitHubError } from '../api/client'
import { usePull } from '../api/pull'
import type { PrRef } from '../api/types'
import { ErrorBox } from '../components/ErrorBox'
import { Icon } from '../components/Icon'
import { TopBar } from '../components/TopBar'
import { SHORT_LANDSCAPE, useHideOnScroll, useMediaQuery, WIDE } from '../lib/landscape'
import { SubmitReviewSheet } from '../review/SubmitReviewSheet'
import { usePendingReview } from '../review/store'
import { CiTab } from './ci/CiTab'
import { useCi } from './ci/api'
import { usePrefetchOpened } from '../offline/prefetch'
import { FilesTab } from './files/FilesTab'
import { ActionBar } from './pull/ActionBar'
import { ActivityTab } from './pull/ActivityTab'
import { MergeSheet } from './pull/MergeSheet'
import { LabelsSheet } from './pull/LabelsSheet'
import { MoreSheet } from './pull/MoreSheet'
import { OverviewSkeleton, OverviewTab } from './pull/OverviewTab'
import './PullScreen.css'

type Tab = 'overview' | 'files' | 'checks' | 'activity'

function useHeaderHeight() {
  const ref = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(96)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setHeight(Math.round(el.getBoundingClientRect().height))
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, height] as const
}

export function PullScreen() {
  const params = useParams()
  const location = useLocation()
  const prRef = useMemo<PrRef>(
    () => ({ owner: params.owner!, repo: params.repo!, number: Number(params.number) }),
    [params.owner, params.repo, params.number],
  )
  const sub = params['*'] ?? ''
  const tab: Tab = sub.startsWith('files') ? 'files' : sub.startsWith('activity') ? 'activity' : sub.startsWith('checks') ? 'checks' : 'overview'
  const pull = usePull(prRef)
  const pr = pull.data
  usePrefetchOpened(prRef, pr?.head.sha)
  const pending = usePendingReview(prRef).comments.length
  const [headerRef, headerHeight] = useHeaderHeight()
  const [reviewOpen, setReviewOpen] = useState(false)
  const [mergeOpen, setMergeOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [labelsOpen, setLabelsOpen] = useState(false)
  const short = useMediaQuery(SHORT_LANDSCAPE)
  const wide = useMediaQuery(WIDE)
  const ci = useCi(prRef, pr?.head.sha)
  const failing = ci.data?.reduce((n, c) => n + c.jobs.filter((j) => j.status === 'completed' && ['failure', 'timed_out', 'startup_failure'].includes(j.conclusion ?? '')).length, 0)
  const headHidden = useHideOnScroll(short, headerHeight)

  const basePath = `/${prRef.owner}/${prRef.repo}/pull/${prRef.number}`
  const tabs: { id: Tab; label: string; path: string; count?: number; alert?: boolean }[] = [
    { id: 'overview', label: 'Overview', path: basePath },
    { id: 'files', label: 'Files', path: `${basePath}/files`, count: pr?.changed_files },
    { id: 'checks', label: 'Checks', path: `${basePath}/checks`, count: failing || undefined, alert: !!failing },
    { id: 'activity', label: 'Activity', path: `${basePath}/activity`, count: pr ? pr.comments + pr.review_comments : undefined },
  ]

  const navigate = useNavigate()
  useHotkeys(
    Object.fromEntries([
      ...tabs.map((t, i) => [String(i + 1), () => tab !== t.id && navigate({ pathname: t.path, search: location.search }, { replace: true })]),
      ['u', () => navigate('/')],
    ]),
  )

  const notFound = pull.error instanceof GitHubError && pull.error.status === 404

  return (
    <div className={`pull-screen tab-${tab}${headHidden ? ' head-hidden' : ''}`} style={{ '--pull-header-h': `${headerHeight}px` } as CSSProperties}>
      <div className="pull-header" ref={headerRef}>
        <TopBar
          back="/"
          title={pr ? pr.title : `#${prRef.number}`}
          subtitle={pr ? `${prRef.owner}/${prRef.repo} #${prRef.number}` : `${prRef.owner}/${prRef.repo}`}
          actions={
            <>
              <a
                className="icon-btn"
                href={pr?.html_url ?? `https://github.com${basePath}`}
                target="_blank"
                rel="noreferrer"
                aria-label="Open on GitHub"
              >
                <Icon name="external" size={21} />
              </a>
              <button className="icon-btn" aria-label="More actions" onClick={() => setMoreOpen(true)} disabled={!pr}>
                <Icon name="more" size={22} />
              </button>
            </>
          }
        >
          <nav className="pull-tabs" role="tablist">
            {tabs.map((t) => (
              <Link
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                replace
                to={{ pathname: t.path, search: location.search }}
                className={`pull-tab ${tab === t.id ? 'is-active' : ''}`}
                onClick={() => {
                  if (tab !== t.id && window.scrollY > 0) window.scrollTo({ top: 0 })
                }}
              >
                {t.label}
                {t.count !== undefined && <span className={`pull-tab-count${t.alert ? ' is-alert' : ''}`}>{t.count}</span>}
              </Link>
            ))}
          </nav>
        </TopBar>
      </div>

      {pull.isError && !pr ? (
        <ErrorBox
          error={pull.error}
          title={notFound ? 'Pull request not found' : 'Couldn’t load this pull request'}
          onRetry={notFound ? undefined : () => pull.refetch()}
        />
      ) : !pr ? (
        tab === 'overview' ? <OverviewSkeleton /> : null
      ) : (
        <>
          <div className="pull-content">
            {tab === 'overview' && <OverviewTab prRef={prRef} pr={pr} onMerge={() => setMergeOpen(true)} onLabels={() => setLabelsOpen(true)} />}
            {tab === 'files' && <FilesTab prRef={prRef} pr={pr} />}
            {tab === 'checks' && <CiTab prRef={prRef} pr={pr} />}
            {tab === 'activity' && <ActivityTab prRef={prRef} pr={pr} />}
          </div>
          {tab !== 'files' && !(tab === 'checks' && wide) && (
            <ActionBar
              prRef={prRef}
              pr={pr}
              tab={tab === 'activity' ? 'activity' : 'overview'}
              pending={pending}
              onReview={() => setReviewOpen(true)}
              onMerge={() => setMergeOpen(true)}
            />
          )}
          <SubmitReviewSheet prRef={prRef} pr={pr} open={reviewOpen} onClose={() => setReviewOpen(false)} />
          <MergeSheet prRef={prRef} pr={pr} open={mergeOpen} onClose={() => setMergeOpen(false)} />
          <MoreSheet
            prRef={prRef}
            pr={pr}
            open={moreOpen}
            onClose={() => setMoreOpen(false)}
            onLabels={() => {
              setMoreOpen(false)
              setLabelsOpen(true)
            }}
          />
          <LabelsSheet prRef={prRef} pr={pr} open={labelsOpen} onClose={() => setLabelsOpen(false)} />
        </>
      )}
    </div>
  )
}
