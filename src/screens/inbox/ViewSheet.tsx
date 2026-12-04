import { useState } from 'react'
import { BottomSheet } from '../../components/BottomSheet'
import './InboxFilters.css'

export function ViewSheet({
  open,
  title,
  initialName,
  onSave,
  onClose,
  onDelete,
}: {
  open: boolean
  title: string
  initialName: string
  onSave: (name: string) => void
  onClose: () => void
  onDelete?: () => void
}) {
  const [name, setName] = useState(initialName)
  const [confirm, setConfirm] = useState(false)
  const save = () => {
    if (!name.trim()) return
    onSave(name.trim())
    onClose()
  }
  return (
    <BottomSheet open={open} onClose={onClose} title={title}>
      <div className="ifl-sheet">
        <section>
          <h3>Name</h3>
          <input
            className="view-name"
            placeholder="e.g. Release blockers"
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && save()}
          />
        </section>
        <p className="view-hint muted">{onDelete ? 'Filter, grouping and sort changes made in this tab are kept in it.' : 'The new tab starts with the filters, grouping and sort of the current one.'}</p>
        <div className="ifl-sheet-actions">
          {onDelete && (
            <button type="button" className="btn btn-danger-ghost" onClick={() => (confirm ? (onDelete(), onClose()) : setConfirm(true))}>
              {confirm ? 'Tap to delete' : 'Delete'}
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={save} disabled={!name.trim()}>
            Save
          </button>
        </div>
      </div>
    </BottomSheet>
  )
}
