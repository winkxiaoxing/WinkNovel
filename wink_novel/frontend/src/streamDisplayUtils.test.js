import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveWorkspaceStreamDisplay } from './streamDisplayUtils.js'

test('keeps a stable placeholder while structured stream fields are incomplete', () => {
  assert.equal(
    resolveWorkspaceStreamDisplay({
      streamText: '{"status":"running"',
      running: true,
    }),
    '…',
  )
})

test('shows extracted structured stream content as soon as it is available', () => {
  assert.equal(
    resolveWorkspaceStreamDisplay({
      streamText: '{"message":"正在生成正文',
      running: true,
    }),
    '正在生成正文',
  )
})
