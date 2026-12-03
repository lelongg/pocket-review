import type { CheckState } from '../../api/pull'
import { Icon } from '../../components/Icon'

export function CheckIcon({ state, size = 18 }: { state: CheckState; size?: number }) {
  switch (state) {
    case 'success':
      return <Icon name="check" size={size} strokeWidth={2.6} className="fg-success" />
    case 'failure':
      return <Icon name="x" size={size} strokeWidth={2.6} className="fg-danger" />
    case 'pending':
      return <span className="check-pending" style={{ width: size - 6, height: size - 6, margin: 3 }} />
    default:
      return <Icon name="commit" size={size} strokeWidth={2} className="fg-muted" />
  }
}
