import test from 'node:test'
import assert from 'node:assert/strict'

import {
  accessiblePetAnnouncement,
  choosePetAsset,
  mergePetSnapshot,
  normalizeDesktopPetSnapshot,
  shouldAutonomousWalk,
  stateFromTask,
} from './petRuntime.js'

test('maps active workflow stages to simplified pet states', () => {
  assert.equal(stateFromTask({ running: true, current_step: 'writer' }), 'busy')
  assert.equal(stateFromTask({ running: true, current_step: 'logic_check' }), 'busy')
  assert.equal(stateFromTask({ last_error: 'timeout' }), 'error')
  assert.equal(stateFromTask({ status: 'completed' }), 'done')
  assert.equal(stateFromTask({}), 'idle')
})

test('normalizes progress and strips noisy whitespace', () => {
  const snapshot = normalizeDesktopPetSnapshot({
    revision: 8,
    active_task: {
      running: true,
      current_step: 'write',
      stage_message: ' 正在\n生成   正文 ',
      progress: { done: 3, total: 8 },
    },
  })
  assert.equal(snapshot.task.state, 'busy')
  assert.equal(snapshot.task.message, '正在 生成 正文')
  assert.equal(snapshot.task.progress.percent, 38)
})

test('rejects snapshots older than the rendered revision', () => {
  const previous = normalizeDesktopPetSnapshot({ boot_id: 'boot-a', revision: 9, active_task: { status: 'completed' } })
  const next = mergePetSnapshot(previous, { boot_id: 'boot-a', revision: 7, active_task: { running: true } })
  assert.equal(next, previous)
})

test('accepts a lower revision after an authoritative backend restart', () => {
  const previous = normalizeDesktopPetSnapshot({ boot_id: 'boot-a', revision: 900, active_task: { status: 'completed' } })
  const next = mergePetSnapshot(previous, { boot_id: 'boot-b', revision: 3, active_task: { running: true } })
  assert.equal(next.bootId, 'boot-b')
  assert.equal(next.revision, 3)
  assert.equal(next.task.running, true)
})

test('only walks while healthy and idle', () => {
  const idle = normalizeDesktopPetSnapshot({ active_task: {} })
  const busy = normalizeDesktopPetSnapshot({ active_task: { running: true, current_step: 'write' } })
  assert.equal(shouldAutonomousWalk(idle), true)
  assert.equal(shouldAutonomousWalk(busy), false)
  assert.equal(shouldAutonomousWalk({ ...idle, connection: 'offline' }), false)
})

test('builds a concise accessible live announcement', () => {
  const snapshot = normalizeDesktopPetSnapshot({
    active_task: {
      status: 'completed',
      task_name: '第 12 章生成',
      stage_message: '内容已保存',
      progress: { done: 4, total: 4 },
    },
  })
  assert.match(accessiblePetAnnouncement(snapshot), /已完成.*第 12 章生成/)
})

test('selects walk strip and falls back legacy busy assets', () => {
  const asset = choosePetAsset({
    images: { idle: 'idle.png', thinking: 'think.png' },
    animations: { idle: { file: 'idle-strip.png' }, walk: { file: 'walk-strip.png' } },
  }, 'walk')
  assert.equal(asset.animation.file, 'walk-strip.png')

  const busy = choosePetAsset({
    images: { thinking: 'think.png' },
    animations: {},
  }, 'busy')
  assert.equal(busy.image, 'think.png')
})
