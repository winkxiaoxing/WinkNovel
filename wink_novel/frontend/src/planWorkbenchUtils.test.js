import assert from 'node:assert/strict'
import test from 'node:test'

import {
  chapterPlanUiStatus,
  createKeyedSerialQueue,
  hasPendingPlanDrafts,
  planDraftBackupKey,
} from './planWorkbenchUtils.js'

test('chapter plan UI distinguishes partial plans from empty plans', () => {
  assert.deepEqual(chapterPlanUiStatus({}, false), {
    kind: 'empty',
    label: '未规划',
    hasAnyPlan: false,
  })
  assert.deepEqual(chapterPlanUiStatus({ 章末钩子: '门外有人' }, false), {
    kind: 'partial',
    label: '规划未完整',
    hasAnyPlan: true,
  })
  assert.equal(chapterPlanUiStatus({ 本章剧情: '冲突推进' }, false).kind, 'planned')
  assert.equal(chapterPlanUiStatus({}, true).kind, 'written')
})

test('volume mutations with the same key execute serially and survive a rejection', async () => {
  const queue = createKeyedSerialQueue()
  const events = []
  let releaseFirst
  const firstGate = new Promise((resolve) => { releaseFirst = resolve })

  const first = queue.enqueue('卷一', async () => {
    events.push('first:start')
    await firstGate
    events.push('first:end')
    throw new Error('expected')
  })
  const second = queue.enqueue('卷一', async () => {
    events.push('second:start')
    events.push('second:end')
  })

  await new Promise((resolve) => { setTimeout(resolve, 0) })
  assert.deepEqual(events, ['first:start'])
  assert.equal(queue.has('卷一'), true)
  releaseFirst()
  await assert.rejects(first, /expected/)
  await second
  assert.deepEqual(events, ['first:start', 'first:end', 'second:start', 'second:end'])
  assert.equal(queue.has('卷一'), false)
})

test('different volume keys do not block each other', async () => {
  const queue = createKeyedSerialQueue()
  const events = []
  let release
  const gate = new Promise((resolve) => { release = resolve })

  const first = queue.enqueue('卷一', async () => {
    events.push('one')
    await gate
  })
  const second = queue.enqueue('卷二', async () => {
    events.push('two')
  })
  await second
  assert.deepEqual(events, ['one', 'two'])
  release()
  await first
})

test('draft backup helpers only mark dirty snapshots', () => {
  assert.equal(hasPendingPlanDrafts({}), false)
  assert.equal(hasPendingPlanDrafts({ blockDirty: true }), true)
  assert.equal(planDraftBackupKey(' 文道天书 '), 'planWorkbench:pendingDraft:v1:文道天书')
  assert.equal(planDraftBackupKey(''), '')
})
