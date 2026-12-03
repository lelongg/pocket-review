export function Avatar({ src, size = 24, alt = '' }: { src: string; size?: number; alt?: string }) {
  const url = src.includes('?') ? `${src}&s=${size * 2}` : `${src}?s=${size * 2}`
  return (
    <img
      src={url}
      alt={alt}
      width={size}
      height={size}
      loading="lazy"
      style={{ borderRadius: '50%', flexShrink: 0, background: 'var(--bg-inset)' }}
    />
  )
}
