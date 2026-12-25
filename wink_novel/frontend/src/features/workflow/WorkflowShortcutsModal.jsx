import { createPortal } from 'react-dom'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { COPY } from './workflowCopy'

const SHORTCUTS = [
  ['Ctrl + K', '命令面板（导航 / 打开策略）'],
  ['Ctrl + S', '保存 / 另存为'],
  ['Ctrl + C', '复制选中节点'],
  ['Ctrl + V', '粘贴节点'],
  ['Ctrl + D', '原位复制节点'],
  ['Ctrl + Z', '撤销'],
  ['Ctrl + Y / Ctrl + Shift + Z', '重做'],
  ['Ctrl + A', '全选节点'],
  ['Delete', '删除选中节点 / 连线'],
  ['Ctrl + 点击', '多选节点 / 连线（Mac：⌘ + 点击）'],
  ['Ctrl + 0', '画布缩放重置为 100%'],
  ['Ctrl + + / -', '放大 / 缩小画布'],
  ['Space + 拖拽', '平移画布'],
  ['中键拖拽', '平移画布'],
  ['双击节点', '打开节点配置面板'],
  ['双击画布空白', '快速插入组件'],
  ['左键拖拽空白', '框选节点'],
  ['右键', '节点 / 连线 / 画布菜单（保留多选）'],
  ['Esc', '关闭弹窗 / 取消画布选区'],
  ['?', '显示快捷键'],
]

export default function WorkflowShortcutsModal({ open, onClose }) {
  const openGuardRef = useRef(false)

  useLayoutEffect(() => {
    if (!open) return undefined
    openGuardRef.current = true
    const t = window.setTimeout(() => { openGuardRef.current = false }, 120)
    return () => window.clearTimeout(t)
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose?.()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, onClose])

  const handleBackdropPointerDown = useCallback((e) => {
    if (openGuardRef.current) return
    if (e.button === 2) return
    if (e.target === e.currentTarget) onClose?.()
  }, [onClose])

  if (!open) return null
  return createPortal(
    <div className="wf-shortcuts-portal" role="presentation" data-novelos="1">
      <div
        className="wf-modal-backdrop wf-modal-backdrop--blur wf-shortcuts-backdrop"
        role="presentation"
        onMouseDown={handleBackdropPointerDown}
      >
        <div
          className="wf-modal wf-modal--shortcuts"
          role="dialog"
          aria-modal="true"
          aria-labelledby="wf-shortcuts-title"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <header className="wf-modal-head">
            <h3 id="wf-shortcuts-title">{COPY.shortcutsTitle}</h3>
          </header>
          <div className="wf-modal-body wf-modal-body--scroll">
            <ul className="wf-shortcuts-list">
              {SHORTCUTS.map(([key, desc]) => (
                <li key={key}>
                  <kbd>{key}</kbd>
                  <span>{desc}</span>
                </li>
              ))}
            </ul>
          </div>
          <footer className="wf-modal-foot">
            <button type="button" className="wf-btn-primary" onClick={onClose}>知道了</button>
          </footer>
        </div>
      </div>
    </div>,
    document.body,
  )
}
