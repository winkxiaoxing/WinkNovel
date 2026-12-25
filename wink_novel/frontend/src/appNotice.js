import { normalizeApiError } from './features/workflow/workflowApiError.js'

export const APP_NOTICE_EVENT = 'wink-novel:app-notice'
export const APP_NAVIGATE_EVENT = 'wink-novel:navigate'

let noticeSequence = 0

function dispatch(detail) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(APP_NOTICE_EVENT, { detail }))
}

export function showAppNotice({
  id = '',
  message = '',
  title = '',
  tone = 'info',
  duration,
  actionLabel = '',
  onAction = null,
  diagnostics = '',
} = {}) {
  const text = String(message || '').trim()
  if (!text) return ''
  const noticeId = String(id || `notice-${Date.now()}-${noticeSequence += 1}`)
  const resolvedActionLabel = String(actionLabel || '').trim()
  const resolvedDiagnostics = String(diagnostics || '').trim()
  const defaultDuration = tone === 'error'
    ? (resolvedActionLabel || resolvedDiagnostics ? 0 : 7000)
    : tone === 'warning' ? 4000 : 3200
  dispatch({
    type: 'show',
    notice: {
      id: noticeId,
      message: text,
      title: String(title || '').trim(),
      tone,
      duration: duration ?? defaultDuration,
      actionLabel: resolvedActionLabel,
      onAction: typeof onAction === 'function' ? onAction : null,
      diagnostics: resolvedDiagnostics,
    },
  })
  return noticeId
}

export function dismissAppNotice(id) {
  if (!id) return
  dispatch({ type: 'dismiss', id: String(id) })
}

function navigateTo(view) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(APP_NAVIGATE_EVENT, { detail: { view } }))
}

export function resolveErrorNoticeAction(userAction = '') {
  if (userAction === 'open_ai_config') {
    return { actionLabel: '打开 AI 配置', onAction: () => navigateTo('ai_config') }
  }
  if (userAction === 'view_run_history') {
    return { actionLabel: '查看请求记录', onAction: () => navigateTo('trace') }
  }
  return { actionLabel: '', onAction: null }
}

export function showAppError(error, fallback = '操作失败，请稍后重试', options = {}) {
  const normalized = typeof error === 'string'
    ? { message: error, actionMessage: '', diagnostics: '' }
    : normalizeApiError(error)
  const message = normalized.code === 'unknown' ? fallback : (normalized.message || fallback)
  const actionMessage = normalized.actionMessage || ''
  const combined = actionMessage && !message.includes(actionMessage)
    ? `${message}。${actionMessage}`
    : message
  const inferredAction = options.actionLabel || options.onAction
    ? {}
    : resolveErrorNoticeAction(normalized.userAction)
  return showAppNotice({
    tone: 'error',
    title: options.title || '操作未完成',
    message: combined,
    diagnostics: normalized.diagnostics || '',
    ...inferredAction,
    ...options,
  })
}

export function showAppWarning(message, options = {}) {
  return showAppNotice({
    tone: 'warning',
    title: options.title || '请注意',
    message,
    ...options,
  })
}
