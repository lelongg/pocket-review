import { Link } from 'react-router-dom'
import type { InboxPull } from '../api/inbox'
import { Avatar } from '../components/Avatar'
import { Icon, type IconName } from '../components/Icon'
import { LabelChip } from '../components/LabelChip'
import { shortTime } from '../lib/time'

function stateIcon(p: InboxPull): { icon: IconName; cls: string; label: string } {
  if (p.state === 'MERGED') return { icon: 'merged', cls: 'fg-done', label: 'Merged' }
  if (p.state === 'CLOSED') return { icon: 'prClosed', cls: 'fg-danger', label: 'Closed' }
  if (p.isDraft) return { icon: 'prDraft', cls: 'fg-muted', label: 'Draft' }
  return { icon: 'pr', cls: 'fg-success', label: 'Open' }
}

function CiIcon({ state }: { state: string | null | undefined }) {
  if (!state) return null
  if (state === 'SUCCESS') return <span className="inbox-ci fg-success" title="Checks passed"><Icon name="check" size={16} strokeWidth={2.6} /></span>
  if (state === 'FAILURE' || state === 'ERROR')
    return <span className="inbox-ci fg-danger" title="Checks failed"><Icon name="x" size={16} strokeWidth={2.6} /></span>
  return <span className="inbox-ci fg-warning" title="Checks running"><Icon name="dot" size={16} /></span>
}

function ReviewPill({ p }: { p: InboxPull }) {
  if (p.state !== 'OPEN') return null
  if (p.reviewDecision === 'APPROVED') return <span className="inbox-pill pill-approved">Approved</span>
  if (p.reviewDecision === 'CHANGES_REQUESTED') return <span className="inbox-pill pill-changes">Changes</span>
  if (p.viewerLatestReview && p.viewerLatestReview.state !== 'PENDING') return <span className="inbox-pill pill-reviewed">Reviewed</span>
  return null
}

export function InboxRow({ pull }: { pull: InboxPull }) {
  const [owner, repo] = pull.repository.nameWithOwner.split('/')
  const st = stateIcon(pull)
  const ci = pull.commits.nodes[0]?.commit.statusCheckRollup?.state
  const labels = pull.labels?.nodes ?? []
  return (
    <Link to={`/${owner}/${repo}/pull/${pull.number}`} className="inbox-row">
      <span className={`inbox-state ${st.cls}`} title={st.label}>
        <Icon name={st.icon} size={16} />
      </span>
      <div className="inbox-body">
        <div className="inbox-top">
          <span className="inbox-title">{pull.title}</span>
          <span className="inbox-time" title={new Date(pull.updatedAt).toLocaleString()}>{shortTime(pull.updatedAt)}</span>
        </div>
        <div className="inbox-meta">
          <span className="inbox-repo" title={pull.repository.nameWithOwner}>
            {repo}
            <span className="inbox-num">#{pull.number}</span>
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
            <ReviewPill p={pull} />
            <CiIcon state={ci} />
          </span>
        </div>
      </div>
    </Link>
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
