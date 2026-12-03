import type { FullPull } from '../../api/pull'
import { Icon, type IconName } from '../../components/Icon'

function pullState(pr: FullPull): { label: string; cls: string; icon: IconName } {
  if (pr.merged) return { label: 'Merged', cls: 'state-merged', icon: 'merged' }
  if (pr.state === 'closed') return { label: 'Closed', cls: 'state-closed', icon: 'prClosed' }
  if (pr.draft) return { label: 'Draft', cls: 'state-draft', icon: 'prDraft' }
  return { label: 'Open', cls: 'state-open', icon: 'pr' }
}

export function StatePill({ pr }: { pr: FullPull }) {
  const s = pullState(pr)
  return (
    <span className={`pill state-pill ${s.cls}`}>
      <Icon name={s.icon} size={15} strokeWidth={2.2} />
      {s.label}
    </span>
  )
}
