import { useEffect, type ReactNode } from 'react'
import { CloseIcon } from './icons'

export function TreeOverlay({ current, onClose, children }: { current: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.sheet-backdrop') && onClose()
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prev
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])
  return (
    <div className="files-tree" role="dialog" aria-modal="true" aria-label="Files">
      <button type="button" className="files-tree-back" onClick={onClose}>
        <CloseIcon size={22} />
        <span className="files-tree-label">
          Back to <strong>{current.slice(current.lastIndexOf('/') + 1)}</strong>
        </span>
      </button>
      {children}
    </div>
  )
}
