import { useEffect } from 'react'

/**
 * 新建工作室通用确认/提示弹层（替代 window.confirm / alert）
 */
export default function StudioConfirmModal({
  open = false,
  title = '请确认',
  message = '',
  detail = '',
  tone = 'default', // default | danger | info
  confirmLabel = '确定',
  cancelLabel = '取消',
  showCancel = true,
  onConfirm,
  onCancel,
  busy = false,
}) {
  useEffect(() => {
    if (!open) return undefined
    const handler = (e) => {
      if (e.key === 'Escape' && !busy) onCancel?.()
    }
    document.addEventListener('keydown', handler)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', handler)
      document.body.style.overflow = prev
    }
  }, [open, busy, onCancel])

  if (!open) return null

  return (
    <div
      className="studio-confirm-backdrop"
      role="presentation"
      onClick={() => { if (!busy) onCancel?.() }}
    >
      <div
        className={`studio-confirm-modal studio-confirm-modal--${tone}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="studio-confirm-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="studio-confirm-head">
          <h3 id="studio-confirm-title">{title}</h3>
          <button
            type="button"
            className="studio-confirm-close"
            onClick={() => { if (!busy) onCancel?.() }}
            aria-label="关闭"
            disabled={busy}
          >
            ×
          </button>
        </div>
        <div className="studio-confirm-body">
          {message ? <p className="studio-confirm-message">{message}</p> : null}
          {detail ? <pre className="studio-confirm-detail">{detail}</pre> : null}
        </div>
        <div className="studio-confirm-actions">
          {showCancel ? (
            <button
              type="button"
              className="btn-ghost"
              onClick={() => onCancel?.()}
              disabled={busy}
            >
              {cancelLabel}
            </button>
          ) : null}
          <button
            type="button"
            className={`btn-primary${tone === 'danger' ? ' studio-confirm-danger-btn' : ''}`}
            onClick={() => onConfirm?.()}
            disabled={busy}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
