/**
 * 工作流 API 错误归一化 — 兼容 FastAPI 字符串 detail / 结构化 detail / 网络错误
 */

const ERROR_COPY = {
  NETWORK: '网络连接失败，请检查网络后重试',
  TIMEOUT: '请求超时。当前修改仍保留；若正在生成内容，任务可能仍在后台执行',
  ABORT: '操作已取消',
  UNKNOWN: '操作失败，请稍后重试',
}

const FIELD_LABELS = {
  body: '请求内容',
  query: '查询参数',
  path: '路径参数',
  novel_name: '小说名称',
  project_name: '项目名称',
  chapter_number: '章节号',
  chapter_num: '章节号',
  draft_id: '草案',
  template_id: '模板',
  message: '消息内容',
  name: '名称',
  title: '标题',
  status: '状态',
}

function formatValidationField(item) {
  const loc = Array.isArray(item?.loc) ? item.loc : []
  const rawField = String(loc[loc.length - 1] || '').trim()
  const field = FIELD_LABELS[rawField] || rawField || '输入内容'
  const rawMessage = String(item?.msg || item?.message || '格式不正确').trim()
  const lowerMessage = rawMessage.toLowerCase()
  let message = rawMessage
  if (rawMessage === 'Field required') message = '不能为空'
  else if (lowerMessage.includes('valid integer')) message = '必须为整数'
  else if (lowerMessage.includes('valid number') || lowerMessage.includes('valid float')) message = '必须为数字'
  else if (lowerMessage.includes('valid string')) message = '必须为文本'
  else if (lowerMessage.includes('valid list') || lowerMessage.includes('valid array')) message = '必须为列表'
  else if (lowerMessage.includes('valid dictionary') || lowerMessage.includes('valid object')) message = '格式不正确'
  return `${field}：${message}`
}

function pickDetailObject(detail) {
  if (!detail) return null
  if (typeof detail === 'string') return { message: detail }
  if (Array.isArray(detail)) {
    const messages = detail
      .slice(0, 4)
      .map((item) => (
        item && typeof item === 'object'
          ? formatValidationField(item)
          : String(item || '').trim()
      ))
      .filter(Boolean)
    return {
      code: 'validation_error',
      message: messages.length ? `请检查输入内容：${messages.join('；')}` : '请检查输入内容',
      fields: detail,
    }
  }
  if (typeof detail === 'object') {
    const rawAction = detail.user_action || detail.userAction || ''
    const actionIsCode = /^[a-z][a-z0-9_]*$/i.test(String(rawAction || ''))
    return {
      code: detail.code || detail.error || '',
      message: detail.message || detail.msg || detail.detail || '',
      userAction: actionIsCode ? rawAction : '',
      actionMessage: detail.next_action || detail.recovery || detail.action_message
        || (!actionIsCode ? rawAction : ''),
      retryable: detail.retryable,
      fields: detail.fields,
      traceId: detail.trace_id || detail.traceId || detail.request_id || detail.requestId,
      serverRevision: detail.server_revision ?? detail.serverRevision,
      saved: detail.saved || '',
    }
  }
  return { message: String(detail) }
}

/** @param {unknown} error */
export function normalizeApiError(error) {
  if (error?.normalized?.ok === false) return error.normalized

  if (!error) {
    return {
      ok: false,
      code: 'unknown',
      message: ERROR_COPY.UNKNOWN,
      userAction: '',
      retryable: false,
      httpStatus: null,
      raw: null,
    }
  }

  if (error?.name === 'AbortError' || error?.code === 'ERR_CANCELED') {
    return {
      ok: false,
      code: 'aborted',
      message: ERROR_COPY.ABORT,
      userAction: '',
      retryable: false,
      httpStatus: null,
      raw: error,
    }
  }

  if (error?.code === 'ECONNABORTED' || /timeout/i.test(String(error?.message || ''))) {
    return {
      ok: false,
      code: 'timeout',
      message: ERROR_COPY.TIMEOUT,
      userAction: 'view_run_history',
      retryable: true,
      httpStatus: null,
      raw: error,
    }
  }

  if (!error?.response && error?.request) {
    return {
      ok: false,
      code: 'network',
      message: ERROR_COPY.NETWORK,
      userAction: 'retry',
      retryable: true,
      httpStatus: null,
      raw: error,
    }
  }

  const status = error?.response?.status ?? null
  const body = error?.response?.data
  const legacyDetail = pickDetailObject(body?.detail ?? body?.message ?? body)
  const envelopeDetail = pickDetailObject(body?.error)
  const detail = envelopeDetail
    ? {
        ...(legacyDetail || {}),
        ...envelopeDetail,
        message: envelopeDetail.message || legacyDetail?.message || '',
      }
    : legacyDetail
  const responseTraceId = error?.response?.headers?.['x-request-id']
    || error?.response?.headers?.get?.('x-request-id')
    || ''
  const statusMessage = status === 404
    ? '请求的内容不存在或已被删除'
    : status === 409
      ? '当前内容已发生变化，请重新读取后再操作'
      : status === 429
        ? '请求过于频繁，请稍后重试'
        : status >= 500
          ? '服务暂时无法完成操作，请稍后重试'
          : ERROR_COPY.UNKNOWN
  const message = String(detail?.message || (error?.response ? statusMessage : error?.message) || ERROR_COPY.UNKNOWN).trim()
  const code = detail?.code || (
    status === 422 ? 'validation_error'
      : status === 409 ? 'conflict'
        : status === 404 ? 'not_found'
          : status === 429 ? 'rate_limited'
            : status >= 500 ? 'server_error'
              : 'api_error'
  )
  const diagnostics = [
    `code: ${code}`,
    status != null ? `http: ${status}` : null,
    (detail?.traceId || responseTraceId) ? `trace_id: ${detail?.traceId || responseTraceId}` : null,
  ].filter(Boolean).join('\n')

  return {
    ok: false,
    code,
    message,
    userAction: detail?.userAction || (status >= 500 ? 'retry' : ''),
    actionMessage: detail?.actionMessage || '',
    retryable: detail?.retryable ?? (status == null || status >= 500 || status === 429),
    httpStatus: status,
    fields: detail?.fields,
    traceId: detail?.traceId || responseTraceId,
    serverRevision: detail?.serverRevision,
    saved: detail?.saved,
    diagnostics,
    raw: error,
  }
}

/** @param {unknown} error */
export function formatApiErrorMessage(error, fallback = ERROR_COPY.UNKNOWN) {
  const n = normalizeApiError(error)
  if (n.code === 'unknown' && n.message === ERROR_COPY.UNKNOWN) return fallback
  return n.message || fallback
}

/** @param {unknown} error */
export function copyErrorDiagnostics(error) {
  const n = normalizeApiError(error)
  const lines = [n.diagnostics, `message: ${n.message}`].filter(Boolean)
  return lines.join('\n')
}

/** @param {{ events?: Array<{ type?: string, message?: string, error?: string, workflow_node?: string }> }} runState @param {Record<string, { label?: string }>} nodeTypes */
export function summarizeWorkflowRunError(runState, nodeTypes = {}) {
  const events = runState?.events || []
  const errorEv = [...events].reverse().find((e) => e?.type === 'error')
  const nodeId = runState?.errorNodeId || errorEv?.workflow_node || ''
  const nodeLabel = nodeTypes[nodeId]?.label
    || events.find((e) => e.workflow_node === nodeId && e.label)?.label
    || nodeId
    || '未知节点'
  const summary = String(errorEv?.message || errorEv?.error || '').trim()
  return { nodeId, nodeLabel, summary }
}
