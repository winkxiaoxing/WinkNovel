import assert from 'node:assert/strict'
import test from 'node:test'

import { dispatchSSEEvent } from './sseDispatch.js'

test('waits for asynchronous SSE consumers before completing', async () => {
  let completed = false
  const pending = dispatchSSEEvent(async () => {
    await Promise.resolve()
    completed = true
  }, { type: 'done' })

  assert.equal(completed, false)
  await pending
  assert.equal(completed, true)
})

test('propagates asynchronous SSE consumer failures', async () => {
  await assert.rejects(
    dispatchSSEEvent(async () => {
      throw new Error('consumer failed')
    }, { type: 'done' }),
    /consumer failed/,
  )
})
