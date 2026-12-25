import { createPortal } from 'react-dom'

const SHORTCUTS = [
  ['Ctrl + K', '命令面板（导航 / 打开工作流）'],
  ['Ctrl + S', '保存 / 另存为'],
  ['Delete', '删除选中节点'],
  ['?', '显示快捷键'],
  ['Esc', '关闭弹窗'],
]

export default function WorkflowShortcutsModal({ open, onClose }) {
  if (!open) return null
  return createPortal(
    <div className="wf-modal-backdrop wf-modal-backdrop--blur" role="presentation" onClick={onClose}>
      <div className="wf-modal wf-modal--shortcuts" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <header className="wf-modal-head">
          <h3>快捷键</h3>
        </header>
        <div className="wf-modal-body">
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
    </div>,
    document.body,
  )
}
