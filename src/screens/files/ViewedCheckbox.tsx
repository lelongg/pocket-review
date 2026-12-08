import type { ViewedState } from './api'
import { CheckIcon } from './icons'

export function ViewedCheckbox({
  state,
  onChange,
  label,
  mixed,
  name,
}: {
  state: ViewedState | undefined
  onChange: (viewed: boolean) => void
  label?: boolean
  mixed?: boolean
  name?: string
}) {
  const checked = state === 'VIEWED'
  const changed = state === 'DISMISSED'
  const ariaLabel = name
    ? checked
      ? `Unmark ${name} as viewed`
      : `Mark ${name} as viewed`
    : checked
      ? 'Viewed'
      : changed
        ? 'Changed since you viewed it'
        : 'Mark as viewed'
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={mixed ? 'mixed' : checked}
      aria-label={ariaLabel}
      title={changed ? 'Changed since you last viewed it' : undefined}
      className={`viewed-box${checked ? ' checked' : ''}${changed ? ' changed' : ''}${mixed ? ' mixed' : ''}${label ? ' with-label' : ''}`}
      onClick={(e) => {
        e.stopPropagation()
        onChange(!checked)
      }}
    >
      <span className="viewed-mark">{checked ? <CheckIcon size={14} /> : mixed && <span className="viewed-dash" />}</span>
      {label && <span className="viewed-text">Viewed</span>}
    </button>
  )
}
