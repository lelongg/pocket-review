import { ChatIcon } from './icons'

export function ReviewButton({ count, onClick, compact }: { count: number; onClick: () => void; compact?: boolean }) {
  return (
    <button
      className={`btn review-btn${count ? ' btn-primary' : ''}${compact ? ' compact' : ''}`}
      onClick={onClick}
      aria-label={`Review${count ? `, ${count} pending` : ''}`}
    >
      <ChatIcon size={18} />
      <span>{compact ? 'Review' : 'Finish review'}</span>
      {count > 0 && <span className="review-count">{count}</span>}
    </button>
  )
}
