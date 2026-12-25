import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { clampQuickInsertPosition } from './quickInsertPosition'
import { getSnippetStats } from './workflowSnippetUtils'

const PAD = 12

export default function WorkflowTemplateDropPopover({
  open,
  x = 0,
  y = 0,
  template = null,
  dropKind = 'workflow',
  canvasRef,
  onClose,
  onPick,
}) {
  const [pos, setPos] = useState({ left: x, top: y })
  const popRef = useRef(null)
  const openGuardRef = useRef(false)

  const stats = template ? getSnippetStats({
    nodes: template.nodes || [],
    edges: template.edges || [],
  }) : { nodeCount: 0, edgeCount: 0 }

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
      setPos({ left: clamped.x, top })
      return
    }
    setPos({ left: clamped.x, top: clamped.y })
  }, [canvasRef, x, y])

  useLayoutEffect(() => {
    if (!open) return undefined
    measurePosition()
    openGuardRef.current = true
    const t = window.setTimeout(() => { openGuardRef.current = false }, 0)
    return () => window.clearTimeout(t)
  }, [open, x, y, measurePosition])

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose?.()
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        onPick?.('collapsed')
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', measurePosition)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', measurePosition)
    }
  }, [measurePosition, onClose, onPick, open])

  const handleBackdropPointerDown = useCallback((e) => {
    if (openGuardRef.current) return
    if (e.button === 2) return
    onClose?.()
  }, [onClose])

  if (!open || !template) return null

  const isSnippet = dropKind === 'snippet'
  const title = template.name || template.id || (isSnippet ? '流程片段' : '工作流')
  const insertTitle = isSnippet ? '插入流程片段' : '插入工作流'
  const collapsedHint = isSnippet
    ? '插入主画布分组框，真实显示内部节点并自动包裹'
    : '插入主画布分组框，真实显示工作流节点并自动包裹'

  return createPortal(
    <div className="wf-quick-insert-layer" role="presentation" data-novelos="1">
      <div
        className="wf-quick-insert-backdrop"
        aria-hidden
        onMouseDown={handleBackdropPointerDown}
      />
      <div
        ref={popRef}
        className="wf-quick-insert-popover wf-template-drop-popover"
        style={{ left: pos.left, top: pos.top }}
        role="dialog"
        aria-label="选择插入方式"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="wf-quick-insert-head">
          <span className="wf-quick-insert-title">{insertTitle}</span>
        </header>
        <p className="wf-template-drop-desc">
          <strong>{title}</strong>
          <span>{stats.nodeCount} Agent · {stats.edgeCount} 连线</span>
        </p>
        <div className="wf-template-drop-options">
          <button
            type="button"
            className="wf-template-drop-option is-recommended"
            onClick={() => onPick?.('collapsed')}
          >
            <span className="wf-template-drop-option-icon">📦</span>
            <span className="wf-template-drop-option-main">
              <strong>包裹为一组</strong>
              <span>{collapsedHint}</span>
            </span>
            <em className="wf-template-drop-option-tag">推荐</em>
          </button>
          <button
            type="button"
            className="wf-template-drop-option"
            onClick={() => onPick?.('expanded')}
          >
            <span className="wf-template-drop-option-icon">⊞</span>
            <span className="wf-template-drop-option-main">
              <strong>展开全部节点</strong>
              <span>在落点展开所有 Agent 与连线，便于微调结构</span>
            </span>
            <em className="wf-template-drop-option-tag is-placeholder" aria-hidden="true">推荐</em>
          </button>
        </div>
        <p className="wf-quick-insert-hint">Enter 折叠插入 · Esc 取消</p>
      </div>
    </div>,
    document.body,
  )
}
