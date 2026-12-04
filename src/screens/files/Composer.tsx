import { useEffect, useRef, type ReactNode } from 'react'
import './comments.css'

export function Composer({
  value,
  onChange,
  onSubmit,
  placeholder,
  autoFocus,
  hint,
  tools,
  error,
  children,
}: {
  value: string
  onChange: (v: string) => void
  onSubmit?: () => void
  placeholder?: string
  autoFocus?: boolean
  hint?: ReactNode
  tools?: ReactNode
  error?: string | null
  children: ReactNode
}) {
  const ref = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!autoFocus || !ref.current) return
    const el = ref.current
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
    const r = el.getBoundingClientRect()
    if (r.bottom > window.innerHeight - 80 || r.top < 120) el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [autoFocus])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const cs = getComputedStyle(el)
    const min = parseFloat(cs.minHeight) || 96
    const max = parseFloat(cs.maxHeight) || 320
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight + 2, min), max)}px`
  }, [value])

  return (
    <div className="composer">
      {hint && <div className="composer-hint">{hint}</div>}
      <textarea
        ref={ref}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && onSubmit) {
            e.preventDefault()
            onSubmit()
          }
        }}
      />
      {tools && <div className="composer-tools">{tools}</div>}
      {error && <div className="composer-error">{error}</div>}
      <div className="composer-actions">{children}</div>
    </div>
  )
}
