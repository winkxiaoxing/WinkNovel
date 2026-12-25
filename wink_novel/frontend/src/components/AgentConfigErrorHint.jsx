import {
  detectAgentConfigContext,
  getAgentConfigHint,
  isAgentConfigError,
  normalizeAgentConfigMessage,
} from '../agentConfigHints'
import { useAppNotice } from './common/useAppNotice'

export default function AgentConfigErrorHint({
  message,
  context,
  onOpenConfig,
  actionLabel,
}) {
  const text = normalizeAgentConfigMessage(message)
  const resolvedContext = context || detectAgentConfigContext(text)
  const hint = getAgentConfigHint(resolvedContext)
  const showAction = isAgentConfigError(text) && typeof onOpenConfig === 'function'
  useAppNotice(text, {
    title: showAction ? 'AI 配置需要处理' : '操作未完成',
    actionLabel: showAction ? (actionLabel || hint.actionLabel) : '',
    onAction: showAction ? onOpenConfig : null,
  })

  return null
}

export function AgentConfigMessage({
  message,
  context,
  onOpenConfig,
  msgClassName = 'continue-panel-msg',
}) {
  const text = String(message || '').trim()
  const configError = isAgentConfigError(text)
  const errorLike = configError || /失败|错误|异常|未完成|无法/.test(text)
  const resolvedContext = context || detectAgentConfigContext(text)
  const hint = getAgentConfigHint(resolvedContext)
  useAppNotice(errorLike ? text : '', {
    title: configError ? 'AI 配置需要处理' : '操作未完成',
    actionLabel: configError && typeof onOpenConfig === 'function' ? hint.actionLabel : '',
    onAction: configError && typeof onOpenConfig === 'function' ? onOpenConfig : null,
  })

  if (!text || errorLike) return null
  return <p className={msgClassName}>{text}</p>
}
