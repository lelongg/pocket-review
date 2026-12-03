import type { FullPull } from '../../api/pull'
import { Icon, type IconName } from '../../components/Icon'
import { relativeTime } from '../../lib/time'

function describe(pr: FullPull): { icon: IconName; cls: string; title: string; text: string } {
  if (pr.merged)
    return {
      icon: 'merged',
      cls: 'status-merged',
      title: 'Merged',
      text: `${pr.merged_by ? `${pr.merged_by.login} merged` : 'Merged'} into ${pr.base.ref}${pr.merged_at ? ` ${relativeTime(pr.merged_at)}` : ''}.`,
    }
  if (pr.state === 'closed')
    return { icon: 'prClosed', cls: 'status-failure', title: 'Closed', text: 'This pull request was closed without merging.' }
  if (pr.draft)
    return { icon: 'prDraft', cls: 'status-neutral', title: 'Draft', text: 'Mark it ready for review before it can be merged.' }
  switch (pr.mergeable_state) {
    case 'dirty':
      return { icon: 'alert', cls: 'status-failure', title: 'Merge conflicts', text: `This branch has conflicts with ${pr.base.ref} that must be resolved.` }
    case 'blocked':
      return { icon: 'alert', cls: 'status-pending', title: 'Merging is blocked', text: 'Required reviews or checks have not passed yet.' }
    case 'behind':
      return { icon: 'alert', cls: 'status-pending', title: 'Branch is out of date', text: `The head branch is behind ${pr.base.ref}.` }
    case 'unstable':
      return { icon: 'check', cls: 'status-pending', title: 'Can be merged', text: 'Some non-required checks are failing or pending.' }
    case 'clean':
    case 'has_hooks':
      return { icon: 'check', cls: 'status-success', title: 'Ready to merge', text: 'No conflicts with the base branch.' }
    default:
      return { icon: 'clock', cls: 'status-neutral', title: 'Checking mergeability…', text: 'GitHub is computing whether this can be merged.' }
  }
}

export function MergeStatusCard({ pr, onMerge }: { pr: FullPull; onMerge: () => void }) {
  const d = describe(pr)
  const canMerge = pr.state === 'open' && !pr.draft && pr.mergeable_state !== 'dirty'
  return (
    <section className="card ov-card">
      <div className="ov-row">
        <span className={`ov-status-icon ${d.cls}`}>
          <Icon name={d.icon} size={18} strokeWidth={2.3} />
        </span>
        <span className="ov-row-main">
          <span className="ov-row-title">{d.title}</span>
          <span className="ov-row-sub ov-wrap">{d.text}</span>
        </span>
        {canMerge && (
          <button className="btn ov-head-btn" onClick={onMerge}>
            Merge…
          </button>
        )}
      </div>
    </section>
  )
}
