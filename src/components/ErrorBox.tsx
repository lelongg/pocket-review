import { Icon } from './Icon'

export function ErrorBox({ error, onRetry, title = 'Something went wrong' }: { error: unknown; onRetry?: () => void; title?: string }) {
  const message = error instanceof Error ? error.message : String(error)
  return (
    <div className="error-box error-inline" role="alert">
      <Icon name="alert" size={20} />
      <div className="error-inline-text">
        <strong>{title}</strong>
        <span>{message}</span>
      </div>
      {onRetry && (
        <button className="btn error-inline-retry" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  )
}
