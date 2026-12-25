import { NODE_CATEGORIES, NODE_LAYERS, NODE_TYPES } from './nodeRegistry'
import { PaletteIcon } from './paletteIcons'
import WorkflowComponentPreviewShell from './WorkflowComponentPreviewShell'
import WorkflowInspectorSection from './WorkflowInspectorSection'
import { isProtectedNodeType } from './workflowBoundaryNodes'

function formatPortList(ports = [], labels = {}) {
  if (!ports.length) return '—'
  return ports.map((port) => labels[port] || port).join(' · ')
}

export default function WorkflowLibraryItemPanel({
  item,
  onClose,
  onGoWorkbench,
}) {
  if (!item) return null

  const nodeMeta = item.nodeType ? NODE_TYPES[item.nodeType] : null
  const layer = NODE_LAYERS[nodeMeta?.layer] || {}
  const inputs = nodeMeta?.inputs || []
  const outputs = nodeMeta?.outputs || []
  const isAgent = !!nodeMeta?.agent
  const layerColor = item.layerColor || layer.color || 'var(--wf-accent)'

  return (
    <WorkflowComponentPreviewShell
      title="预览组件"
      panelTitleId="wf-library-item-panel-title"
      onClose={onClose}
      readonlyHint="内置流程节点不可在此编辑，请前往创作中心拖入画布后配置。"
      footer={(
        <>
          <button type="button" className="wf-btn-raised wf-btn-raised--sm" onClick={() => onGoWorkbench?.(item)}>
            加入工作流
          </button>
          <button
            type="button"
            className="wf-btn-ghost wf-btn-ghost--sm is-locked"
            aria-disabled
            title="内置流程节点不可编辑"
          >
            编辑
          </button>
        </>
      )}
    >
      <div className="wf-asset-config-form is-readonly">
        <div className="wf-inspector-hero" style={{ '--wf-node-accent': layerColor }}>
          <span className="wf-inspector-node-icon">
            <PaletteIcon item={item} size={22} />
          </span>
          <div className="wf-inspector-hero-text">
            <div className="wf-inspector-hero-badges">
              {item.subgroupLabel && (
                <span className="wf-inspector-layer-badge">{item.subgroupLabel}</span>
              )}
              <span className="wf-inspector-cat-badge wf-inspector-cat-badge--readonly">只读</span>
              {nodeMeta?.category && (
                <span className="wf-inspector-cat-badge">
                  {NODE_CATEGORIES[nodeMeta.category]?.label || nodeMeta.category}
                </span>
              )}
              {isProtectedNodeType(item.nodeType) && (
                <span className="wf-inspector-protected-badge">不可删除</span>
              )}
            </div>
            <div className="wf-inspector-node-title">{item.label}</div>
            <div className="wf-inspector-node-desc">
              {item.description || nodeMeta?.description || '暂无描述'}
            </div>
          </div>
        </div>

        <WorkflowInspectorSection sectionId="basic" summary={item.label}>
          <label className="wf-field wf-field--light">
            <span>节点名称</span>
            <input type="text" value={item.label || ''} disabled readOnly />
          </label>
          <label className="wf-field wf-field--light">
            <span>说明</span>
            <textarea
              rows={2}
              value={item.description || nodeMeta?.description || ''}
              disabled
              readOnly
            />
          </label>
          {nodeMeta?.step && (
            <div className="wf-field wf-field--light">
              <span>工作流步骤</span>
              <div className="wf-field-readonly"><code>{nodeMeta.step}</code></div>
            </div>
          )}
        </WorkflowInspectorSection>

        {isAgent && (
          <WorkflowInspectorSection
            sectionId="model"
            defaultOpen
            summary={nodeMeta.agent ? `${nodeMeta.agent} · 全局 Agent` : '全局 Agent'}
          >
            <div className="wf-inspector-model-card">
              <div className="wf-inspector-model-agent">
                <span>关联 Agent</span>
                <strong>{nodeMeta.agent}</strong>
              </div>
              <label className="wf-field wf-field--light">
                <span>推理模型</span>
                <div className="wf-field-readonly">使用顶部「AI 配置」中的全局 Agent</div>
              </label>
            </div>
          </WorkflowInspectorSection>
        )}

        <WorkflowInspectorSection
          sectionId="context"
          defaultOpen={!isAgent}
          summary={`输入 ${inputs.length} · 输出 ${outputs.length}`}
        >
          <div className="wf-field wf-field--light">
            <span>节点类型</span>
            <div className="wf-field-readonly"><code>{item.nodeType}</code></div>
          </div>
          <div className="wf-field wf-field--light">
            <span>输入端口</span>
            <div className="wf-field-readonly">
              {formatPortList(inputs, nodeMeta?.inputLabels)}
            </div>
          </div>
          <div className="wf-field wf-field--light">
            <span>输出端口</span>
            <div className="wf-field-readonly">
              {formatPortList(outputs, nodeMeta?.outputLabels)}
            </div>
          </div>
          {!isAgent && inputs.length === 0 && outputs.length === 0 && (
            <p className="wf-inspector-hint">此节点无额外上下文开关</p>
          )}
        </WorkflowInspectorSection>

        {item.kind === 'template' && (
          <p className="wf-inspector-hint">完整工作流模板，下载后可在「我的工作流」中编辑。</p>
        )}
      </div>
    </WorkflowComponentPreviewShell>
  )
}
