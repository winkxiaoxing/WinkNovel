import assert from 'node:assert/strict'
import test from 'node:test'

import { findLatestGenerationError } from './generationLogError.js'

test('returns the concrete generation error instead of the later batch summary', () => {
  const message = findLatestGenerationError([
    { type: 'error', step: 'write', message: 'API 额度不足' },
    { type: 'error', step: 'batch_abort', message: '批量任务已中止' },
  ])

  assert.equal(message, 'API 额度不足')
})

test('does not turn a user cancellation into an error notice', () => {
  const message = findLatestGenerationError([
    { type: 'error', step: 'cancel', message: '用户已停止' },
    { type: 'error', step: 'batch_abort', message: '批量任务已中止' },
  ])

  assert.equal(message, '')
})

test('uses the latest concrete error in the increment', () => {
  const message = findLatestGenerationError([
    { type: 'progress', step: 'write', message: '正在写作' },
    { type: 'error', step: 'write', message: '第一次失败' },
    { type: 'error', step: 'state_update', message: '最终失败原因' },
  ])

  assert.equal(message, '最终失败原因')
})
