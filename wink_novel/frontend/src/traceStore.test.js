import assert from 'node:assert/strict'
import test from 'node:test'

import {
  clearTraces,
  getTracesSnapshot,
  traceStart,
  traceSuccess,
} from './traceStore.js'

test('large trace payloads are copied with a bounded budget', () => {
  clearTraces()
  const id = traceStart({ method: 'GET', url: '/large-response' })

  traceSuccess(id, {
    response: {
      payload: '界'.repeat(300_000),
      rows: Array.from({ length: 200 }, (_, index) => ({ index })),
    },
  })

  const [trace] = getTracesSnapshot()
  const encoded = JSON.stringify(trace.response)
  assert.equal(trace.id, id)
  assert.equal(trace.response._traceTruncated, true)
  assert.ok(encoded.length < 40 * 1024)
  assert.equal(trace.response.payload.truncated, true)
  clearTraces()
})

test('trace history remains capped at one hundred records', () => {
  clearTraces()
  for (let index = 0; index < 130; index += 1) {
    traceStart({ method: 'GET', url: `/request/${index}` })
  }

  assert.equal(getTracesSnapshot().length, 100)
  clearTraces()
})

test('wide trace objects only read the bounded property preview', () => {
  clearTraces()
  let reads = 0
  const wide = {}
  for (let index = 0; index < 500; index += 1) {
    Object.defineProperty(wide, `field_${index}`, {
      enumerable: true,
      get() {
        reads += 1
        return index
      },
    })
  }
  const id = traceStart({ method: 'GET', url: '/wide-response' })
  traceSuccess(id, { response: wide })

  const [trace] = getTracesSnapshot()
  assert.equal(trace.response._traceTruncated, true)
  assert.equal(reads, 50)
  clearTraces()
})
