import { useEffect } from 'react'
import { createPortal } from 'react-dom'

export default function WorkflowConfirmModal({
  open = false,
  title = '请确认',
  message = '',
  detail = '',
  tone = 'default',
  confirmLabel = '确定',
  cancelLabel = '取消',
  discardLabel = '',
  onConfirm,
  onCancel,
  onDiscard,
  busy = false,
}) {
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape' && !busy) onCancel?.()
    }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [open, busy, onCancel])

  if (!open) return null

  return createPortal(
    <div
      className="wf-modal-backdrop wf-modal-backdrop--blur"
      role="presentation"
      onClick={() => { if (!busy) onCancel?.() }}
    >
      <div
        className={`wf-modal wf-modal--confirm wf-modal--confirm-${tone}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-confirm-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="wf-modal-head">
          <h3 id="wf-confirm-title">{title}</h3>
          {message ? <p>{message}</p> : null}
        </header>
        {detail ? (
          <div className="wf-modal-body">
            <p className="wf-confirm-detail">{detail}</p>
          </div>
        ) : null}
        <footer className="wf-modal-foot">
          <button
            type="button"
            className="wf-btn-ghost wf-modal-foot-cancel"
            onClick={() => onCancel?.()}
            disabled={busy}
          >
            {cancelLabel}
          </button>
          {discardLabel ? (
            <button
              type="button"
              className="wf-btn-ghost wf-btn-ghost--warn"
              onClick={() => onDiscard?.()}
              disabled={busy}
            >
              {discardLabel}
            </button>
          ) : null}
          <button
            type="button"
            className={`wf-btn-raised${tone === 'danger' ? ' wf-btn-raised--danger' : ''}`}
            onClick={() => onConfirm?.()}
            disabled={busy}
          >
            {confirmLabel}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
