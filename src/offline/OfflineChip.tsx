import { useState } from 'react'
import { BottomSheet } from '../components/BottomSheet'
import { useOutbox } from './outbox'
import { OutboxList } from './OutboxList'
import { useOnline } from './network'
import './OfflineChip.css'

export function OfflineChip() {
  const online = useOnline()
  const items = useOutbox().filter((i) => i.state !== 'sending' || (!i.viewed && !i.thread))
  const [open, setOpen] = useState(false)
  if (online && !items.length) return null
  const failed = items.filter((i) => i.state === 'failed').length
  const waiting = items.length - failed
  const parts = [!online && 'Offline', waiting > 0 && `${waiting} to send`, failed > 0 && `${failed} failed`].filter(Boolean)
  return (
    <>
      <button type="button" className={`offline-chip${failed ? ' has-failed' : ''}`} onClick={() => setOpen(true)}>
        {!online && (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 3l18 18M8.5 8.6A6 6 0 0 0 6.5 18H17M17.6 11.3a4.5 4.5 0 0 1 3 5.8M10.6 6.2A6 6 0 0 1 17.7 10" />
          </svg>
        )}
        <span>{parts.join(' · ')}</span>
      </button>
      <BottomSheet open={open} onClose={() => setOpen(false)} title={online ? 'Outbox' : 'Offline'}>
        <div className="outbox">
          <p className="outbox-intro">
            {online
              ? 'Waiting to reach GitHub.'
              : 'No connection. You are reading saved data. Comments, reviews, viewed files and resolved conversations are kept here and go out as soon as the network is back.'}
          </p>
          <OutboxList items={items} onNavigate={() => setOpen(false)} />
        </div>
      </BottomSheet>
    </>
  )
}
