import { useEffect, useRef } from 'react'
import { dismissAppNotice, showAppNotice } from '../../appNotice'

export function useAppNotice(message, {
  id,
  title = '操作未完成',
  tone = 'error',
  duration,
  actionLabel = '',
  onAction = null,
  diagnostics = '',
} = {}) {
  const generatedIdRef = useRef(id || `controlled-notice-${Math.random().toString(36).slice(2)}`)
  const onActionRef = useRef(onAction)
  const noticeId = id || generatedIdRef.current
  onActionRef.current = onAction

  useEffect(() => {
    const text = String(message || '').trim()
    if (!text) {
      dismissAppNotice(noticeId)
      return undefined
    }
    showAppNotice({
      id: noticeId,
      title,
      message: text,
      tone,
      duration,
      actionLabel,
      onAction: actionLabel ? () => onActionRef.current?.() : null,
      diagnostics,
    })
    return () => dismissAppNotice(noticeId)
  }, [actionLabel, diagnostics, duration, message, noticeId, title, tone])
}
