import { useReviews, type FullPull } from '../../api/pull'
import type { PrRef, Review, User } from '../../api/types'
import { Avatar } from '../../components/Avatar'
import { Icon } from '../../components/Icon'

type ReviewerState = Review['state'] | 'REQUESTED'

const LABELS: Record<ReviewerState, { text: string; cls: string }> = {
  APPROVED: { text: 'Approved', cls: 'fg-success' },
  CHANGES_REQUESTED: { text: 'Changes requested', cls: 'fg-danger' },
  COMMENTED: { text: 'Commented', cls: 'fg-muted' },
  DISMISSED: { text: 'Dismissed', cls: 'fg-muted' },
  PENDING: { text: 'Pending', cls: 'fg-muted' },
  REQUESTED: { text: 'Awaiting review', cls: 'fg-warning' },
}

function StateIcon({ state }: { state: ReviewerState }) {
  if (state === 'APPROVED') return <Icon name="check" size={16} strokeWidth={2.6} />
  if (state === 'CHANGES_REQUESTED') return <Icon name="x" size={16} strokeWidth={2.6} />
  if (state === 'COMMENTED') return <Icon name="comment" size={16} />
  if (state === 'REQUESTED') return <Icon name="dot" size={16} />
  return <Icon name="commit" size={16} />
}

function computeReviewers(pr: FullPull, reviews: Review[]) {
  const map = new Map<string, { user: User; state: ReviewerState }>()
  for (const r of reviews) {
    if (!r.user || r.state === 'PENDING' || r.user.login === pr.user.login) continue
    const prev = map.get(r.user.login)
    if (r.state === 'COMMENTED' && prev && prev.state !== 'COMMENTED') continue
    map.set(r.user.login, { user: r.user, state: r.state })
  }
  for (const u of pr.requested_reviewers ?? []) map.set(u.login, { user: u, state: 'REQUESTED' })
  return [...map.values()]
}

export function ReviewersCard({ prRef, pr }: { prRef: PrRef; pr: FullPull }) {
  const reviews = useReviews(prRef)
  const reviewers = computeReviewers(pr, reviews.data ?? [])
  const teams = pr.requested_teams ?? []

  return (
    <section className="card ov-card">
      <div className="ov-card-head">
        <h3>Reviewers</h3>
        {reviews.isError && (
          <button className="btn btn-ghost ov-head-btn" onClick={() => reviews.refetch()}>
            Retry
          </button>
        )}
      </div>
      {reviews.isPending ? (
        <div className="ov-list-row">
          <span className="skeleton" style={{ width: 28, height: 28, borderRadius: 14 }} />
          <span className="skeleton" style={{ width: '50%', height: 14 }} />
        </div>
      ) : reviewers.length + teams.length === 0 ? (
        <p className="ov-empty muted">No reviews yet.</p>
      ) : (
        <ul className="ov-list ov-list-flush">
          {reviewers.map(({ user, state }) => (
            <li key={user.login} className="ov-list-row">
              <Avatar src={user.avatar_url} size={28} alt="" />
              <span className="ov-row-main ov-reviewer-name">{user.login}</span>
              <span className={`ov-reviewer-state ${LABELS[state].cls}`}>
                <StateIcon state={state} />
                {LABELS[state].text}
              </span>
            </li>
          ))}
          {teams.map((t) => (
            <li key={t.slug} className="ov-list-row">
              <span className="ov-team-avatar">
                <Icon name="inbox" size={16} />
              </span>
              <span className="ov-row-main ov-reviewer-name">{t.name}</span>
              <span className="ov-reviewer-state fg-warning">
                <Icon name="dot" size={16} />
                Awaiting review
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
