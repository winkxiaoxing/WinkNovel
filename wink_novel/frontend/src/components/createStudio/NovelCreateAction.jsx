import { useEffect, useState } from 'react'
import {
  EMPTY_OUTLINE,
  computeOutlineCompleteness,
  createNovelWorkspace,
  formatApiErrorMessage,
  isOutlineWritingReady,
  resolveNovelName,
} from './novelCreateUtils'

/**
 * 紧凑「创建工作空间」按钮：书名仅取自大纲预览中的字段，不单独占一行。
 */
export default function NovelCreateAction({
  outline,
  answers = {},
  conversations = {},
  tmpDir = '',
  busy = false,
  onSuccess,
  onProgressChange,
  updateStudioProgress = true,
  className = '',
  title,
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const effectiveOutline = outline || EMPTY_OUTLINE
  const completeness = computeOutlineCompleteness(effectiveOutline)
  const writingReady = isOutlineWritingReady(effectiveOutline)
  const novelName = resolveNovelName(effectiveOutline)
  const disabled = busy || saving || !novelName

  useEffect(() => {
    if (!updateStudioProgress || !onProgressChange) return
    onProgressChange({
      label: '大纲完整度',
      value: completeness.ratio,
      meta: completeness.meta,
    })
  }, [updateStudioProgress, onProgressChange, completeness.ratio, completeness.meta])

  const handleCreate = async () => {
    if (!novelName) {
      setError('请在大纲预览中填写书名')
      return
    }
    if (!writingReady) {
      const ok = window.confirm(
        '大纲核心块尚未齐全，现在创建会进入「待生成大纲」状态，你可以进工作空间后继续补。\n\n仍要现在创建吗？',
      )
      if (!ok) return
    }
    setSaving(true)
    setError('')
    try {
      const created = await createNovelWorkspace({
        novelName,
        outline: effectiveOutline,
        answers,
        conversations,
        tmpDir,
        mode: writingReady ? 'ready' : 'draft',
      })
      onSuccess?.(created)
    } catch (e) {
      setError(formatApiErrorMessage(e, '创建失败'))
    } finally {
      setSaving(false)
    }
  }

  const btnTitle = title
    || (novelName
      ? `以大纲预览中的书名「${novelName}」创建工作空间`
      : '请在大纲预览顶部双击填写书名')

  return (
    <span className={`novel-create-action ${className}`.trim()}>
      <button
        type="button"
        className="btn-primary novel-create-action-btn"
        onClick={handleCreate}
        disabled={disabled}
        title={btnTitle}
      >
        {saving ? '创建中…' : '创建工作空间 →'}
      </button>
      {error ? <span className="novel-create-action-error">{error}</span> : null}
    </span>
  )
}
