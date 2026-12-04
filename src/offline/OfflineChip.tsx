import { useState } from 'react'
import { useOnline } from './network'
import './OfflineChip.css'

export function OfflineChip() {
  const online = useOnline()
  const [open, setOpen] = useState(false)
  if (online) return null
  return (
    <button type="button" className="offline-chip" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 3l18 18M8.5 8.6A6 6 0 0 0 6.5 18H17M17.6 11.3a4.5 4.5 0 0 1 3 5.8M10.6 6.2A6 6 0 0 1 17.7 10" />
      </svg>
      <span>Offline</span>
      {open && (
        <span className="offline-chip-pop" role="status">
          No connection. You are seeing saved data; it refreshes as soon as the network is back.
        </span>
      )}
    </button>
  )
}
