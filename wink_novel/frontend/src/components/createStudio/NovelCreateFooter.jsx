import { useEffect, useState } from 'react'
import {
  EMPTY_OUTLINE,
  computeOutlineCompleteness,
  createNovelWorkspace,
  formatApiErrorMessage,
  isOutlineWritingReady,
  resolveNovelName,
} from './novelCreateUtils'

export default function NovelCreateFooter({
  outline,
  answers = {},
  conversations = {},
  tmpDir = '',
  defaultNovelName = '',
  busy = false,
  onSuccess,
  onProgressChange,
  hint = '',
  secondaryAction = null,
  updateStudioProgress = true,
}) {
  const [novelName, setNovelName] = useState(defaultNovelName)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const effectiveOutline = outline || EMPTY_OUTLINE
  const completeness = computeOutlineCompleteness(effectiveOutline)
  const writingReady = isOutlineWritingReady(effectiveOutline)
  const resolvedName = resolveNovelName(effectiveOutline, novelName)
  const nameReady = Boolean((novelName || resolvedName).trim())
  const disabled = busy || saving

  useEffect(() => {
    if (defaultNovelName && !novelName) setNovelName(defaultNovelName)
  }, [defaultNovelName, novelName])

  useEffect(() => {
    if (!updateStudioProgress || !onProgressChange) return
    onProgressChange({
      label: '大纲完整度',
      value: completeness.ratio,
      meta: completeness.meta,
    })
  }, [updateStudioProgress, onProgressChange, completeness.ratio, completeness.meta])

  const handleCreate = async (mode) => {
    const name = (novelName || resolvedName).trim()
    if (!name) {
      setError('请先填写书名')
      return
    }
    if (mode === 'ready' && !writingReady) {
      const ok = window.confirm(
        '大纲核心块尚未齐全，现在创建会进入「待生成大纲」状态，你可以进工作空间后继续补。\n\n仍要现在创建吗？',
      )
      if (!ok) return
    }
    setSaving(true)
    setError('')
    try {
      const created = await createNovelWorkspace({
        novelName: name,
        outline: effectiveOutline,
        answers,
        conversations,
        tmpDir,
        mode: mode === 'ready' && writingReady ? 'ready' : 'draft',
      })
      onSuccess?.(created)
    } catch (e) {
      setError(formatApiErrorMessage(e, '创建失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <footer className="novel-create-footer">
      <div className="novel-create-footer-main">
        <label className="novel-create-footer-name">
          <span>书名</span>
          <input
            type="text"
            placeholder={resolvedName || '填写书名（必填）'}
            value={novelName}
            onChange={(e) => setNovelName(e.target.value)}
            disabled={disabled}
          />
        </label>
        <div>
          {hint ? <p className="novel-create-footer-tip">{hint}</p> : null}
          <p className="novel-create-footer-tip novel-create-footer-tip--muted">
            完整度 {completeness.ratio}% · {completeness.meta}
          </p>
        </div>
      </div>
      {error ? <p className="novel-create-footer-error error-banner">{error}</p> : null}
      <div className="novel-create-footer-actions">
        {secondaryAction}
        <button
          type="button"
          className="btn-ghost"
          onClick={() => handleCreate('draft')}
          disabled={disabled || !nameReady}
        >
          {saving ? '创建中…' : '先创建草稿书架'}
        </button>
        <button
          type="button"
          className="btn-primary"
          onClick={() => handleCreate('ready')}
          disabled={disabled || !nameReady}
        >
          {saving ? '创建中…' : (writingReady ? '正式开写 →' : '创建工作空间 →')}
        </button>
      </div>
    </footer>
  )
}
