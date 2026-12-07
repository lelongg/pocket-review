import type { FullPull } from '../../api/pull'
import type { PrRef } from '../../api/types'
import { Avatar } from '../../components/Avatar'
import { Icon } from '../../components/Icon'
import { LabelChip } from '../../components/LabelChip'
import { relativeTime } from '../../lib/time'
import { ChecksCard } from './ChecksCard'
import { CommitsCard } from './CommitsCard'
import { Description } from './Description'
import { MergeStatusCard } from './MergeStatusCard'
import { ReviewersCard } from './ReviewersCard'
import { StatePill } from './StatePill'
import './Overview.css'

function headLabel(pr: FullPull) {
  const headRepo = pr.head.repo?.full_name
  if (headRepo && headRepo !== pr.base.repo.full_name) return `${headRepo.split('/')[0]}:${pr.head.ref}`
  return pr.head.ref
}

export function OverviewTab({ prRef, pr, onMerge, onLabels }: { prRef: PrRef; pr: FullPull; onMerge: () => void; onLabels: () => void }) {
  const verb = pr.merged ? 'merged' : 'wants to merge'
  return (
    <div className="overview">
      <div className="ov-main">
      <header className="ov-header">
        <h1 className="ov-title">
          {pr.title} <span className="ov-number">#{pr.number}</span>
        </h1>
        <div className="ov-state-row">
          <StatePill pr={pr} />
          <span className="ov-stats">
            <span className="fg-success">+{pr.additions.toLocaleString()}</span>
            <span className="fg-danger">−{pr.deletions.toLocaleString()}</span>
            <span className="muted">
              · {pr.changed_files} file{pr.changed_files === 1 ? '' : 's'}
            </span>
          </span>
        </div>
        <p className="ov-byline">
          <Avatar src={pr.user.avatar_url} size={20} alt="" />
          <span>
            <strong>{pr.user.login}</strong> {verb} {pr.commits} commit{pr.commits === 1 ? '' : 's'} into{' '}
            <code className="ov-branch">{pr.base.ref}</code> from <code className="ov-branch">{headLabel(pr)}</code>
          </span>
        </p>
        <p className="ov-opened muted">Opened {relativeTime(pr.created_at)} · updated {relativeTime(pr.updated_at)}</p>
        <div className="ov-labels">
          {pr.labels.map((l) => (
            <LabelChip key={l.name} name={l.name} color={l.color} />
          ))}
          <button type="button" className="ov-label-edit" onClick={onLabels}>
            <Icon name={pr.labels.length ? 'edit' : 'plus'} size={13} strokeWidth={2.2} />
            {pr.labels.length ? 'Edit' : 'Add label'}
          </button>
        </div>
      </header>

      <Description body={pr.body} />
      </div>

      <div className="ov-cards">
        {pr.state === 'open' && <ChecksCard prRef={prRef} pr={pr} />}
        <ReviewersCard prRef={prRef} pr={pr} />
        <MergeStatusCard pr={pr} onMerge={onMerge} />
        <CommitsCard prRef={prRef} count={pr.commits} />
      </div>
    </div>
  )
}

export function OverviewSkeleton() {
  return (
    <div className="overview" aria-hidden="true">
      <div className="ov-main">
      <div className="ov-header">
        <span className="skeleton" style={{ width: '90%', height: 24 }} />
        <span className="skeleton" style={{ width: '60%', height: 24, marginTop: 8 }} />
        <span className="skeleton" style={{ width: 80, height: 26, marginTop: 16, borderRadius: 13 }} />
        <span className="skeleton" style={{ width: '85%', height: 14, marginTop: 16 }} />
        <span className="skeleton" style={{ width: '50%', height: 14, marginTop: 8 }} />
      </div>
      <div className="ov-desc">
        {[100, 94, 97, 60].map((w, i) => (
          <span key={i} className="skeleton" style={{ width: `${w}%`, height: 14, marginTop: 10 }} />
        ))}
      </div>
      </div>
      <div className="ov-cards">
        {[0, 1].map((i) => (
          <span key={i} className="skeleton" style={{ height: 64, borderRadius: 12 }} />
        ))}
      </div>
    </div>
  )
}
