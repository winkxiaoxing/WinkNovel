import assert from 'node:assert/strict'
import test from 'node:test'

import {
  cleanSessionTitle,
  groupExecutionLogs,
  isRunOpener,
  isSessionStart,
  summarizeExecutionLogs,
} from './executionLogsUtils.js'

test('groups sessions by chapter start and keeps unique ids on same-ts retries', () => {
  const logs = [
    { type: 'progress', step: 'start', ts: '2026-05-09T18:30:06', message: '── 开始生成第4章 ──' },
    { type: 'progress', step: 'write', ts: '2026-05-09T18:30:07', message: '正在写作' },
    { type: 'step_done', step: 'write', ts: '2026-05-09T18:35:00', message: '写作完成' },
    { type: 'done', step: 'chapter', ts: '2026-05-09T18:41:05', message: '第4章生成完成', chapter_number: 4 },
    { type: 'progress', step: 'start', ts: '2026-05-09T19:00:00', message: '── 开始生成第5章 ──' },
    { type: 'error', step: 'write', ts: '2026-05-09T19:00:10', message: 'fail' },
    { type: 'progress', step: 'start', ts: '2026-05-09T19:00:00', message: '── 开始生成第5章 ──' },
    { type: 'progress', step: 'write', ts: '2026-05-09T19:00:01', message: 'writing' },
  ]

  const sessions = groupExecutionLogs(logs)
  assert.equal(sessions.length, 3)
  const ids = sessions.map((s) => s.id)
  assert.equal(new Set(ids).size, 3)
  assert.equal(sessions[0].status, 'success')
  assert.equal(sessions[0].chapterNumber, 4)
  assert.equal(sessions[1].status, 'error')
  assert.equal(sessions[2].status, 'idle')
  assert.ok(sessions[0].steps.some((s) => s.key === 'write' && s.status === 'done'))
})

test('keeps batch start, chapter work, and batch done in one run card', () => {
  const logs = [
    { type: 'progress', step: 'batch_start', ts: '16:04:47', message: '── 后台批量任务启动：第44章至第44章 ──' },
    { type: 'progress', step: 'start', ts: '16:04:47', message: '── 开始生成第44章（传统模式，不走工作流）──' },
    { type: 'progress', step: 'write', ts: '16:04:48', message: '正在写作第44章正文...' },
    { type: 'step_done', step: 'write', ts: '16:05:13', message: '第44章正文写作完成' },
    { type: 'progress', step: 'state_update', ts: '16:05:13', message: '正在更新世界状态...' },
    { type: 'step_done', step: 'state_update', ts: '16:05:29', message: '世界状态更新完成' },
    { type: 'step_done', step: 'snapshot', ts: '16:05:29', message: '未到快照间隔，已跳过' },
    { type: 'done', step: 'chapter', ts: '16:05:30', message: '第44章生成完成', chapter_number: 44 },
    { type: 'progress', step: 'batch_done', ts: '16:05:30', message: '── 后台批量任务结束：第44章至第44章 ──' },
  ]

  const sessions = groupExecutionLogs(logs)
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].status, 'success')
  assert.equal(sessions[0].title, '第44章生成完成')
  assert.equal(sessions[0].chapterNumber, 44)
  assert.ok(!sessions[0].steps.some((s) => s.key === 'batch_start' || s.key === 'batch_done'))
  assert.ok(sessions[0].steps.some((s) => s.key === 'write'))
  assert.equal(sessions[0].eventCount, 9)
})

test('dedupes overlapping poll copies of the same batch into one card', () => {
  const partial = [
    { type: 'progress', step: 'batch_start', ts: '2026-07-30T16:13:20', message: '── 后台批量任务启动：第45章至第45章 ──' },
    { type: 'progress', step: 'start', ts: '2026-07-30T16:13:20', message: '── 开始生成第45章（传统模式，不走工作流）──' },
    { type: 'step_done', step: 'block_outline', ts: '2026-07-30T16:13:20', message: '章节规划已存在，跳过块纲生成' },
    { type: 'progress', step: 'write', ts: '2026-07-30T16:13:20', message: '正在写作第45章正文...' },
  ]
  const rest = [
    { type: 'step_done', step: 'write', ts: '2026-07-30T16:13:50', message: '第45章正文写作完成' },
    { type: 'progress', step: 'state_update', ts: '2026-07-30T16:13:50', message: '正在更新世界状态...' },
    { type: 'step_done', step: 'state_update', ts: '2026-07-30T16:14:05', message: '世界状态更新完成' },
    { type: 'step_done', step: 'snapshot', ts: '2026-07-30T16:14:05', message: '未到快照间隔，已跳过' },
    { type: 'done', step: 'chapter', ts: '2026-07-30T16:14:06', message: '第45章生成完成', chapter_number: 45 },
    { type: 'progress', step: 'batch_done', ts: '2026-07-30T16:14:06', message: '── 后台批量任务结束：第45章至第45章 ──' },
  ]
  // Poll overlap: partial block appended again before the remaining events
  const logs = [...partial, ...partial, ...partial, ...rest]
  const sessions = groupExecutionLogs(logs)
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].status, 'success')
  assert.equal(sessions[0].title, '第45章生成完成')
  assert.equal(sessions[0].eventCount, 10)
})

test('multiple chapters inside one batch stay in one card', () => {
  const logs = [
    { type: 'progress', step: 'batch_start', ts: 't0', message: '── 后台批量任务启动：第1章至第2章 ──' },
    { type: 'progress', step: 'start', ts: 't1', message: '── 开始生成第1章 ──' },
    { type: 'done', step: 'chapter', ts: 't2', message: '第1章生成完成', chapter_number: 1 },
    { type: 'progress', step: 'start', ts: 't3', message: '── 开始生成第2章 ──' },
    { type: 'done', step: 'chapter', ts: 't4', message: '第2章生成完成', chapter_number: 2 },
    { type: 'progress', step: 'batch_done', ts: 't5', message: '── 后台批量任务结束：第1章至第2章 ──' },
  ]
  const sessions = groupExecutionLogs(logs)
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].status, 'success')
  assert.equal(isRunOpener(logs[3], { inBatch: true }), false)
  assert.equal(isRunOpener(logs[3], { inBatch: false }), true)
})

test('batch abort with rollback stays one cancelled card', () => {
  const logs = [
    { type: 'progress', step: 'batch_start', ts: 't0', message: '── 后台批量任务启动：第44章至第44章 ──' },
    { type: 'progress', step: 'start', ts: 't1', message: '── 开始生成第44章 ──' },
    { type: 'progress', step: 'batch_cancel', ts: 't2', message: '── 用户已停止批量任务 ──' },
    { type: 'error', step: 'batch_abort', ts: 't3', message: '── 批量任务已中止 ──' },
    { type: 'progress', step: 'cancel_rollback', ts: 't4', message: '── 已取消并回退 ──' },
  ]
  const sessions = groupExecutionLogs(logs)
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].status, 'cancelled')
})

test('marks the latest session as running when live', () => {
  const logs = [
    { type: 'progress', step: 'start', ts: 't1', message: '── 开始 ──' },
    { type: 'progress', step: 'write', ts: 't2', message: '写作中' },
  ]
  const sessions = groupExecutionLogs(logs, { running: true })
  assert.equal(sessions[0].status, 'running')
  assert.equal(sessions[0].steps[0].status, 'running')
})

test('does not treat mid-message dashes as session starts', () => {
  assert.equal(isSessionStart({ message: 'foo ── bar', step: 'write' }), false)
  assert.equal(isRunOpener({ message: '── 结束 ──', step: 'batch_done' }), false)
  assert.equal(cleanSessionTitle('── 开始生成第1章 ──'), '开始生成第1章')
})

test('workflow start-node step_done does not open a new run card', () => {
  const logs = [
    { type: 'progress', step: 'start', ts: 't1', message: '── 开始生成第1章（wf）──', workflow_id: 'wf' },
    { type: 'progress', step: 'start', ts: 't2', workflow_node: 'n_start', message: '开始节点执行中' },
    { type: 'step_done', step: 'start', ts: 't3', workflow_node: 'n_start', message: 'WorkflowContext 已构建' },
    { type: 'progress', step: 'write', ts: 't4', workflow_node: 'n_write', message: '正文生成中' },
  ]
  assert.equal(isRunOpener(logs[0]), true)
  assert.equal(isRunOpener(logs[2]), false)
  const sessions = groupExecutionLogs(logs)
  assert.equal(sessions.length, 1)
  assert.match(sessions[0].title, /开始生成第1章/)
})

test('skips nullish entries and summarizes counts', () => {
  const sessions = groupExecutionLogs([
    null,
    { type: 'progress', step: 'start', ts: 't1', message: '── A ──' },
    { type: 'done', step: 'chapter', ts: 't2', message: '完成' },
    undefined,
  ])
  assert.equal(sessions.length, 1)
  const summary = summarizeExecutionLogs(sessions)
  assert.equal(summary.total, 1)
  assert.equal(summary.success, 1)
  assert.equal(summary.events, 2)
})

test('prefers cancel status over hard error when cancel is present', () => {
  const sessions = groupExecutionLogs([
    { type: 'progress', step: 'start', ts: 't1', message: '── X ──' },
    { type: 'error', step: 'cancel', ts: 't2', message: '用户停止' },
  ])
  assert.equal(sessions[0].status, 'cancelled')
})
