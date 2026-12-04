import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { parsePullUrl } from '../api/inbox'
import { BottomSheet } from '../components/BottomSheet'

export function InboxOpenSheet({ open, onClose, initial = '' }: { open: boolean; onClose: () => void; initial?: string }) {
  const navigate = useNavigate()
  const [value, setValue] = useState(initial)
  const parsed = parsePullUrl(value)
  const canPaste = typeof navigator !== 'undefined' && !!navigator.clipboard?.readText

  function go(v = value) {
    const ref = parsePullUrl(v)
    if (!ref) return
    onClose()
    setValue('')
    navigate(`/${ref.owner}/${ref.repo}/pull/${ref.number}`)
  }

  async function paste() {
    try {
      const text = await navigator.clipboard.readText()
      setValue(text)
      if (parsePullUrl(text)) go(text)
    } catch {
      void 0
    }
  }

  return (
    <BottomSheet open={open} onClose={onClose} title="Open a pull request">
      <form
        className="open-sheet"
        onSubmit={(e) => {
          e.preventDefault()
          go()
        }}
      >
        <input
          autoFocus
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="https://github.com/owner/repo/pull/123"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label="Pull request URL"
        />
        <p className="open-sheet-hint muted">
          {value && !parsed ? 'That doesn’t look like a pull request link.' : 'Paste a GitHub link, or type owner/repo#123.'}
        </p>
        <div className="open-sheet-actions">
          {canPaste && (
            <button type="button" className="btn" onClick={paste}>
              Paste
            </button>
          )}
          <button type="submit" className="btn btn-primary" disabled={!parsed}>
            {parsed ? `Open ${parsed.repo}#${parsed.number}` : 'Open'}
          </button>
        </div>
      </form>
    </BottomSheet>
  )
}
