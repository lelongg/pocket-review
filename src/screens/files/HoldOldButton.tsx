import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { HistoryIcon } from './icons'

const ATTR = 'data-diff-old'

function show(on: boolean) {
  if (on) document.documentElement.setAttribute(ATTR, '')
  else document.documentElement.removeAttribute(ATTR)
}

export function HoldOldButton() {
  const [held, setHeld] = useState(false)
  const pointer = useRef<number | null>(null)

  const press = (on: boolean) => {
    show(on)
    setHeld(on)
    if (on) navigator.vibrate?.(8)
  }

  useEffect(() => {
    const release = () => {
      pointer.current = null
      show(false)
      setHeld(false)
    }
    window.addEventListener('blur', release)
    document.addEventListener('visibilitychange', release)
    return () => {
      window.removeEventListener('blur', release)
      document.removeEventListener('visibilitychange', release)
      show(false)
    }
  }, [])

  const down = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    pointer.current = e.pointerId
    e.currentTarget.setPointerCapture(e.pointerId)
    press(true)
  }
  const up = (e: PointerEvent<HTMLButtonElement>) => {
    if (pointer.current !== e.pointerId) return
    pointer.current = null
    press(false)
  }
  const key = (on: boolean) => (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== ' ' && e.key !== 'Enter') return
    e.preventDefault()
    if (on && e.repeat) return
    press(on)
  }

  return (
    <button
      type="button"
      className={`btn hold-old${held ? ' is-held' : ''}`}
      aria-label="Hold to show the old code"
      aria-pressed={held}
      onPointerDown={down}
      onPointerUp={up}
      onPointerCancel={up}
      onLostPointerCapture={up}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={key(true)}
      onKeyUp={key(false)}
      onBlur={() => held && press(false)}
    >
      <HistoryIcon size={20} />
      <span>Old</span>
    </button>
  )
}
