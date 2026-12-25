import { memo, useEffect, useRef, useState } from 'react'
import { Handle, NodeResizer, Position, useUpdateNodeInternals } from '@xyflow/react'
import { NODE_LAYERS, NODE_TYPES } from './nodeRegistry'
import { INPUT_PORT_META } from './workflowPromptCatalog'
import { describeSnippetAgents, getSnippetStats } from './workflowSnippetUtils'
import { isProtectedNodeType } from './workflowBoundaryNodes'
import WorkflowSnippetCanvasPreview from './WorkflowSnippetCanvasPreview'

const STATUS_LABELS = {
  active: '执行中',
  done: '已完成',
  error: '失败',
  pending: '等待中',
  waiting: '等待中',
}

const AGENT_EST_MS = {
  write: 45000,
  refine: 25000,
  logic_check: 15000,
  state_update: 12000,
  block_outline: 20000,
}

function FlowLinkList({ title, fallback, items, direction, onFocus }) {
  const visible = (items || []).slice(0, 3)
  const extra = Math.max(0, (items?.length || 0) - visible.length)
  return (
    <div className="workflow-node-io-row">
      <span className="workflow-node-io-label">{title}</span>
      <span className="workflow-node-io-value workflow-node-io-value--flow">
        {visible.length > 0 ? visible.map((item, index) => (
          <button
            key={`${direction}:${item.nodeId}:${item.edgeId || index}`}
            type="button"
            className="workflow-node-flow-chip"
            title={item.label}
            onClick={(event) => {
              event.stopPropagation()
              onFocus?.(item.nodeId, item.edgeId)
            }}
          >
            {direction === 'in' ? '← ' : '→ '}
            [{item.label}]
          </button>
        )) : <span>{fallback}</span>}
        {extra > 0 && <span className="workflow-node-flow-more">+{extra}</span>}
      </span>
    </div>
  )
}

function formatEstDuration(ms) {
  if (!ms) return ''
  if (ms < 60000) return `~${Math.round(ms / 1000)}s`
  return `~${Math.round(ms / 60000)}m`
}

const SNIPPET_DEFAULT_WIDTH = 560
const SNIPPET_DEFAULT_HEIGHT = 360
const SNIPPET_MIN_WIDTH = 320
const SNIPPET_MIN_HEIGHT = 240
const SNIPPET_CHROME_HEIGHT = 128

function WorkflowNodeCard({ id, data, selected, width, height }) {
  const nodeType = data?.nodeType || ''
  const isSnippet = nodeType === 'snippet'
  const meta = NODE_TYPES[nodeType] || {}
  const layer = NODE_LAYERS[meta.layer] || {}
  const accent = layer.color || '#8b5cf6'
  const status = data?.runStatus || ''
  const statusClass = status === 'active' ? 'is-active' : status === 'done' ? 'is-done' : status === 'error' ? 'is-error' : status === 'pending' || status === 'waiting' ? 'is-pending' : ''
  const runState = data?.runState || null
  const hasPassFail = nodeType === 'condition'
  const hasLoop = nodeType === 'loop'
  const config = data?.config || {}
  const flowLinks = data?.flowLinks || {}
  const onFlowNodeFocus = data?.onFlowNodeFocus
  const onSnippetInnerSelect = data?.onSnippetInnerSelect
  const snippetInnerSelectedId = data?.snippetInnerSelectedId || ''
  const innerNodes = data?.snippet?.nodes || []
  const innerEdges = data?.snippet?.edges || []
  const updateNodeInternals = useUpdateNodeInternals()
  const [outputOpen, setOutputOpen] = useState(false)
  const outputPreRef = useRef(null)
  const autoOpenedRef = useRef(false)
  const snippetCardHeight = height || config.display_height || SNIPPET_DEFAULT_HEIGHT
  const snippetCardWidth = width || config.display_width || SNIPPET_DEFAULT_WIDTH
  const statusLabel = STATUS_LABELS[status] || ''
  const runOutputBody = String(runState?.error || runState?.output || '').trim()
  const runOutputMessage = String(runState?.message || '').trim()
  const runOutput = runOutputBody || runOutputMessage
  const runOutputTitle = runState?.error ? '错误' : runOutputBody ? '输出' : '状态'
  const showRunOutput = !!runOutput && ['active', 'done', 'error'].includes(status)

  useEffect(() => {
    if (!isSnippet) return undefined
    const raf = window.requestAnimationFrame(() => updateNodeInternals(id))
    const timer = window.setTimeout(() => updateNodeInternals(id), 60)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [id, isSnippet, snippetCardHeight, snippetCardWidth, updateNodeInternals])

  useEffect(() => {
    if (isSnippet) return undefined
    if (!showRunOutput) {
      if (status !== 'active') {
        setOutputOpen(false)
        autoOpenedRef.current = false
      }
      return undefined
    }
    if (data?.autoExpandRunOutput && status === 'active' && runOutputBody && !autoOpenedRef.current) {
      autoOpenedRef.current = true
      setOutputOpen(true)
    }
    return undefined
  }, [isSnippet, showRunOutput, data?.autoExpandRunOutput, status, runOutputBody])

  useEffect(() => {
    if (isSnippet || !showRunOutput) return undefined
    // 仅在开合时刷新节点尺寸；流式正文增长不反复测高，避免卡顿
    if (!outputOpen) return undefined
    const raf = window.requestAnimationFrame(() => updateNodeInternals(id))
    const timer = window.setTimeout(() => updateNodeInternals(id), 80)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [id, isSnippet, outputOpen, showRunOutput, updateNodeInternals])

  useEffect(() => {
    if (!outputOpen || !outputPreRef.current) return
    outputPreRef.current.scrollTop = outputPreRef.current.scrollHeight
  }, [outputOpen, runOutputBody])

  if (isSnippet) {
    const stats = getSnippetStats({ nodes: innerNodes, edges: innerEdges })
    const cardHeight = snippetCardHeight
    const previewHeight = Math.max(120, cardHeight - SNIPPET_CHROME_HEIGHT)
    const miniSnippet = { nodes: innerNodes, edges: innerEdges }

    return (
      <div
        className={`workflow-node-card workflow-node-card--rich workflow-node-card--snippet-canvas ${statusClass} ${selected ? 'is-selected' : ''}`}
        style={{ '--wf-node-accent': accent, '--wf-snippet-preview-h': `${previewHeight}px` }}
      >
        <NodeResizer
          minWidth={SNIPPET_MIN_WIDTH}
          minHeight={SNIPPET_MIN_HEIGHT}
          isVisible={selected}
          lineClassName="wf-snippet-node-resizer-line"
          handleClassName="wf-snippet-node-resizer-handle nodrag nopan"
        />
        <div className="workflow-node-card-header">
          <div className="workflow-node-icon-box">{meta.icon || '📦'}</div>
          <div className="workflow-node-header-text">
            <div className="workflow-node-meta-row">
              <span className="workflow-node-layer-badge" style={{ color: accent }}>
                {layer.label || '流程片段'}
              </span>
              {statusLabel ? (
                <span className={`workflow-node-status-badge is-${status}`}>{statusLabel}</span>
              ) : (
                <span className="workflow-node-status-badge is-idle" aria-hidden>&nbsp;</span>
              )}
            </div>
            <div className="workflow-node-title">{data?.label || meta.label || '流程片段'}</div>
          </div>
        </div>
        <p className="workflow-node-role">
          {config.description || meta.description || '折叠的多 Agent 流程块'}
        </p>
        <div className="workflow-node-snippet-canvas-shell">
          <Handle
            type="target"
            position={Position.Left}
            id="in"
            className="wf-flow-handle wf-snippet-shell-handle wf-snippet-shell-handle--in"
          />
          <WorkflowSnippetCanvasPreview
            workflow={miniSnippet}
            height={previewHeight}
            className="workflow-node-snippet-canvas"
            selectedNodeId={snippetInnerSelectedId}
            onNodeSelect={(innerId) => onSnippetInnerSelect?.(id, innerId)}
            interactive
          />
          <Handle
            type="source"
            position={Position.Right}
            id="out"
            className="wf-flow-handle wf-snippet-shell-handle wf-snippet-shell-handle--out"
          />
        </div>
        <div className="workflow-node-footer">
          <span className="workflow-node-agent">
            <i aria-hidden>◎</i>
            {stats.nodeCount} 节点 · {describeSnippetAgents({ nodes: innerNodes }, 2)}
          </span>
          <span className="workflow-node-est">{stats.edgeCount} 连线</span>
        </div>
      </div>
    )
  }

  const primaryOut = meta.outputs?.[0]
  const primaryIn = meta.inputs?.[0]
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
      className={`workflow-node-card workflow-node-card--rich ${statusClass} ${selected ? 'is-selected' : ''} ${outputOpen ? 'is-output-open' : ''} ${isBoundary ? 'is-protected' : ''}`}
      style={{ '--wf-node-accent': accent }}
    >
      {status === 'active' ? (
        <span className="workflow-node-run-ring" aria-hidden />
      ) : null}
      <Handle type="target" position={Position.Left} id={primaryIn || undefined} className="wf-flow-handle" />

      <div className="workflow-node-card-header">
        <div className="workflow-node-icon-box">{meta.icon || '•'}</div>
        <div className="workflow-node-header-text">
          <div className="workflow-node-meta-row">
            {displayLayerLabel && (
              <span className="workflow-node-layer-badge" style={{ color: accent }}>
                {displayLayerLabel}
              </span>
            )}
            {isBoundary && (
              <span className="workflow-node-protected-badge" title="流程锚点，不可删除">🔒</span>
            )}
            {statusLabel ? (
              <span className={`workflow-node-status-badge is-${status}`}>{statusLabel}</span>
            ) : (
              <span className="workflow-node-status-badge is-idle" aria-hidden>&nbsp;</span>
            )}
          </div>
          <div className="workflow-node-title">{data?.label || meta.label || nodeType}</div>
        </div>
      </div>

      <p className="workflow-node-role">{meta.description || '创作流程组件'}</p>

      <div className="workflow-node-io">
        <FlowLinkList
          title={hasPassFail || hasLoop ? '分支' : '输入'}
          fallback={inputText}
          items={flowLinks.inputs}
          direction="in"
          onFocus={onFlowNodeFocus}
        />
        <FlowLinkList
          title="输出"
          fallback={outputText}
          items={flowLinks.outputs}
          direction="out"
          onFocus={onFlowNodeFocus}
        />
      </div>

      {showRunOutput ? (
        <button
          type="button"
          className={`workflow-node-footer workflow-node-output-footer nodrag nopan is-${status} ${outputOpen ? 'is-open' : ''}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            setOutputOpen((v) => !v)
          }}
          aria-expanded={outputOpen}
          title={runOutput}
        >
          <span className="workflow-node-agent">
            <i aria-hidden>◎</i>
            {runOutputTitle}
          </span>
          <span className="workflow-node-output-footer-meta">{outputOpen ? '收起' : '展开输出'}</span>
        </button>
      ) : (
        <div className="workflow-node-footer">
          <span className="workflow-node-agent">
            <i aria-hidden>◎</i>
            {agentName}
          </span>
          <span className="workflow-node-est">{estDuration || '—'}</span>
        </div>
      )}

      {showRunOutput && outputOpen && (
        <div
          className={`workflow-node-output-drawer nodrag nopan is-${status}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <header>
            <strong>{runOutputTitle}</strong>
            <span>{runState?.deltaCount ? `${runState.deltaCount} 段` : statusLabel}</span>
          </header>
          {runOutputMessage && runOutputBody && runOutputMessage !== runOutputBody ? (
            <p className="workflow-node-output-message">{runOutputMessage}</p>
          ) : null}
          <pre ref={outputPreRef}>{runOutputBody || runOutputMessage || '暂无输出内容'}</pre>
          {!runOutputBody && runOutputMessage ? (
            <p className="workflow-node-output-hint">该节点仅有完成提示，未见正文预览（可能未写入日志）。</p>
          ) : null}
        </div>
      )}

      {hasPassFail && (
        <>
          <Handle type="source" position={Position.Right} id="pass" className="wf-flow-handle" style={{ top: '38%' }} />
          <Handle type="source" position={Position.Right} id="fail" className="wf-flow-handle" style={{ top: '62%' }} />
        </>
      )}
      {hasLoop && (
        <>
          <Handle type="source" position={Position.Right} id="retry" className="wf-flow-handle" style={{ top: '38%' }} />
          <Handle type="source" position={Position.Right} id="continue" className="wf-flow-handle" style={{ top: '62%' }} />
        </>
      )}
      {!hasPassFail && !hasLoop && nodeType !== 'gate' && (
        <Handle type="source" position={Position.Right} id={primaryOut || undefined} className="wf-flow-handle" />
      )}
    </div>
  )
}

export default memo(WorkflowNodeCard)
