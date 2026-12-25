import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

export default function WorkflowConfirmDialog({
  open,
  title = '确认操作',
  message = '',
  confirmLabel = '确定',
  cancelLabel = '取消',
  loading: externalLoading = false,
  danger = false,
  elevated = false,
  onConfirm,
  onClose,
}) {
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) setBusy(false)
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape' && !busy && !externalLoading) onClose?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, busy, externalLoading, onClose])

  if (!open) return null

  const isLoading = busy || externalLoading
  const backdropClass = [
    'wf-market-panel-backdrop',
    'wf-confirm-backdrop',
    elevated ? 'wf-confirm-backdrop--elevated' : '',
  ].filter(Boolean).join(' ')

  const dialogClass = [
    'wf-confirm-dialog',
    elevated ? 'wf-confirm-dialog--elevated' : '',
  ].filter(Boolean).join(' ')

  const handleConfirm = async () => {
    if (isLoading || !onConfirm) return
    setBusy(true)
    try {
      await onConfirm()
      onClose?.()
    } catch {
      // 失败时保持对话框打开，由调用方展示错误
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <>
      <div
        className={backdropClass}
        role="presentation"
        onClick={isLoading ? undefined : onClose}
        aria-hidden
      />
      <div
        className={dialogClass}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="wf-confirm-title"
        aria-describedby="wf-confirm-message"
        aria-busy={isLoading ? 'true' : 'false'}
      >
        <h3 id="wf-confirm-title" className="wf-confirm-dialog-title">{title}</h3>
        {message && (
          <p id="wf-confirm-message" className="wf-confirm-dialog-message">{message}</p>
        )}
        <footer className="wf-confirm-dialog-foot">
          <button
            type="button"
            className="wf-btn-ghost wf-btn-ghost--sm"
            disabled={isLoading}
            onClick={onClose}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`wf-btn-raised wf-btn-raised--sm${danger ? ' wf-btn-raised--danger' : ''}`}
            disabled={isLoading}
            aria-busy={isLoading ? 'true' : 'false'}
            onClick={handleConfirm}
          >
            {isLoading ? '处理中…' : confirmLabel}
          </button>
        </footer>
      </div>
    </>,
    document.body,
  )
}
