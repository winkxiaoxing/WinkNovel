export function presetSourceLabel(source) {
  if (source === 'user') return '自定义'
  if (source === 'builtin') return '官方'
  return ''
}

export default function PresetSourceTag({ source, className = '' }) {
  const label = presetSourceLabel(source)
  if (!label) return null
  const variant = source === 'user' ? 'user' : 'builtin'
  const extra = className ? ` ${className}` : ''
  return (
    <span className={`prompt-source-tag prompt-source-tag--${variant}${extra}`}>
      {label}
    </span>
  )
}
