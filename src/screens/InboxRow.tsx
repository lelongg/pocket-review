import type { CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import type { InboxPull } from '../api/inbox'
import { Avatar } from '../components/Avatar'
import { Icon, type IconName } from '../components/Icon'
import { LabelChip } from '../components/LabelChip'
import { shortTime } from '../lib/time'
import { CiRing } from './inbox/CiRing'

function stateIcon(p: InboxPull): { icon: IconName; cls: string; label: string } {
  if (p.state === 'MERGED') return { icon: 'merged', cls: 'fg-done', label: 'Merged' }
  if (p.state === 'CLOSED') return { icon: 'prClosed', cls: 'fg-danger', label: 'Closed' }
  if (p.isDraft) return { icon: 'prDraft', cls: 'fg-muted', label: 'Draft' }
  return { icon: 'pr', cls: 'fg-success', label: 'Open' }
}

function ReviewPill({ p }: { p: InboxPull }) {
  if (p.state !== 'OPEN') return null
  if (p.reviewDecision === 'APPROVED') return <span className="inbox-pill pill-approved">Approved</span>
  if (p.reviewDecision === 'CHANGES_REQUESTED') return <span className="inbox-pill pill-changes">Changes</span>
  if (p.viewerLatestReview && p.viewerLatestReview.state !== 'PENDING') return <span className="inbox-pill pill-reviewed">Reviewed</span>
  return null
}

export function InboxRow({
  pull,
  depth = 0,
  fold,
}: {
  pull: InboxPull
  depth?: number
  fold?: { shut: boolean; count: number; onToggle: () => void }
}) {
  const [owner, repo] = pull.repository.nameWithOwner.split('/')
  const st = stateIcon(pull)
  const ci = pull.commits.nodes[0]?.commit.statusCheckRollup
  const labels = pull.labels?.nodes ?? []
  const row = (
    <Link to={`/${owner}/${repo}/pull/${pull.number}`} className={`inbox-row${pull.isDraft ? ' is-draft' : ''}${depth ? ' is-stacked' : ''}`}
      style={depth ? ({ '--depth': depth } as CSSProperties) : undefined}
    >
      <span className={`inbox-state ${st.cls}`} title={st.label}>
        <Icon name={st.icon} size={16} />
      </span>
      <div className="inbox-body">
        <div className="inbox-top">
          <span className="inbox-number">#{pull.number}</span>
          <span className="inbox-title">{pull.title}</span>
          <CiRing rollup={ci} />
        </div>
        <div className="inbox-meta">
          <span className="inbox-repo" title={pull.repository.nameWithOwner}>
            {repo}
          </span>
          {pull.author && <Avatar src={pull.author.avatarUrl} size={14} alt={pull.author.login} />}
          <span className="inbox-author">{pull.author?.login ?? 'ghost'}</span>
          <span className="inbox-diff">
            <span className="fg-success">+{pull.additions}</span> <span className="fg-danger">−{pull.deletions}</span>
          </span>
          {!!pull.totalCommentsCount && (
            <span className="inbox-comments">
              <Icon name="comment" size={13} strokeWidth={2} />
              {pull.totalCommentsCount}
            </span>
          )}
          {labels.slice(0, 2).map((l) => (
            <LabelChip key={l.name} name={l.name} color={l.color} />
          ))}
          <span className="inbox-meta-end">
            {fold?.shut && <span className="inbox-pill pill-stack">+{fold.count} stacked</span>}
            {pull.isDraft && pull.state === 'OPEN' && <span className="inbox-pill pill-draft">Draft</span>}
            <ReviewPill p={pull} />
            <span className="inbox-time" title={new Date(pull.updatedAt).toLocaleString()}>{shortTime(pull.updatedAt)}</span>
          </span>
        </div>
      </div>
    </Link>
  )
  if (!fold) return row
  return (
    <div className="inbox-stack" style={{ '--depth': depth } as CSSProperties}>
      {row}
      <button
        type="button"
        className={`inbox-stack-toggle${fold.shut ? ' is-shut' : ''}`}
        aria-expanded={!fold.shut}
        aria-label={fold.shut ? `Expand ${fold.count} stacked pull requests` : `Collapse ${fold.count} stacked pull requests`}
        onClick={fold.onToggle}
      >
        <Icon name={fold.shut ? 'chevronRight' : 'chevronDown'} size={15} strokeWidth={2.4} />
      </button>
    </div>
  )
}

export function InboxRowSkeleton() {
  return (
    <div className="inbox-row" aria-hidden="true">
      <span className="skeleton" style={{ width: 16, height: 16, borderRadius: 8, marginTop: 2 }} />
      <div className="inbox-body">
        <span className="skeleton" style={{ width: '85%', height: 14, marginTop: 2 }} />
        <span className="skeleton" style={{ width: '60%', height: 11, marginTop: 7 }} />
      </div>
    </div>
  )
}
