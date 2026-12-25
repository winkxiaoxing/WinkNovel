import assert from 'node:assert/strict'
import test from 'node:test'

import {
  commitChapterWriteMode,
  hasActiveWorkflowRunSignal,
  isGenerationSessionStartEvent,
  isNovelWorkflowLogEvent,
  sliceWorkflowGenerationRun,
} from './workflowNovelMode.js'

function memoryStorage() {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  }
}

test('mode cache updates only after server confirms the requested mode', async () => {
  const storage = memoryStorage()
  const calls = []
  const confirmed = await commitChapterWriteMode({
    novelName: '测试小说',
    mode: 'workflow',
    storage,
    saveMode: async (novelName, mode) => {
      calls.push([novelName, mode])
      return { data: { write_mode: mode } }
    },
  })

  assert.equal(confirmed, 'workflow')
  assert.deepEqual(calls, [['测试小说', 'workflow']])
  assert.equal(storage.getItem('wink.chapterWriteMode.测试小说'), 'workflow')
})

test('failed mode persistence never leaves an optimistic local value', async () => {
  const storage = memoryStorage()
  storage.setItem('wink.chapterWriteMode.测试小说', 'traditional')

  await assert.rejects(
    commitChapterWriteMode({
      novelName: '测试小说',
      mode: 'workflow',
      storage,
      saveMode: async () => {
        throw new Error('network down')
      },
    }),
    /network down/,
  )
  assert.equal(storage.getItem('wink.chapterWriteMode.测试小说'), 'traditional')
})

test('generation session start ignores workflow start-node step_done', () => {
  assert.equal(isGenerationSessionStartEvent({
    type: 'progress',
    step: 'start',
    message: '── 开始生成第1章（人味终稿流）──',
    workflow_id: 'wf-1',
  }), true)
  assert.equal(isGenerationSessionStartEvent({
    type: 'progress',
    step: 'start',
    message: '── 试运行第1章（人味终稿流）──',
    workflow_id: 'wf-1',
  }), true)
  // 「开始」节点完成：step 也是 start，但不能当地会话边界
  assert.equal(isGenerationSessionStartEvent({
    type: 'step_done',
    step: 'start',
    workflow_node: 'n_start',
    message: 'WorkflowContext 已构建',
  }), false)
  assert.equal(isGenerationSessionStartEvent({
    type: 'progress',
    step: 'write',
    workflow_node: 'n_write',
  }), false)
})

test('active workflow signal only considers the current generation slice', () => {
  const logs = [
    { type: 'progress', step: 'start', message: '── 开始生成第1章──', workflow_id: 'old_workflow' },
    { workflow_node: 'old_node', type: 'step_done' },
    { type: 'progress', step: 'start', message: '── 开始生成第2章──' },
    { step: 'write', message: '传统正文写作中' },
  ]
  assert.equal(hasActiveWorkflowRunSignal(true, logs), false)

  logs.push({ workflow_id: 'current_workflow', workflow_node: 'n_write' })
  assert.equal(hasActiveWorkflowRunSignal(true, logs), true)
  assert.equal(hasActiveWorkflowRunSignal(false, logs), false)
})

test('start-node step_done does not reopen a new generation slice', () => {
  const logs = [
    { type: 'progress', step: 'start', message: '── 开始生成第1章（wf）──', workflow_id: 'wf' },
    { type: 'progress', step: 'start', workflow_node: 'n_start', workflow_id: 'wf', message: '开始节点执行中' },
    { type: 'step_done', step: 'start', workflow_node: 'n_start', message: 'WorkflowContext 已构建' },
    { type: 'progress', step: 'write', workflow_node: 'n_write', workflow_id: 'wf', message: '正文生成中' },
  ]
  assert.equal(hasActiveWorkflowRunSignal(true, logs), true)
  // 切片应仍从横幅开始，而不是被 step_done 截断后丢掉横幅前的 workflow 身份
  assert.equal(isGenerationSessionStartEvent(logs[2]), false)
})

test('logic/state ops without generation start do not inherit stale workflow logs', () => {
  const logs = [
    { type: 'progress', step: 'start', message: '── 开始生成第1章──', workflow_id: 'old_workflow' },
    { workflow_node: 'old_node', type: 'step_done' },
    { step: 'logic_recheck_start', message: '── 手动重新检验：第1章 ──' },
  ]
  assert.equal(hasActiveWorkflowRunSignal(true, logs), false)
})

test('manual state refresh closes the current workflow generation signal', () => {
  const logs = [
    { type: 'progress', step: 'start', message: '── 开始生成第1章──', workflow_id: 'wf' },
    { type: 'progress', workflow_node: 'n_end', step: 'write' },
    { step: 'state_refresh_start', message: '── 手动更新状态记忆：第1章 ──' },
    { type: 'progress', step: 'state_update', message: '正在根据当前正文更新世界状态与记忆…' },
  ]
  assert.equal(hasActiveWorkflowRunSignal(true, logs), false)
})

test('agent manual state/logic/refine logs are not treated as workflow canvas events', () => {
  assert.equal(isNovelWorkflowLogEvent({
    type: 'progress',
    step: 'state_update',
    message: '正在根据当前正文更新世界状态与记忆…',
  }), false)
  assert.equal(isNovelWorkflowLogEvent({
    type: 'step_done',
    step: 'quality_check',
    message: '重新检验完成：pass，0个问题',
  }), false)
  assert.equal(isNovelWorkflowLogEvent({
    type: 'delta',
    step: 'refine',
    delta: '润色片段',
  }), false)
  assert.equal(isNovelWorkflowLogEvent({
    type: 'progress',
    step: 'state_update',
    workflow_id: 'wf-1',
    workflow_node: 'n_state',
  }), true)
})

test('truncated generation banner still reports active workflow signal', () => {
  // 显示缓冲截掉「── 开始生成」后，尾部仍有未关闭的工作流事件
  const logs = [
    { type: 'step_done', step: 'start', workflow_node: 'n_start', message: 'WorkflowContext 已构建' },
    { type: 'progress', step: 'write', workflow_node: 'n_write', workflow_id: 'wf', message: '正文生成中' },
  ]
  assert.equal(hasActiveWorkflowRunSignal(true, logs), true)
  const sliced = sliceWorkflowGenerationRun(logs)
  assert.equal(sliced.hasBanner, false)
  assert.equal(sliced.slice.length, 2)
})

test('truncated slice starts after previous session closer', () => {
  const logs = [
    { type: 'progress', step: 'write', workflow_node: 'old', workflow_id: 'wf', message: '旧章尾巴' },
    { type: 'done', step: 'chapter', message: '第1章生成完成' },
    { type: 'step_done', step: 'start', workflow_node: 'n_start', message: 'WorkflowContext 已构建' },
    { type: 'progress', step: 'write', workflow_node: 'n_write', workflow_id: 'wf', message: '正文生成中' },
  ]
  const sliced = sliceWorkflowGenerationRun(logs)
  assert.equal(sliced.hasBanner, false)
  assert.equal(sliced.slice[0].workflow_node, 'n_start')
  assert.equal(hasActiveWorkflowRunSignal(true, logs), true)
})
