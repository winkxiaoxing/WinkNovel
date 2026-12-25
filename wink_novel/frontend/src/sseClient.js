import { normalizeApiError } from './features/workflow/workflowApiError.js'
import { dispatchSSEEvent } from './sseDispatch.js'
import { traceError, traceStart, traceSuccess, traceUpdate } from './traceStore.js'

function nowMs() {
  return (typeof performance !== 'undefined' && performance.now)
    ? performance.now()
    : Date.now()
}

function makeParseError(parseError, httpStatus) {
  const error = new Error('流式响应格式异常，当前输入仍保留，请重新发起本次操作')
  error.normalized = {
    ok: false,
    code: 'sse_parse_error',
    message: error.message,
    userAction: 'retry',
    actionMessage: '',
    retryable: true,
    httpStatus,
    raw: parseError,
  }
  return error
}

function makeEventError(event) {
  const error = new Error(String(event.message || event.error || '流式任务失败'))
  error.event = event
  error.normalized = normalizeApiError({
    message: error.message,
    response: {
      data: {
        detail: {
          code: event.code || 'sse_error',
          message: error.message,
          retryable: event.can_retry ?? event.retryable,
          user_action: event.user_action,
          action_message: event.action_message || event.next_action,
          request_id: event.request_id || event.trace_id,
        },
      },
    },
  })
  return error
}

/**
 * 发起 SSE POST 请求。
 *
 * 返回值始终是可立即调用的停止函数；stop.promise 会在流和异步事件消费均结束后完成。
 * 外部 signal 只作为附加取消来源，不会改变返回契约。
 */
export function fetchSSE(url, body, onMessage, onError, externalSignal) {
  const controller = new AbortController()
  let detachExternalAbort = null

  if (externalSignal) {
    const forwardAbort = () => controller.abort(externalSignal.reason)
    if (externalSignal.aborted) {
      forwardAbort()
    } else {
      externalSignal.addEventListener('abort', forwardAbort, { once: true })
      detachExternalAbort = () => externalSignal.removeEventListener('abort', forwardAbort)
    }
  }

  const traceId = traceStart({
    kind: 'fetchSSE',
    method: 'POST',
    url,
    baseURL: '',
    params: null,
    data: body,
  })
  const startedAt = nowMs()
  let messageCount = 0
  let lastEvent = null
  let lastSeq = 0
  const ring = []

  const run = (async () => {
    let responseStatus = null
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      responseStatus = resp.status
      traceUpdate(traceId, { httpStatus: resp.status })
      if (!resp.ok) {
        let detail = `HTTP ${resp.status}`
        let responseData = { detail }
        try {
          const errText = await resp.text()
          if (errText) {
            try {
              const parsed = JSON.parse(errText)
              responseData = parsed && typeof parsed === 'object' ? parsed : { detail: parsed }
              const picked = parsed?.detail ?? parsed?.message ?? parsed
              detail = typeof picked === 'string' ? picked : (picked?.message || errText)
            } catch {
              detail = errText
              responseData = { detail }
            }
          }
        } catch { /* ignore unreadable error body */ }
        const error = new Error(String(detail || `HTTP ${resp.status}`))
        error.normalized = normalizeApiError({
          response: { status: resp.status, data: responseData, headers: resp.headers },
          message: error.message,
        })
        throw error
      }
      if (!resp.body) {
        const error = new Error('服务未返回可读取的流式内容，请稍后重试')
        error.normalized = normalizeApiError(error)
        throw error
      }

      const processLine = async (rawLine) => {
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
        if (!line.startsWith('data:')) return
        const rawData = line.slice(5).replace(/^ /, '')
        let event
        try {
          event = JSON.parse(rawData)
        } catch (parseError) {
          console.warn('[SSE] JSON parse failed:', line.slice(0, 120))
          throw makeParseError(parseError, resp.status)
        }

        messageCount += 1
        if (event?.seq != null) lastSeq = Number(event.seq) || lastSeq
        if (event?.type === 'heartbeat') return
        lastEvent = event
        ring.push(event)
        if (ring.length > 6) ring.shift()

        await dispatchSSEEvent(onMessage, event)
        if (event?.type === 'error') throw makeEventError(event)
      }

      const reader = resp.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) {
          buffer += decoder.decode()
          break
        }
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) await processLine(line)
      }
      if (buffer) await processLine(buffer)

      traceSuccess(traceId, {
        httpStatus: resp.status,
        durationMs: Math.max(0, nowMs() - startedAt),
        response: { messageCount, lastEvent, lastSeq, tailEvents: ring },
        meta: { messageCount },
      })
    } catch (error) {
      if (error?.name === 'AbortError') {
        traceError(traceId, {
          httpStatus: responseStatus,
          durationMs: Math.max(0, nowMs() - startedAt),
          error: 'SSE request aborted',
          response: { lastSeq, lastEvent },
          meta: { messageCount, aborted: true },
        })
        return
      }
      traceError(traceId, {
        httpStatus: responseStatus,
        durationMs: Math.max(0, nowMs() - startedAt),
        error: error?.message || String(error),
        response: { lastSeq, lastEvent },
        meta: { messageCount },
      })
      if (!error.normalized) error.normalized = normalizeApiError(error)
      // SSE error 事件已经交给 onMessage；避免同一错误被追加两次。
      if (!error?.event && typeof onError === 'function') {
        try {
          await onError(error)
        } catch (callbackError) {
          console.error('[SSE] error callback failed:', callbackError)
        }
      }
    } finally {
      detachExternalAbort?.()
    }
  })()

  const stop = () => controller.abort()
  stop.promise = run
  return stop
}
