import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { saveWorkflowSnippet, generateSnippetId } from './workflowSnippetsStore'

export default function WorkflowSnippetSaveModal({
  open,
  nodeCount = 0,
  edgeCount = 0,
  onSave,
  onClose,
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape' && !saving) onClose?.()
    }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [open, saving, onClose])

  useEffect(() => {
    if (!open) {
      setName('')
      setDescription('')
      setErr('')
    }
  }, [open])

  if (!open) return null

  const handleSubmit = async (e) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      setErr('请填写片段名称')
      return
    }
    setSaving(true)
    setErr('')
    try {
      const record = await Promise.resolve(onSave?.({
        name: trimmed,
        description: description.trim(),
      }))
      if (record) onClose?.()
    } catch (ex) {
      setErr(ex?.message || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return createPortal(
    <div
      className="wf-modal-backdrop wf-modal-backdrop--cream"
      role="presentation"
      onClick={() => { if (!saving) onClose?.() }}
    >
      <div
        className="wf-modal wf-modal--snippet-save wf-modal--cream"
        role="dialog"
        aria-labelledby="wf-snippet-save-title"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="wf-snippet-save-hero">
          <div className="wf-snippet-save-hero-icon" aria-hidden>📦</div>
          <div>
            <span className="wf-snippet-save-kicker">工作流片段</span>
            <h3 id="wf-snippet-save-title">存为流程片段</h3>
            <p>保存选区，之后可折叠插入画布</p>
          </div>
        </header>

        <form className="wf-snippet-save-body" onSubmit={handleSubmit}>
          <div className="wf-snippet-save-pills">
            <span><strong>{nodeCount}</strong> Agent</span>
            <span><strong>{edgeCount}</strong> 连线</span>
            <span className="is-muted">插入后 1 张卡片</span>
          </div>

          <label className="wf-snippet-cream-field">
            <span>片段名称</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：输入层三件套"
              autoFocus
            />
          </label>
          <label className="wf-snippet-cream-field">
            <span>描述（可选）</span>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简要说明用途"
            />
          </label>
          {err && <p className="wf-snippet-save-error" role="alert">{err}</p>}

          <footer className="wf-snippet-save-foot">
            <button type="button" className="wf-snippet-btn wf-snippet-btn--ghost" onClick={onClose} disabled={saving}>
              取消
            </button>
            <button type="submit" className="wf-snippet-btn wf-snippet-btn--primary" disabled={saving}>
              {saving ? '保存中…' : '保存片段'}
            </button>
          </footer>
        </form>
      </div>
    </div>,
    document.body,
  )
}

export function buildSnippetRecord({ name, description, content }) {
  const id = generateSnippetId(name)
  return saveWorkflowSnippet({
    id,
    name,
    description: description || '',
    nodes: content?.nodes || [],
    edges: content?.edges || [],
    favorite: false,
  })
}
