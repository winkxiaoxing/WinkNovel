import { memo } from 'react'
import { NODE_LAYERS, NODE_TYPES } from './nodeRegistry'
import { INPUT_PORT_META } from './workflowPromptCatalog'
import { isProtectedNodeType } from './workflowBoundaryNodes'

const AGENT_EST_MS = {
  write: 45000,
  refine: 25000,
  logic_check: 15000,
  state_update: 12000,
  block_outline: 20000,
}

function formatEstDuration(ms) {
  if (!ms) return ''
  if (ms < 60000) return `~${Math.round(ms / 1000)}s`
  return `~${Math.round(ms / 60000)}m`
}

function WorkflowMiniNodeCard({ nodeType, label, config = {} }) {
  const meta = NODE_TYPES[nodeType] || {}
  const layer = NODE_LAYERS[meta.layer] || {}
  const accent = layer.color || '#8b5cf6'
  const hasPassFail = nodeType === 'condition'
  const hasLoop = nodeType === 'loop'

  const primaryOut = meta.outputs?.[0]
  const outputLabel = primaryOut
    ? (meta.outputLabels?.[primaryOut] || primaryOut)
    : null

  const inputLabels = (meta.inputs || []).slice(0, 2).map((inp) => {
    const portMeta = INPUT_PORT_META[inp]
    return portMeta?.label || inp
  })

  const isBoundary = isProtectedNodeType(nodeType)
  const displayLayerLabel = isBoundary ? '流程边界' : (layer.label || '')

  const inputText = nodeType === 'start'
    ? '全局变量（可配置）'
    : nodeType === 'end'
      ? '等待上游保存数据'
      : hasPassFail || hasLoop
        ? (hasPassFail ? 'pass / fail' : 'retry / continue')
        : (config.context_fields?.length
          ? `${config.context_fields.length} 个全局输入`
          : (inputLabels.length > 0 ? '等待局部连线' : '—'))

  const outputText = hasPassFail || hasLoop
    ? '分支'
    : (outputLabel || '—')

  const estDuration = formatEstDuration(AGENT_EST_MS[nodeType])
  const agentName = config.model_override ? '节点自定义模型' : (meta.agent || layer.label || '全局默认')

  return (
    <div
      className={`workflow-node-card workflow-node-card--rich workflow-mini-node-card ${isBoundary ? 'is-protected' : ''}`}
      style={{ '--wf-node-accent': accent }}
    >
      <div className="workflow-node-card-header">
        <div className="workflow-node-icon-box">{meta.icon || '•'}</div>
        <div className="workflow-node-header-text">
          <div className="workflow-node-meta-row">
            {displayLayerLabel && (
              <span className="workflow-node-layer-badge" style={{ color: accent }}>
                {displayLayerLabel}
              </span>
            )}
            <span className="workflow-node-status-badge is-idle" aria-hidden>&nbsp;</span>
          </div>
          <div className="workflow-node-title">{label || meta.label || nodeType}</div>
        </div>
      </div>

      <p className="workflow-node-role">{meta.description || '创作流程组件'}</p>

      <div className="workflow-node-io">
        <div className="workflow-node-io-row">
          <span className="workflow-node-io-label">{hasPassFail || hasLoop ? '分支' : '输入'}</span>
          <span className="workflow-node-io-value">{inputText}</span>
        </div>
        <div className="workflow-node-io-row">
          <span className="workflow-node-io-label">输出</span>
          <span className="workflow-node-io-value">{outputText}</span>
        </div>
      </div>

      <div className="workflow-node-footer">
        <span className="workflow-node-agent">
          <i aria-hidden>◎</i>
          {agentName}
        </span>
        <span className="workflow-node-est">{estDuration || '—'}</span>
      </div>
    </div>
  )
}

export default memo(WorkflowMiniNodeCard)
