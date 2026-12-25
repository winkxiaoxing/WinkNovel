/** 跨界面同步：网关目录 / 全局 Agent 模型变更时广播 */

export const LLM_CONFIG_CHANGED = 'wink:llm-config-changed'

export function notifyLlmConfigChanged(detail = {}) {
  try {
    window.dispatchEvent(new CustomEvent(LLM_CONFIG_CHANGED, { detail: detail || {} }))
  } catch {
    /* ignore */
  }
}

export function subscribeLlmConfigChanged(handler) {
  const onEvent = (event) => {
    try {
      handler?.(event?.detail || {})
    } catch {
      /* ignore */
    }
  }
  window.addEventListener(LLM_CONFIG_CHANGED, onEvent)
  return () => window.removeEventListener(LLM_CONFIG_CHANGED, onEvent)
}
