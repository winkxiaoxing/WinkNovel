import assert from 'node:assert/strict'
import test from 'node:test'

import { fetchSSE } from './sseClient.js'

const encoder = new TextEncoder()

function streamResponse(chunks, init = {}) {
  const body = new ReadableStream({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)))
      controller.close()
    },
  })
  return new Response(body, { status: 200, ...init })
}

async function withMockFetch(mock, callback) {
  const originalFetch = globalThis.fetch
  globalThis.fetch = mock
  try {
    await callback()
  } finally {
    globalThis.fetch = originalFetch
  }
}

test('returns a synchronous stop handle and waits for the final un-terminated event', async () => {
  await withMockFetch(
    async () => streamResponse(['data: {"type":"del', 'ta","delta":"完成"}']),
    async () => {
      const received = []
      let consumerFinished = false
      const stop = fetchSSE('/stream', {}, async (event) => {
        received.push(event)
        await Promise.resolve()
        consumerFinished = true
      })

      assert.equal(typeof stop, 'function')
      assert.ok(stop.promise instanceof Promise)
      assert.equal(consumerFinished, false)
      await stop.promise
      assert.equal(consumerFinished, true)
      assert.deepEqual(received, [{ type: 'delta', delta: '完成' }])
    },
  )
})

test('both the returned stop handle and an external signal cancel the real request', async () => {
  for (const cancelWithExternalSignal of [false, true]) {
    await withMockFetch(
      async (_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'))
        }, { once: true })
      }),
      async () => {
        const externalController = cancelWithExternalSignal ? new AbortController() : null
        const stop = fetchSSE('/stream', {}, () => {}, () => {}, externalController?.signal)
        if (externalController) externalController.abort()
        else stop()
        await stop.promise
      },
    )
  }
})

test('reports malformed final data once with an SSE parse error', async () => {
  await withMockFetch(
    async () => streamResponse(['data: {not-json}']),
    async () => {
      const errors = []
      const stop = fetchSSE('/stream', {}, () => {}, (error) => errors.push(error))
      await stop.promise

      assert.equal(errors.length, 1)
      assert.equal(errors[0].normalized.code, 'sse_parse_error')
    },
  )
})

test('dispatches backend error events without invoking the connection error callback twice', async () => {
  await withMockFetch(
    async () => streamResponse(['data: {"type":"error","message":"生成失败"}\n\n']),
    async () => {
      const events = []
      const errors = []
      const stop = fetchSSE('/stream', {}, (event) => events.push(event), (error) => errors.push(error))
      await stop.promise

      assert.equal(events.length, 1)
      assert.equal(events[0].type, 'error')
      assert.equal(errors.length, 0)
    },
  )
})
