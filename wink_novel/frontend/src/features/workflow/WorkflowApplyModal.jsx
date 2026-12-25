import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { bindChapterWorkflowTemplate, formatApiErrorMessage, listNovels } from '../../api'

export default function WorkflowApplyModal({
  open,
  onClose,
  templateId,
  templateName = '',
  onApplied,
}) {
  const [novels, setNovels] = useState([])
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(false)
  const [applying, setApplying] = useState(false)
  const [msg, setMsg] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setMsg('')
    try {
      const res = await listNovels()
      const list = res.data?.novels || []
      setNovels(Array.isArray(list) ? list : [])
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '加载小说列表失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return undefined
    load()
    const onKey = (e) => { if (e.key === 'Escape') onClose?.() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, load, onClose])

  const q = query.trim().toLowerCase()
  const filtered = novels.filter((n) => {
    const name = typeof n === 'string' ? n : (n.name || n.title || '')
    return !q || String(name).toLowerCase().includes(q)
  })

  const novelName = (n) => String(n?.name || n?.display_name || (typeof n === 'string' ? n : '') || '')

  const handleApply = async () => {
    if (!selected || !templateId) return
    setApplying(true)
    setMsg('')
    try {
      await bindChapterWorkflowTemplate(selected, templateId)
      onApplied?.(selected, templateId)
      onClose?.()
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '绑定失败'))
    } finally {
      setApplying(false)
    }
  }

  if (!open) return null

  return createPortal(
    <div className="wf-modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="wf-modal wf-modal--apply"
        role="dialog"
        aria-labelledby="wf-apply-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="wf-modal-head">
          <h3 id="wf-apply-title">应用到小说</h3>
          <p>将「{templateName || templateId}」绑定为选中小说的章节写作工作流</p>
        </header>
        <div className="wf-modal-body">
          <input
            type="search"
            className="wf-modal-search"
            placeholder="搜索小说…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {loading && <p className="wf-modal-hint">加载中…</p>}
          {!loading && filtered.length === 0 && (
            <p className="wf-modal-hint">暂无小说，请先在首页创建</p>
          )}
          <ul className="wf-apply-novel-list">
            {filtered.map((n) => {
              const name = novelName(n)
              return (
                <li key={name}>
                  <button
                    type="button"
                    className={`wf-apply-novel-item ${selected === name ? 'is-selected' : ''}`}
                    onClick={() => setSelected(name)}
                  >
                    {name}
                  </button>
                </li>
              )
            })}
          </ul>
          {msg && <p className="wf-modal-error">{msg}</p>}
        </div>
        <footer className="wf-modal-foot">
          <button type="button" className="wf-btn-ghost" onClick={onClose}>取消</button>
          <button
            type="button"
            className="wf-btn-raised"
            disabled={!selected || applying}
            onClick={handleApply}
          >
            {applying ? '应用中…' : '确认应用'}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
