import { useRef, useState, type ReactNode } from 'react'
import { Icon } from './Icon'
import './PullToRefresh.css'

const THRESHOLD = 64

export function PullToRefresh({ onRefresh, children }: { onRefresh: () => Promise<unknown>; children: ReactNode }) {
  const [dist, setDist] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const start = useRef<{ x: number; y: number } | null>(null)
  const locked = useRef<'v' | 'h' | null>(null)

  function onTouchStart(e: React.TouchEvent) {
    if (refreshing || window.scrollY > 0 || e.touches.length > 1) return
    start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
    locked.current = null
  }

  function onTouchMove(e: React.TouchEvent) {
    if (!start.current) return
    const dx = e.touches[0].clientX - start.current.x
    const dy = e.touches[0].clientY - start.current.y
    if (!locked.current) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return
      locked.current = Math.abs(dy) > Math.abs(dx) && dy > 0 && window.scrollY <= 0 ? 'v' : 'h'
    }
    if (locked.current !== 'v') return
    setDragging(true)
    setDist(Math.max(0, Math.min(110, dy * 0.5)))
  }

  async function onTouchEnd() {
    const wasPulling = locked.current === 'v'
    start.current = null
    locked.current = null
    setDragging(false)
    if (!wasPulling) return
    if (dist >= THRESHOLD) {
      setRefreshing(true)
      setDist(52)
      try {
        await onRefresh()
      } finally {
        setRefreshing(false)
        setDist(0)
      }
    } else {
      setDist(0)
    }
  }

  const progress = Math.min(1, dist / THRESHOLD)
  return (
    <div className="ptr" onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchEnd}>
      <div
        className={`ptr-indicator ${refreshing ? 'is-refreshing' : ''} ${dragging ? '' : 'is-animated'}`}
        style={{ transform: `translate(-50%, ${dist - 44}px)`, opacity: dist > 4 ? 1 : 0 }}
        aria-hidden={!refreshing}
      >
        <span style={{ transform: `rotate(${progress * 270}deg)`, opacity: 0.35 + progress * 0.65 }}>
          <Icon name="refresh" size={20} strokeWidth={2.2} />
        </span>
      </div>
      <div className={`ptr-content ${dragging ? '' : 'is-animated'}`} style={{ transform: dist ? `translateY(${dist}px)` : undefined }}>
        {children}
      </div>
    </div>
  )
}
