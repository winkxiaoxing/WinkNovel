import { useEffect, useRef, useState } from 'react'
import { APP_THEMES, THEME_BY_ID } from '../themes'

export default function ThemePicker({ theme, onChange }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)
  const current = THEME_BY_ID[theme] ?? THEME_BY_ID.dark

  useEffect(() => {
    if (!open) return
    const onDoc = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false)
    }
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const basic = APP_THEMES.filter((t) => t.category === 'basic')
  const guofeng = APP_THEMES.filter((t) => t.category === 'guofeng')

  const pick = (id) => {
    onChange(id)
    setOpen(false)
  }

  return (
    <div className="theme-picker" ref={rootRef}>
      <button
        type="button"
        className="theme-toggle theme-picker-trigger"
        onClick={() => setOpen((v) => !v)}
        title={`界面风格：${current.name}`}
        aria-expanded={open}
        aria-haspopup="listbox"
      >
        <span className="theme-picker-trigger-icon">{current.icon}</span>
      </button>

      {open && (
        <div className="theme-picker-panel" role="listbox" aria-label="选择界面风格">
          <div className="theme-picker-head">
            <span className="theme-picker-head-title">界面风格</span>
          </div>

          <div className="theme-picker-group">
            <span className="theme-picker-group-label">基础</span>
            <div className="theme-picker-grid">
              {basic.map((t) => (
                <ThemeOption key={t.id} theme={t} active={theme === t.id} onPick={pick} />
              ))}
            </div>
          </div>

          <div className="theme-picker-group">
            <span className="theme-picker-group-label">国风诗意</span>
            <div className="theme-picker-grid theme-picker-grid--guofeng">
              {guofeng.map((t) => (
                <ThemeOption key={t.id} theme={t} active={theme === t.id} onPick={pick} />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function ThemeOption({ theme, active, onPick }) {
  const hasBg = Boolean(theme.bgImage)
  return (
    <button
      type="button"
      role="option"
      aria-selected={active}
      className={`theme-picker-option ${active ? 'is-active' : ''} ${hasBg ? 'has-bg' : ''}`}
      onClick={() => onPick(theme.id)}
      title={theme.desc}
    >
      <span
        className="theme-picker-swatch"
        style={
          hasBg
            ? {
                backgroundImage: `url(${theme.bgImage})`,
                backgroundColor: theme.preview,
              }
            : { backgroundColor: theme.preview }
        }
      />
      <span className="theme-picker-option-body">
        <span className="theme-picker-option-name">
          <span className="theme-picker-option-icon">{theme.icon}</span>
          {theme.name}
        </span>
        <span className="theme-picker-option-desc">{theme.desc}</span>
      </span>
      {active && <span className="theme-picker-check">✓</span>}
    </button>
  )
}
