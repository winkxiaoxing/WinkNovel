import { useEffect, useState } from 'react'

/** NovelOS 环境层：星空、光晕、呼吸流光（纯 CSS，主题切换 cross-fade） */
export default function WorkflowAmbience() {
  const [themeKey, setThemeKey] = useState(() => document.documentElement.getAttribute('data-theme') || 'dark')
  const [fade, setFade] = useState(false)

  useEffect(() => {
    const root = document.documentElement
    const observer = new MutationObserver(() => {
      const next = root.getAttribute('data-theme') || 'dark'
      setThemeKey((prev) => {
        if (prev !== next) {
          setFade(true)
          window.setTimeout(() => setFade(false), 360)
        }
        return next
      })
    })
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-theme-mode'] })
    return () => observer.disconnect()
  }, [])

  return (
    <div
      className={`novelos-ambience ${fade ? 'is-theme-fading' : ''}`}
      data-theme-key={themeKey}
      aria-hidden
    >
      <div className="novelos-ambience__gradient" />
      <div className="novelos-ambience__orb novelos-ambience__orb--1" />
      <div className="novelos-ambience__orb novelos-ambience__orb--2" />
      <div className="novelos-ambience__orb novelos-ambience__orb--3" />
      <div className="novelos-ambience__grid" />
      <div className="novelos-ambience__stars" />
    </div>
  )
}
