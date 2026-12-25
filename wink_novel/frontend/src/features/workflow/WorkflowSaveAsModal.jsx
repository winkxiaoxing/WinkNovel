import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

export default function WorkflowSaveAsModal({
  open,
  onClose,
  defaultId = '',
  defaultName = '',
  onConfirm,
  saving = false,
}) {
  const [id, setId] = useState(defaultId)
  const [name, setName] = useState(defaultName)

  useEffect(() => {
    if (open) {
      setId(defaultId)
      setName(defaultName)
    }
  }, [open, defaultId, defaultName])

  if (!open) return null

  const handleSubmit = (e) => {
    e.preventDefault()
    const tid = String(id || '').trim().replace(/\s+/g, '_')
    if (!tid) return
    onConfirm?.(tid, String(name || '').trim() || tid)
  }

  return createPortal(
    <div className="wf-modal-backdrop" role="presentation" onClick={onClose}>
      <form
        className="wf-modal wf-modal--save-as"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <header className="wf-modal-head">
          <h3>保存工作流</h3>
          <p>为当前工作流指定 ID 与显示名称</p>
        </header>
        <div className="wf-modal-body">
          <label className="wf-field">
            <span>工作流 ID</span>
            <input
              type="text"
              value={id}
              onChange={(e) => setId(e.target.value)}
              placeholder="英文、数字、下划线"
              required
              pattern="[a-zA-Z0-9_-]+"
            />
          </label>
          <label className="wf-field">
            <span>显示名称</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="我的工作流"
            />
          </label>
        </div>
        <footer className="wf-modal-foot">
          <button type="button" className="wf-btn-ghost" onClick={onClose}>取消</button>
          <button type="submit" className="wf-btn-raised" disabled={saving}>
            {saving ? '保存中…' : '保存'}
          </button>
        </footer>
      </form>
    </div>,
    document.body,
  )
}
