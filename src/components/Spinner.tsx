import './Spinner.css'

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="spinner-wrap" role="status">
      <div className="spinner" />
      {label && <span className="muted">{label}</span>}
    </div>
  )
}
