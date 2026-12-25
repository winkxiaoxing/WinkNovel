import { useMemo } from 'react'
import { NODE_LAYERS, NODE_TYPES } from './nodeRegistry'
import WorkflowInspectorSection from './WorkflowInspectorSection'
import WorkflowSnippetCanvasPreview from './WorkflowSnippetCanvasPreview'
import WorkflowAlternateViews from './WorkflowAlternateViews'
import {
  deriveSnippetVariables,
  deriveSnippetIoBindings,
  getSnippetStats,
  snippetToMiniWorkflow,
} from './workflowSnippetUtils'

const SNIPPET_META = NODE_TYPES.snippet || {}
const SNIPPET_LAYER = NODE_LAYERS[SNIPPET_META.layer] || NODE_LAYERS.planning || {}
const LAYER_COLOR = SNIPPET_LAYER.color || 'var(--wf-accent)'

export default function WorkflowSnippetInspectorPanel({
  tab = 'config',
  snippet,
  title = '',
  description = '',
  readOnly = false,
  previewMode = false,
  runLogs = [],
  onTitleChange,
  onDescriptionChange,
  onOpenInWorkbench,
  hideHero = false,
  libraryPreview = false,
  blockSource = null,
  loading = false,
}) {
  const inner = useMemo(
    () => snippet || { nodes: [], edges: [] },
    [snippet],
  )
  const stats = getSnippetStats(inner)
  const miniWorkflow = useMemo(() => snippetToMiniWorkflow(inner), [inner])
  const variables = useMemo(() => deriveSnippetVariables(inner), [inner])
  const ioBindings = useMemo(() => deriveSnippetIoBindings(inner), [inner])
  const displayTitle = title || snippet?.name || '流程片段'
  const displayDesc = description || snippet?.description || ''
  const effectiveReadOnly = readOnly || previewMode
  const layerBadge = blockSource
    ? (blockSource.isOfficial ? '官方工作流' : '我的工作流')
    : (SNIPPET_LAYER.label || '流程片段')
  const catBadge = blockSource ? '工作流组件' : '折叠块'

  if (tab === 'vars') {
    return (
      <div className="wf-inspector-body">
        <p className="wf-inspector-hint">
          片段内部各 Agent 的产出变量。插入画布后折叠显示，运行时按内部顺序执行。
        </p>
        {variables.length > 0 ? (
          <div className="wf-var-table">
            {variables.map((v) => (
              <div key={v.id} className="wf-var-card">
                <code>{v.name}</code>
                <span>{v.nodeLabel} · {NODE_TYPES[v.nodeType]?.label || v.nodeType}</span>
                {v.usedBy > 0 && <em className="wf-var-card-meta">被引用 {v.usedBy} 次</em>}
              </div>
            ))}
          </div>
        ) : (
          <p className="wf-empty-hint wf-empty-hint--compact">片段内暂无产出变量</p>
        )}
      </div>
    )
  }

  if (tab === 'log') {
    return (
      <div className="wf-inspector-body">
        {runLogs.length > 0 ? (
          <div className="wf-log-table">
            {runLogs.map((ev, i) => (
              <div
                key={`${ev.ts || i}-${ev.type}`}
                className={`wf-log-row ${ev.type === 'error' ? 'is-error' : ev.type === 'progress' ? 'is-active' : ev.type === 'step_done' ? 'is-done' : ''}`}
              >
                <span className="wf-log-row-type">{ev.type}</span>
                <span className="wf-log-row-msg">{ev.message || '—'}</span>
                <span className="wf-log-row-meta">
                  {ev.duration_ms != null && <em>{ev.duration_ms}ms</em>}
                  {ev.ts && <em>{String(ev.ts).slice(11, 19)}</em>}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="wf-log-empty">
            <p>暂无运行记录</p>
            <span>试运行后，片段及其内部 Agent 的执行日志将显示在此</span>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="wf-inspector-body">
      {loading && (
        <p className="wf-inspector-hint wf-inspector-hint--loading">正在加载工作流详情…</p>
      )}
      {!hideHero && (
        <div className="wf-inspector-hero" style={{ '--wf-node-accent': LAYER_COLOR }}>
          <span className="wf-inspector-node-icon">{blockSource ? '📋' : (SNIPPET_META.icon || '📦')}</span>
          <div className="wf-inspector-hero-text">
            <div className="wf-inspector-hero-badges">
              <span className="wf-inspector-layer-badge">{layerBadge}</span>
              <span className="wf-inspector-cat-badge">{catBadge}</span>
            </div>
            <div className="wf-inspector-node-title">{displayTitle}</div>
            <div className="wf-inspector-node-desc">
              {displayDesc || SNIPPET_META.description || '可复用的多 Agent 流程块'}
            </div>
            {blockSource?.templateId && (
              <div className="wf-inspector-node-meta">来源模板 · {blockSource.templateId}</div>
            )}
          </div>
        </div>
      )}

      {libraryPreview && (
        <div className="wf-snippet-library-basic">
          <div className="wf-snippet-inspector-metrics">
            <span><em>Agent</em>{stats.nodeCount}</span>
            <span><em>连线</em>{stats.edgeCount}</span>
            <span><em>步数</em>{stats.stepCount}</span>
          </div>
        </div>
      )}

      {!libraryPreview && (
      <WorkflowInspectorSection sectionId="snippet-basic" defaultOpen summary={displayTitle}>
        <label className="wf-field wf-field--light">
          <span>片段名称</span>
          <input
            type="text"
            value={displayTitle}
            readOnly={effectiveReadOnly}
            onChange={(e) => onTitleChange?.(e.target.value)}
          />
        </label>
        <label className="wf-field wf-field--light">
          <span>描述</span>
          <textarea
            rows={2}
            value={displayDesc}
            readOnly={effectiveReadOnly}
            onChange={(e) => onDescriptionChange?.(e.target.value)}
            placeholder="简要说明片段用途"
          />
        </label>
        <div className="wf-snippet-inspector-metrics">
          <span><em>Agent</em>{stats.nodeCount}</span>
          <span><em>连线</em>{stats.edgeCount}</span>
          <span><em>步数</em>{stats.stepCount}</span>
        </div>
        <p className="wf-inspector-hint">
          子画布左右边缘连接点与片段块对外接口是同一位置：蓝色线为边界输入，绿色线为边界输出，紫色线为内部 Agent 连线。
        </p>
        {(ioBindings.inputs.length > 0 || ioBindings.outputs.length > 0) && (
          <div className="wf-snippet-io-bindings">
            {ioBindings.inputs.length > 0 && (
              <div className="wf-snippet-io-bindings-row">
                <strong>外部输入 →</strong>
                <span>{ioBindings.inputs.map((b) => {
                  const node = inner.nodes.find((n) => n.id === b.nodeId)
                  return node?.data?.label || NODE_TYPES[node?.type]?.label || b.nodeId
                }).join('、')}</span>
              </div>
            )}
            {ioBindings.outputs.length > 0 && (
              <div className="wf-snippet-io-bindings-row">
                <strong>→ 外部输出</strong>
                <span>{ioBindings.outputs.map((b) => {
                  const node = inner.nodes.find((n) => n.id === b.nodeId)
                  return node?.data?.label || NODE_TYPES[node?.type]?.label || b.nodeId
                }).join('、')}</span>
              </div>
            )}
          </div>
        )}
      </WorkflowInspectorSection>
      )}

      {inner.nodes?.length > 0 && (
        <WorkflowInspectorSection sectionId="snippet-flow" defaultOpen summary="包含的流程">
          <WorkflowSnippetCanvasPreview workflow={miniWorkflow} height={160} />
          <div className="wf-snippet-inspector-structure">
            <WorkflowAlternateViews workflow={miniWorkflow} view="list" compact />
          </div>
        </WorkflowInspectorSection>
      )}

      {onOpenInWorkbench && (
        <div className="wf-snippet-inspector-actions">
          <button type="button" className="wf-btn-raised wf-btn-raised--sm" onClick={onOpenInWorkbench}>
            在创作台打开编辑
          </button>
          <p className="wf-inspector-hint wf-snippet-inspector-actions-hint">
            {blockSource
              ? '在工作台中编辑节点、连线与配置'
              : '展开内部 Agent 节点，修改连线与配置后保存回片段库'}
          </p>
        </div>
      )}

      {!effectiveReadOnly && !onOpenInWorkbench && (
        <p className="wf-inspector-hint">
          片段在画布上保持折叠。修改内部结构请重新框选后「存为片段」，或在创作组件页打开编辑。
        </p>
      )}
    </div>
  )
}
