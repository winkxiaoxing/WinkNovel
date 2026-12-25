import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveErrorNoticeAction } from './appNotice.js'

test('maps model configuration recovery to an actionable notice', () => {
  const action = resolveErrorNoticeAction('open_ai_config')
  assert.equal(action.actionLabel, '打开 AI 配置')
  assert.equal(typeof action.onAction, 'function')
})

test('does not invent an action for errors that need caller context', () => {
  const action = resolveErrorNoticeAction('retry')
  assert.equal(action.actionLabel, '')
  assert.equal(action.onAction, null)
})
