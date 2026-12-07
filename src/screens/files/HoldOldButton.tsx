import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { HistoryIcon } from './icons'
import { isTypingTarget, sheetIsOpen } from '../../lib/hotkeys'

const ATTR = 'data-diff-old'
const THUMB_GAIN = 2.5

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
    const ys = new Map<number, number>()
    const move = (e: globalThis.PointerEvent) => {
      if (pointer.current == null || e.pointerType === 'mouse') return
      const last = ys.get(e.pointerId)
      ys.set(e.pointerId, e.clientY)
      if (last == null) return
      const gain = e.pointerId === pointer.current ? THUMB_GAIN : 1
      window.scrollBy(0, (last - e.clientY) * gain)
    }
    const forget = (e: globalThis.PointerEvent) => ys.delete(e.pointerId)
    const keyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'o' || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target) || sheetIsOpen()) return
      e.preventDefault()
      if (e.repeat) return
      show(true)
      setHeld(true)
    }
    const keyUp = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'o') return
      show(false)
      setHeld(false)
    }
    window.addEventListener('keydown', keyDown)
    window.addEventListener('keyup', keyUp)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', forget)
    window.addEventListener('pointercancel', forget)
    window.addEventListener('blur', release)
    document.addEventListener('visibilitychange', release)
    return () => {
      window.removeEventListener('keydown', keyDown)
      window.removeEventListener('keyup', keyUp)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', forget)
      window.removeEventListener('pointercancel', forget)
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
      className={`hold-old${held ? ' is-held' : ''}`}
      aria-label="Hold to show the old code"
      title="Hold to show the old code (hold o)"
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
      <HistoryIcon size={24} />
      <span>Old</span>
    </button>
  )
}
