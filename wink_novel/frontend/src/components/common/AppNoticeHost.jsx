import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { APP_NOTICE_EVENT } from '../../appNotice'

const MAX_NOTICES = 4

function noticeSignature(notice) {
  return [
    String(notice?.tone || 'info'),
    String(notice?.title || '').trim(),
    String(notice?.message || '').trim(),
  ].join('\n')
}

function NoticeCard({ notice, onDismiss }) {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [copyState, setCopyState] = useState('')

  useEffect(() => {
    setDetailsOpen(false)
    setCopyState('')
  }, [notice.id, notice.diagnostics])

  useEffect(() => {
    const duration = Number(notice.duration)
    if (!Number.isFinite(duration) || duration <= 0) return undefined
    const timer = window.setTimeout(() => onDismiss(notice.id), duration)
    return () => window.clearTimeout(timer)
  }, [notice.id, notice.duration, onDismiss])

  const role = notice.tone === 'error' ? 'alert' : 'status'
  return (
    <section
      className={`app-notice app-notice--${notice.tone || 'info'}`}
      role={role}
      aria-live={notice.tone === 'error' ? 'assertive' : 'polite'}
    >
      <div className="app-notice__body">
        {notice.title && <strong className="app-notice__title">{notice.title}</strong>}
        <p className="app-notice__message">{notice.message}</p>
        <div className="app-notice__actions">
          {notice.actionLabel && notice.onAction && (
            <button
              type="button"
              className="app-notice__action"
              onClick={() => {
                notice.onAction()
                onDismiss(notice.id)
              }}
            >
              {notice.actionLabel}
            </button>
          )}
          {notice.diagnostics && (
            <>
              <button
                type="button"
                className="app-notice__detail-toggle"
                onClick={() => setDetailsOpen((value) => !value)}
                aria-expanded={detailsOpen}
              >
                {detailsOpen ? '收起诊断信息' : '查看诊断信息'}
              </button>
              <button
                type="button"
                className="app-notice__copy"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(notice.diagnostics)
                    setCopyState('已复制')
                  } catch {
                    setCopyState('复制失败')
                  }
                }}
              >
                {copyState || '复制诊断信息'}
              </button>
            </>
          )}
        </div>
        {detailsOpen && notice.diagnostics && (
          <pre className="app-notice__diagnostics">{notice.diagnostics}</pre>
        )}
      </div>
      <button
        type="button"
        className="app-notice__close"
        aria-label="关闭提示"
        onClick={() => onDismiss(notice.id)}
      >
        ×
      </button>
    </section>
  )
}

export function AppNoticeHost() {
  const [notices, setNotices] = useState([])

  const dismiss = useCallback((id) => {
    setNotices((current) => current.filter((item) => item.id !== id))
  }, [])

  useEffect(() => {
    const handler = (event) => {
      const detail = event.detail || {}
      if (detail.type === 'dismiss') {
        dismiss(detail.id)
        return
      }
      if (detail.type !== 'show' || !detail.notice?.message) return
      setNotices((current) => {
        const signature = noticeSignature(detail.notice)
        const duplicate = current.find((item) => (
          item.id !== detail.notice.id && noticeSignature(item) === signature
        ))
        if (duplicate) return current
        const withoutSameId = current.filter((item) => item.id !== detail.notice.id)
        return [...withoutSameId, detail.notice].slice(-MAX_NOTICES)
      })
    }
    window.addEventListener(APP_NOTICE_EVENT, handler)
    return () => window.removeEventListener(APP_NOTICE_EVENT, handler)
  }, [dismiss])

  if (!notices.length) return null
  return createPortal(
    <div className="app-notice-stack" aria-label="系统提示">
      {notices.map((notice) => (
        <NoticeCard key={notice.id} notice={notice} onDismiss={dismiss} />
      ))}
    </div>,
    document.body,
  )
}

export default AppNoticeHost
