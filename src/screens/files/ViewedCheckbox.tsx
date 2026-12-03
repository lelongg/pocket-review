import type { ViewedState } from './api'
import { CheckIcon } from './icons'

export function ViewedCheckbox({
  state,
  onChange,
  label,
}: {
  state: ViewedState | undefined
  onChange: (viewed: boolean) => void
  label?: boolean
}) {
  const checked = state === 'VIEWED'
  const changed = state === 'DISMISSED'
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={checked ? 'Viewed' : changed ? 'Changed since you viewed it' : 'Mark as viewed'}
      title={changed ? 'Changed since you last viewed it' : undefined}
      className={`viewed-box${checked ? ' checked' : ''}${changed ? ' changed' : ''}${label ? ' with-label' : ''}`}
      onClick={(e) => {
        e.stopPropagation()
        onChange(!checked)
      }}
    >
      <span className="viewed-mark">{checked && <CheckIcon size={14} />}</span>
      {label && <span className="viewed-text">Viewed</span>}
    </button>
  )
}
