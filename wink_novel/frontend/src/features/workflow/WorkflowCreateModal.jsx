import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export default function WorkflowCreateModal({
  open,
  creating = false,
  onClose,
  onConfirm,
  defaultName = '',
  defaultDescription = '',
}) {
  const nameRef = useRef(null)
  const [name, setName] = useState(defaultName)
  const [description, setDescription] = useState(defaultDescription)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setName(defaultName)
    setDescription(defaultDescription)
    setError('')
    const t = window.setTimeout(() => nameRef.current?.focus?.(), 40)
    return () => window.clearTimeout(t)
  }, [open, defaultName, defaultDescription])

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape' && !creating) onClose?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, creating, onClose])

  if (!open) return null

  const handleSubmit = async (e) => {
    e.preventDefault()
    const trimmedName = String(name || '').trim()
    if (!trimmedName) {
      setError('请填写工作流名称')
      nameRef.current?.focus?.()
      return
    }
    if (trimmedName.length > 80) {
      setError('名称请控制在 80 字以内')
      return
    }
    const trimmedDesc = String(description || '').trim()
    if (trimmedDesc.length > 500) {
      setError('介绍请控制在 500 字以内')
      return
    }
    setError('')
    try {
      await onConfirm?.({
        name: trimmedName,
        description: trimmedDesc,
      })
    } catch (err) {
      setError(err?.message || '创建失败')
    }
  }

  return createPortal(
    <div
      className="wf-modal-backdrop"
      role="presentation"
      onClick={creating ? undefined : onClose}
    >
      <form
        className="wf-modal wf-modal--workflow-create"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-create-title"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <header className="wf-modal-head">
          <h3 id="wf-create-title">新建工作流</h3>
          <p>先填写名称与介绍，确认后进入创作中心空白画布</p>
        </header>
        <div className="wf-modal-body">
          <label className="wf-field">
            <span>工作流名称</span>
            <input
              ref={nameRef}
              type="text"
              value={name}
              maxLength={80}
              placeholder="例如：章节写作主流程"
              disabled={creating}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
          <label className="wf-field">
            <span>大致介绍 <em className="wf-field-optional">可选</em></span>
            <textarea
              value={description}
              maxLength={500}
              rows={4}
              placeholder="简要说明用途、适用场景或设计思路…"
              disabled={creating}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          {error ? <p className="wf-modal-error">{error}</p> : null}
        </div>
        <footer className="wf-modal-foot">
          <button type="button" className="wf-btn-ghost" disabled={creating} onClick={onClose}>
            取消
          </button>
          <button type="submit" className="wf-btn-raised" disabled={creating}>
            {creating ? '创建中…' : '创建并打开'}
          </button>
        </footer>
      </form>
    </div>,
    document.body,
  )
}
