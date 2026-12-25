export const AGENT_CONFIG_HINTS = {
  continue: {
    actionLabel: '前往 AI 配置',
    location: '顶部「AI 配置」→ 全局 Agent 配置',
  },
  novel: {
    actionLabel: '前往 AI 配置',
    location: '顶部「AI 配置」→ 全局 Agent 配置',
  },
  global: {
    actionLabel: '前往 AI 配置',
    location: '顶部「AI 配置」',
  },
  refine: {
    actionLabel: '前往 AI 配置',
    location: '顶部「AI 配置」→ 全局 Agent 配置',
  },
}

/** 去掉后端任务前缀，保留可读正文 */
export function normalizeAgentConfigMessage(message) {
  return String(message || '')
    .replace(/^大纲处理失败：/u, '')
    .trim()
}

export function isAgentConfigError(message) {
  const msg = normalizeAgentConfigMessage(message)
  if (!msg) return false
  return /AI 配置|模型已失效|模型无效|已被删除|未绑定模型|尚未绑定模型|未配置 API Key|API Key|API 鉴权|无可用模型/.test(msg)
}

export function detectAgentConfigContext(message, fallback = 'global') {
  const msg = normalizeAgentConfigMessage(message)
  if (/续写 Agent/.test(msg)) return 'continue'
  if (/本书 Agent/.test(msg)) return 'novel'
  if (/润色 Agent|外书润色/.test(msg)) return 'refine'
  if (/全局 Agent/.test(msg)) return 'global'
  return fallback
}

export function getAgentConfigHint(context) {
  return AGENT_CONFIG_HINTS[context] || AGENT_CONFIG_HINTS.global
}
