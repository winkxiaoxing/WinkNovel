import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IconSpark } from './WorkflowIcons'

const GROUP_LABEL = {
  nav: '导航',
  action: '操作',
  workflow: '打开工作流',
}

function fuzzyScore(text, query) {
  const t = String(text || '').toLowerCase()
  const q = String(query || '').toLowerCase()
  if (!q) return 1
  if (t.includes(q)) return 100 - t.indexOf(q)
  let ti = 0
  let matched = 0
  for (const ch of q) {
    const idx = t.indexOf(ch, ti)
    if (idx === -1) return 0
    matched += 1
    ti = idx + 1
  }
  return matched === q.length ? 10 : 0
}

/**
 * NovelOS 全局命令面板（Ctrl/Cmd + K）
 * commands: [{ id, group, label, hint, keywords, Icon, run }]
 */
export default function WorkflowCommandPalette({ open, onClose, commands = [] }) {
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef(null)
  const listRef = useRef(null)

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActiveIdx(0)
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [open])

  const filtered = useMemo(() => {
    const q = query.trim()
    const scored = commands
      .map((c) => ({
        cmd: c,
        score: Math.max(
          fuzzyScore(c.label, q),
          fuzzyScore(c.keywords || '', q) * 0.8,
          fuzzyScore(c.hint || '', q) * 0.5,
        ),
      }))
      .filter((s) => s.score > 0)
    scored.sort((a, b) => b.score - a.score)
    return scored.slice(0, 24).map((s) => s.cmd)
  }, [commands, query])

  useEffect(() => {
    setActiveIdx(0)
  }, [query])

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose?.()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIdx((i) => Math.min(filtered.length - 1, i + 1))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIdx((i) => Math.max(0, i - 1))
      } else if (e.key === 'Enter') {
        e.preventDefault()
        const cmd = filtered[activeIdx]
        if (cmd) {
          onClose?.()
          cmd.run?.()
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, filtered, activeIdx, onClose])

  useEffect(() => {
    const el = listRef.current?.querySelector('.is-active')
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeIdx])

  if (!open) return null

  const grouped = []
  let lastGroup = null
  filtered.forEach((cmd, i) => {
    if (cmd.group !== lastGroup) {
      grouped.push({ type: 'header', id: `hd-${cmd.group}-${i}`, label: GROUP_LABEL[cmd.group] || cmd.group })
      lastGroup = cmd.group
    }
    grouped.push({ type: 'cmd', id: cmd.id, cmd, index: i })
  })

  return createPortal(
    <div className="wf-cmdk-portal wf-studio" data-novelos="1" data-surface="studio">
      <div className="wf-modal-backdrop wf-modal-backdrop--blur wf-cmdk-backdrop" role="presentation" onClick={onClose}>
        <div
          className="wf-cmdk"
          role="dialog"
          aria-modal="true"
          aria-label="命令面板"
          onClick={(e) => e.stopPropagation()}
        >
        <div className="wf-cmdk-input-wrap">
          <IconSpark size={16} />
          <input
            ref={inputRef}
            type="text"
            className="wf-cmdk-input"
            placeholder="输入命令、工作流名称…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="搜索命令"
          />
          <kbd>Esc</kbd>
        </div>
        <div className="wf-cmdk-list" ref={listRef} role="listbox">
          {grouped.length === 0 && (
            <p className="wf-cmdk-empty">没有匹配的命令</p>
          )}
          {grouped.map((row) => {
            if (row.type === 'header') {
              return <div key={row.id} className="wf-cmdk-group">{row.label}</div>
            }
            const { cmd, index } = row
            const Icon = cmd.Icon || IconSpark
            return (
              <button
                key={row.id}
                type="button"
                role="option"
                aria-selected={index === activeIdx}
                className={`wf-cmdk-item ${index === activeIdx ? 'is-active' : ''}`}
                onMouseEnter={() => setActiveIdx(index)}
                onClick={() => {
                  onClose?.()
                  cmd.run?.()
                }}
              >
                <span className="wf-cmdk-item-icon"><Icon size={15} /></span>
                <span className="wf-cmdk-item-label">{cmd.label}</span>
                {cmd.hint && <span className="wf-cmdk-item-hint">{cmd.hint}</span>}
              </button>
            )
          })}
        </div>
        <footer className="wf-cmdk-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
          <span><kbd>Enter</kbd> 执行</span>
          <span className="wf-cmdk-foot-brand">NovelOS Command</span>
        </footer>
        </div>
      </div>
    </div>,
    document.body,
  )
}
