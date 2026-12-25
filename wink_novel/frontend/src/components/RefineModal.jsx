import { useEffect, useId, useRef } from 'react'

/** 页面内弹层，不依赖 window.prompt / confirm */
export default function RefineModal({
  open,
  title,
  children,
  footer,
  onClose,
  width = '420px',
}) {
  const titleId = useId()
  const panelRef = useRef(null)

  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') onCloseRef.current?.()
    }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const t = window.setTimeout(() => {
      const first = panelRef.current?.querySelector(
        'input:not([disabled]), textarea:not([disabled]), button:not([disabled])',
      )
      first?.focus()
    }, 0)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
      window.clearTimeout(t)
    }
    // 仅 open 切换时聚焦；勿依赖 onClose，否则父组件重渲染会反复抢焦点导致输入失焦
  }, [open])

  if (!open) return null

  return (
    <div className="refine-modal-backdrop" onClick={onClose} role="presentation">
      <div
        ref={panelRef}
        className="refine-modal"
        style={{ maxWidth: width }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="refine-modal-head">
          <h3 id={titleId} className="refine-modal-title">{title}</h3>
          <button type="button" className="refine-modal-close" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        <div className="refine-modal-body">{children}</div>
        {footer ? <div className="refine-modal-footer">{footer}</div> : null}
      </div>
    </div>
  )
}

export function RefineConfirmModal({
  open,
  title,
  message,
  confirmLabel = '确定',
  cancelLabel = '取消',
  danger = false,
  onConfirm,
  onClose,
}) {
  return (
    <RefineModal
      open={open}
      title={title}
      onClose={onClose}
      width="400px"
      footer={(
        <>
          <button type="button" className="btn-ghost" onClick={onClose}>{cancelLabel}</button>
          <button
            type="button"
            className={danger ? 'btn-small refine-modal-btn-danger' : 'btn-primary'}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </>
      )}
    >
      <p className="refine-modal-message">{message}</p>
    </RefineModal>
  )
}

export function RefineAlertModal({
  open,
  title = '提示',
  message,
  confirmLabel = '知道了',
  onClose,
}) {
  return (
    <RefineModal
      open={open}
      title={title}
      onClose={onClose}
      width="400px"
      footer={(
        <button type="button" className="btn-primary" onClick={onClose}>
          {confirmLabel}
        </button>
      )}
    >
      <p className="refine-modal-message">{message}</p>
    </RefineModal>
  )
}
