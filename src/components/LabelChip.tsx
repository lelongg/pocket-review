export function LabelChip({ name, color }: { name: string; color: string }) {
  return (
    <span className="label-chip" title={name}>
      <span className="label-chip-dot" style={{ background: `#${color}` }} />
      <span className="label-chip-name">{name}</span>
    </span>
  )
}
