import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeApiError } from './workflowApiError.js'

test('normalizes string detail without exposing Axios fallback text', () => {
  const result = normalizeApiError({
    message: 'Request failed with status code 400',
    response: { status: 400, data: { detail: '章节号必须为正整数' } },
  })
  assert.equal(result.message, '章节号必须为正整数')
  assert.equal(result.httpStatus, 400)
})

test('keeps structured recovery guidance and request id', () => {
  const result = normalizeApiError({
    response: {
      status: 409,
      headers: { 'x-request-id': 'req-123' },
      data: {
        detail: {
          code: 'WORKFLOW_RUN_STALE',
          message: '该断点已过期',
          next_action: '请查看最新运行记录',
          retryable: false,
        },
      },
    },
  })
  assert.equal(result.code, 'WORKFLOW_RUN_STALE')
  assert.equal(result.actionMessage, '请查看最新运行记录')
  assert.equal(result.traceId, 'req-123')
  assert.equal(result.retryable, false)
})

test('prefers the stable top-level error envelope while keeping legacy detail compatible', () => {
  const result = normalizeApiError({
    response: {
      status: 400,
      data: {
        detail: '正文写作 Agent 调用未启动',
        error: {
          code: 'model_unavailable',
          message: '绑定模型当前不可用',
          user_action: 'open_ai_config',
          retryable: false,
          request_id: 'req-envelope',
        },
      },
    },
  })
  assert.equal(result.code, 'model_unavailable')
  assert.equal(result.message, '绑定模型当前不可用')
  assert.equal(result.userAction, 'open_ai_config')
  assert.equal(result.traceId, 'req-envelope')
  assert.equal(result.retryable, false)
})

test('formats FastAPI validation fields for users', () => {
  const result = normalizeApiError({
    response: {
      status: 422,
      data: {
        detail: [
          { loc: ['body', 'chapter_number'], msg: 'Field required' },
          { loc: ['body', 'title'], msg: 'Field required' },
          { loc: ['body', 'chapter_num'], msg: 'Input should be a valid integer' },
        ],
      },
    },
  })
  assert.equal(result.code, 'validation_error')
  assert.match(result.message, /章节号：不能为空/)
  assert.match(result.message, /标题：不能为空/)
  assert.match(result.message, /章节号：必须为整数/)
})

test('distinguishes throttling from generic API errors', () => {
  const result = normalizeApiError({
    response: { status: 429, data: {} },
  })
  assert.equal(result.code, 'rate_limited')
  assert.equal(result.retryable, true)
  assert.match(result.message, /请求过于频繁/)
})

test('reuses normalized SSE metadata', () => {
  const normalized = {
    ok: false,
    code: 'sse_parse_error',
    message: '流式响应格式异常',
    retryable: true,
  }
  assert.equal(normalizeApiError({ normalized }), normalized)
})

test('keeps structured SSE recovery action and request id', () => {
  const result = normalizeApiError({
    response: {
      data: {
        detail: {
          code: 'operation_busy',
          message: '已有生成任务在执行，请稍后再试',
          retryable: true,
          user_action: 'retry',
          action_message: '请等待当前任务结束',
          request_id: 'sse-123',
        },
      },
    },
  })
  assert.equal(result.code, 'operation_busy')
  assert.equal(result.retryable, true)
  assert.equal(result.userAction, 'retry')
  assert.equal(result.actionMessage, '请等待当前任务结束')
  assert.equal(result.traceId, 'sse-123')
})
