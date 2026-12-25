/** 小说详情页：本书绑定工作流的 ID 与能力解析 */

import { saveChapterWorkflowMode } from '../../api.js'
import {
  CHAPTER_WRITE_MODES,
  commitChapterWriteMode,
  hasActiveWorkflowRunSignal,
  isNovelWorkflowLogEvent,
  parseChapterWriteMode,
} from './workflowNovelMode.js'

export {
  CHAPTER_WRITE_MODES,
  hasActiveWorkflowRunSignal,
  isNovelWorkflowLogEvent,
  parseChapterWriteMode,
}

export const WORKFLOW_SCENE_LABELS = {
  write: '正文生成',
  logic_check: '逻辑检验',
  state_update: '状态更新',
  refine: '润色',
}

/** 传统模式 API 标记：后端走直连旧管线，不加载任何工作流 */
export const TRADITIONAL_PIPELINE_MODE = 'traditional'

export function readChapterWriteMode(novelName) {
  const key = String(novelName || '').trim()
  if (!key) return CHAPTER_WRITE_MODES.traditional
  try {
    return parseChapterWriteMode(window.localStorage.getItem(`wink.chapterWriteMode.${key}`))
  } catch {
    return CHAPTER_WRITE_MODES.traditional
  }
}

/**
 * 以服务端确认为提交点切换写作模式。
 * 本地缓存不能先于服务端更新，否则窗口重新聚焦时会被旧值反向覆盖。
 */
export async function writeChapterWriteMode(
  novelName,
  mode,
  {
    saveMode = saveChapterWorkflowMode,
    storage = typeof window === 'undefined' ? null : window.localStorage,
  } = {},
) {
  return commitChapterWriteMode({
    novelName,
    mode,
    saveMode,
    storage,
  })
}

export function getActiveWorkflowId(workflow) {
  if (!workflow || typeof workflow !== 'object') return ''
  return String(workflow.template_id || workflow.id || '').trim()
}

export function getWorkflowCapabilities(workflow) {
  const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : []
  const types = new Set(nodes.map((n) => String(n?.type || '')).filter(Boolean))
  return {
    write: types.has('write'),
    logic_check: types.has('logic_check'),
    state_update: types.has('state_update'),
    refine: types.has('refine'),
    gate: types.has('gate'),
  }
}

export function getWorkflowCapabilityLabels(workflow) {
  const caps = getWorkflowCapabilities(workflow)
  return Object.entries(WORKFLOW_SCENE_LABELS)
    .filter(([key]) => caps[key])
    .map(([, label]) => label)
}

export function buildWorkflowApiOptions(workflow, extra = {}) {
  const workflowId = getActiveWorkflowId(workflow)
  return {
    ...extra,
    ...(workflowId ? { workflowId } : {}),
  }
}

/** 工作流模式返回绑定 ID；传统模式不返回 workflowId */
export function resolveChapterWriteWorkflowId(mode, workflow) {
  if (parseChapterWriteMode(mode) !== CHAPTER_WRITE_MODES.workflow) {
    return ''
  }
  return getActiveWorkflowId(workflow)
}

export function buildChapterWriteWorkflowApiOptions(mode, workflow, extra = {}) {
  if (parseChapterWriteMode(mode) !== CHAPTER_WRITE_MODES.workflow) {
    return {
      ...extra,
      pipelineMode: TRADITIONAL_PIPELINE_MODE,
    }
  }
  const workflowId = getActiveWorkflowId(workflow)
  return {
    ...extra,
    ...(workflowId ? { workflowId } : {}),
  }
}
