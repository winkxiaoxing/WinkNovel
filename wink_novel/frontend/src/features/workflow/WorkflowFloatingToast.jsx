import { useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'

function inferTone(message) {
  const text = String(message || '')
  if (!text) return 'default'
  if (text.startsWith('✗') || /失败|错误|无效|未通过/.test(text)) return 'error'
  if (/已|成功|完成|下载|复制|导入|导出|粘贴|删除/.test(text)) return 'success'
  return 'default'
}

export default function WorkflowFloatingToast({ message, onClear, duration = 4500, tone, elevated = false }) {
  const resolvedTone = tone || inferTone(message)

  useEffect(() => {
    if (!message) return undefined
    const t = setTimeout(() => onClear?.(), duration)
    return () => clearTimeout(t)
  }, [message, duration, onClear])

  const className = useMemo(() => {
    const parts = ['wf-floating-toast']
    if (resolvedTone === 'error') parts.push('wf-floating-toast--error')
    if (resolvedTone === 'success') parts.push('wf-floating-toast--success')
    if (elevated) parts.push('wf-floating-toast--elevated')
    return parts.join(' ')
  }, [resolvedTone, elevated])

  if (!message) return null

  const liveRole = resolvedTone === 'error' ? 'alert' : 'status'
  const liveMode = resolvedTone === 'error' ? 'assertive' : 'polite'

  return createPortal(
    <div className={className} role={liveRole} aria-live={liveMode}>
      {message}
    </div>,
    document.body,
  )
}
