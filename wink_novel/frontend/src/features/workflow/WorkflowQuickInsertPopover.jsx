import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { listPaletteNodes, nodeMeta } from './nodeRegistry'
import { getRecentNodeTypes, recordNodeTypeUse } from './workflowActivityStore'
import { clampQuickInsertPosition, MIN_LIST_H } from './quickInsertPosition'

const PAD = 12

export default function WorkflowQuickInsertPopover({
  open,
  x = 0,
  y = 0,
  canvasRef,
  onClose,
  onPick,
}) {
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const [pos, setPos] = useState({ left: x, top: y, maxHeight: 380 })
  const inputRef = useRef(null)
  const popRef = useRef(null)
  const openGuardRef = useRef(false)

  const items = useMemo(() => {
    const palette = listPaletteNodes()
    const recentIds = getRecentNodeTypes(6)
    const recentSet = new Set(recentIds)
    const q = query.trim().toLowerCase()

    const filtered = palette.filter((item) => {
      if (!q) return true
      const hay = `${item.label} ${item.description || ''} ${item.id} ${item.agent || ''}`.toLowerCase()
      return hay.includes(q)
    })

    const recent = filtered.filter((i) => recentSet.has(i.id))
    const rest = filtered.filter((i) => !recentSet.has(i.id))
    const sortRecent = recent.sort((a, b) => recentIds.indexOf(a.id) - recentIds.indexOf(b.id))
    return [...sortRecent, ...rest]
  }, [query])

  const measurePosition = useCallback(() => {
    const bounds = canvasRef?.current?.getBoundingClientRect?.()
    const clamped = clampQuickInsertPosition(x, y, bounds)
    const pop = popRef.current

    if (pop && bounds) {
      const popRect = pop.getBoundingClientRect()
      let top = clamped.y
      if (top + popRect.height > bounds.top + bounds.height - PAD) {
        top = Math.max(bounds.top + PAD, bounds.top + bounds.height - popRect.height - PAD)
      }
      const maxHeight = Math.max(
        MIN_LIST_H,
        Math.min(clamped.maxHeight, bounds.top + bounds.height - top - PAD),
      )
      setPos({ left: clamped.x, top, maxHeight })
      return
    }

    setPos({ left: clamped.x, top: clamped.y, maxHeight: clamped.maxHeight })
  }, [canvasRef, x, y])

  useLayoutEffect(() => {
    if (!open) return undefined
    setQuery('')
    setActiveIdx(0)
    measurePosition()
    openGuardRef.current = true
    const guardTimer = window.setTimeout(() => {
      openGuardRef.current = false
    }, 0)
    return () => window.clearTimeout(guardTimer)
  }, [open, x, y, measurePosition, items.length])

  useEffect(() => {
    if (!open) return undefined
    const t = window.setTimeout(() => inputRef.current?.focus(), 0)
    window.addEventListener('resize', measurePosition)
    return () => {
      window.removeEventListener('resize', measurePosition)
      window.clearTimeout(t)
    }
  }, [open, measurePosition])

  useEffect(() => {
    setActiveIdx(0)
  }, [query])

  const pick = useCallback((item) => {
    if (!item) return
    recordNodeTypeUse(item.id)
    onPick?.(item)
    onClose?.()
  }, [onClose, onPick])

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose?.()
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIdx((i) => Math.min(i + 1, Math.max(0, items.length - 1)))
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIdx((i) => Math.max(i - 1, 0))
      }
      if (e.key === 'Enter' && items[activeIdx]) {
        e.preventDefault()
        pick(items[activeIdx])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeIdx, items, onClose, open, pick])

  const handleBackdropPointerDown = useCallback((e) => {
    if (openGuardRef.current) return
    if (e.button === 2) return
    onClose?.()
  }, [onClose])

  if (!open) return null

  const popStyle = {
    left: pos.left,
    top: pos.top,
    maxHeight: pos.maxHeight,
  }

  return createPortal(
    <div className="wf-quick-insert-layer" role="presentation" data-novelos="1">
      <div
        className="wf-quick-insert-backdrop"
        aria-hidden
        onMouseDown={handleBackdropPointerDown}
      />
      <div
        ref={popRef}
        className="wf-quick-insert-popover"
        style={popStyle}
        role="dialog"
        aria-label="快速插入组件"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="wf-quick-insert-head">
          <span className="wf-quick-insert-title">快速插入组件</span>
        </header>
        <input
          ref={inputRef}
          type="search"
          className="wf-quick-insert-input"
          placeholder="搜索 Agent 或组件…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="搜索组件"
        />
        <ul className="wf-quick-insert-list" role="listbox">
          {items.length === 0 && (
            <li className="wf-quick-insert-empty">无匹配组件</li>
          )}
          {items.map((item, idx) => {
            const meta = nodeMeta(item.id) || item
            return (
              <li key={item.id} role="option" aria-selected={idx === activeIdx}>
                <button
                  type="button"
                  className={`wf-quick-insert-item${idx === activeIdx ? ' is-active' : ''}`}
                  onClick={() => pick(item)}
                  onMouseEnter={() => setActiveIdx(idx)}
                >
                  <span className="wf-quick-insert-item-icon">{meta.icon || '•'}</span>
                  <span className="wf-quick-insert-item-main">
                    <strong>{item.label}</strong>
                    <span>{item.description || meta.description || ''}</span>
                  </span>
                  {getRecentNodeTypes(6).includes(item.id) && (
                    <span className="wf-quick-insert-item-tag">最近</span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
        <p className="wf-quick-insert-hint">↑↓ 选择 · Enter 插入 · Esc 关闭</p>
      </div>
    </div>,
    document.body,
  )
}
