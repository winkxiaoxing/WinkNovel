import { getAgentReadiness } from './bookAgents'

/** 大纲 AI 填写 / 脑洞共创执行层 Agent（全局配置，非单本书 Agent） */
export const OUTLINE_MAINTAIN_AGENT_KEY = 'outline_draft_brainstorm'

export const OUTLINE_MAINTAIN_AGENT_LABEL = '脑洞共创（大纲 AI 填写）'

export function getOutlineMaintainAgentReadiness(globalMap = {}, validModelIds = []) {
  const readiness = getAgentReadiness(globalMap, OUTLINE_MAINTAIN_AGENT_KEY, validModelIds)
  return {
    ...readiness,
    source: 'global',
    label: OUTLINE_MAINTAIN_AGENT_LABEL,
  }
}

export function formatOutlineMaintainAgentStatus(readiness, modelLabelById = {}) {
  if (!readiness) return '加载中…'
  if (!readiness.ready) {
    if (readiness.reason === 'invalid') {
      return `全局模型已失效（${readiness.modelId || '未知'}），请在「AI 配置」中重新指定`
    }
    return '未在全局 AI 配置中指定「脑洞共创」模型，将尝试使用默认 DeepSeek 配置'
  }
  const label = modelLabelById[readiness.modelId] || readiness.modelId
  return `使用全局模型：${label || '已配置'}`
}
