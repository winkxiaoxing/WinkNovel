import { useEffect, useRef, useState } from 'react'
import {
  createNovelWorkspace,
  EMPTY_OUTLINE,
  formatApiErrorMessage,
  normalizeNovelOutline,
} from './createStudio/novelCreateUtils'

export default function CreateNovelPickerModal({ open, onClose, onBuildOutline, onSuccess }) {
  const [mode, setMode] = useState('pick') // 'pick' | 'blank'
  const [novelName, setNovelName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef(null)

  useEffect(() => {
    if (!open) {
      setMode('pick')
      setNovelName('')
      setError('')
      setSaving(false)
    }
  }, [open])

  useEffect(() => {
    if (mode === 'blank') {
      const t = setTimeout(() => inputRef.current?.focus(), 60)
      return () => clearTimeout(t)
    }
  }, [mode])

  useEffect(() => {
    if (!open) return
    const handler = (e) => { if (e.key === 'Escape') onClose?.() }
    document.addEventListener('keydown', handler)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', handler)
      document.body.style.overflow = prev
    }
  }, [open, onClose])

  const handleCreateBlank = async () => {
    const name = novelName.trim()
    if (!name) { setError('请输入书名'); return }
    setSaving(true)
    setError('')
    try {
      const outline = normalizeNovelOutline(EMPTY_OUTLINE, { novelName: name })
      const created = await createNovelWorkspace({ novelName: name, outline, mode: 'draft' })
      onSuccess?.(created)
    } catch (e) {
      setError(formatApiErrorMessage(e, '创建失败'))
      setSaving(false)
    }
  }

  if (!open) return null

  return (
    <div className="create-picker-backdrop" onClick={onClose} role="presentation">
      <div
        className="create-picker-modal"
        role="dialog"
        aria-modal="true"
        aria-label="新建小说"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="create-picker-head">
          <div className="create-picker-heading">
            {mode === 'blank' && (
              <button
                type="button"
                className="create-picker-back"
                onClick={() => { setMode('pick'); setError('') }}
                aria-label="返回"
              >
                ←
              </button>
            )}
            {mode === 'pick' ? '新建小说' : '新建空白小说'}
          </div>
          <button type="button" className="create-picker-close" onClick={onClose} aria-label="关闭">×</button>
        </div>

        {mode === 'pick' && (
          <div className="create-picker-body">
            <p className="create-picker-sub">选择创建方式，两条路径最终都能完成作品</p>
            <div className="create-picker-cards">
              <button
                type="button"
                className="create-picker-card create-picker-card--featured"
                onClick={() => { onClose?.(); onBuildOutline?.() }}
              >
                <span className="create-picker-card-icon" aria-hidden>◇</span>
                <span className="create-picker-card-text">
                  <span className="create-picker-card-title">通过大纲构建</span>
                  <span className="create-picker-card-desc">填写问卷、粘贴大纲或 AI 共创，生成完整结构后一键创建工作空间</span>
                  <span className="create-picker-card-tag">推荐 · 结构更完整</span>
                </span>
                <span className="create-picker-card-arrow" aria-hidden>→</span>
              </button>

              <button
                type="button"
                className="create-picker-card"
                onClick={() => setMode('blank')}
              >
                <span className="create-picker-card-icon" aria-hidden>✦</span>
                <span className="create-picker-card-text">
                  <span className="create-picker-card-title">新建空白小说</span>
                  <span className="create-picker-card-desc">只需一个书名，立即创建书架，大纲和正文可进工作空间后再写</span>
                  <span className="create-picker-card-tag">快速上手</span>
                </span>
                <span className="create-picker-card-arrow" aria-hidden>→</span>
              </button>
            </div>
          </div>
        )}

        {mode === 'blank' && (
          <div className="create-picker-body">
            <p className="create-picker-sub">输入书名后立即创建书架，所有大纲字段可在工作空间中随时补全。</p>
            <label className="create-picker-name-label">
              <span>书名</span>
              <input
                ref={inputRef}
                type="text"
                placeholder="例：灵气复苏后的打工人修仙记"
                value={novelName}
                onChange={(e) => setNovelName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !saving) handleCreateBlank() }}
                disabled={saving}
                className="create-picker-name-input"
              />
            </label>
            {error && <div className="error-banner" style={{ marginTop: 8 }}>{error}</div>}
            <div className="create-picker-blank-actions">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => { setMode('pick'); setError('') }}
                disabled={saving}
              >
                ← 返回
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={handleCreateBlank}
                disabled={saving || !novelName.trim()}
              >
                {saving ? '创建中…' : '立即创建书架 →'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
