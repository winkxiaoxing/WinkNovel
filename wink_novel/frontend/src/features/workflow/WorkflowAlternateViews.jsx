import { NODE_LAYERS, NODE_TYPES } from './nodeRegistry'
import { COPY } from './workflowCopy'

function buildOrderedNodes(workflow) {
  const nodes = workflow?.nodes || []
  const edges = workflow?.edges || []
  if (!edges.length) return nodes

  const inDeg = {}
  const adj = {}
  for (const n of nodes) {
    inDeg[n.id] = 0
    adj[n.id] = []
  }
  for (const e of edges) {
    if (!adj[e.source]) adj[e.source] = []
    adj[e.source].push(e.target)
    if (inDeg[e.target] !== undefined) inDeg[e.target] += 1
  }

  const queue = nodes.filter((n) => (inDeg[n.id] || 0) === 0).map((n) => n.id)
  const ordered = []
  const seen = new Set()

  while (queue.length) {
    const id = queue.shift()
    if (seen.has(id)) continue
    seen.add(id)
    const node = nodes.find((n) => n.id === id)
    if (node) ordered.push(node)
    for (const next of adj[id] || []) {
      inDeg[next] -= 1
      if (inDeg[next] <= 0) queue.push(next)
    }
  }

  for (const n of nodes) {
    if (!seen.has(n.id)) ordered.push(n)
  }
  return ordered
}

function NodeRow({ node, index, variant = 'list', onSelect, runStatus = '' }) {
  const meta = NODE_TYPES[node.type] || {}
  const layer = NODE_LAYERS[meta.layer] || {}
  const out = meta.outputs?.[0]
  const outLabel = out ? (meta.outputLabels?.[out] || out) : null
  const config = node.config || {}
  const label = node.data?.label || meta.label || node.type
  const typeLabel = meta.agent || layer.label || node.type

  const statusLabel = runStatus === 'active'
    ? '执行中'
    : runStatus === 'done'
      ? '完成'
      : '—'

  if (variant === 'list') {
    return (
      <button
        type="button"
        className={`wf-alt-node-row wf-alt-node-row--list ${runStatus ? `is-${runStatus}` : ''}`}
        onClick={() => onSelect?.(node.id)}
        style={{ '--layer-color': layer.color || 'var(--wf-accent)' }}
      >
        <span className="wf-alt-node-index">{index + 1}</span>
        <span className="wf-alt-node-list-main">
          <span className="wf-alt-node-icon">{meta.icon || '•'}</span>
          <strong>{label}</strong>
        </span>
        <span className="wf-alt-node-list-type">{typeLabel}</span>
        <span className={`wf-alt-node-list-status ${runStatus ? `is-${runStatus}` : ''}`}>{statusLabel}</span>
      </button>
    )
  }

  return (
    <button
      type="button"
      className={`wf-alt-node-row wf-alt-node-row--${variant} ${runStatus ? `is-${runStatus}` : ''}`}
      onClick={() => onSelect?.(node.id)}
      style={{ '--layer-color': layer.color || 'var(--wf-accent)' }}
    >
      <span className="wf-alt-node-index">{index + 1}</span>
      <span className="wf-alt-node-icon">{meta.icon || '•'}</span>
      <span className="wf-alt-node-body">
        <strong>{label}</strong>
        <small>{meta.description}</small>
        <span className="wf-alt-node-meta">
          {layer.label && <em>{layer.label}</em>}
          {outLabel && <code>→ {outLabel}</code>}
          {config.model_override ? <code>模型 · {config.model_override}</code> : (meta.agent && <code>模型 · 全局默认</code>)}
        </span>
      </span>
      {meta.agent && <span className="wf-alt-node-tag">{meta.agent}</span>}
      {runStatus === 'active' && <span className="wf-alt-node-status">执行中</span>}
      {runStatus === 'done' && <span className="wf-alt-node-status is-done">完成</span>}
    </button>
  )
}

export default function WorkflowAlternateViews({
  workflow,
  view,
  onSelectNode,
  activeNodeId = '',
  doneNodeIds = [],
  compact = false,
}) {
  const ordered = buildOrderedNodes(workflow)
  const doneSet = new Set(doneNodeIds || [])
  const agentCount = ordered.filter((n) => NODE_TYPES[n.type]?.agent).length

  const statusFor = (id) => {
    if (id === activeNodeId) return 'active'
    if (doneSet.has(id)) return 'done'
    return ''
  }

  if (!ordered.length) {
    return (
      <div className="wf-alt-view wf-alt-view--empty">
        <p>策略暂无 Agent</p>
        <span>{COPY.dragFromLibrary}</span>
      </div>
    )
  }

  const header = (
    <header className="wf-alt-view-head">
      <span>共 {ordered.length} 个节点</span>
      <span>{agentCount} 个 Agent 节点</span>
      <span>{workflow?.edges?.length || 0} 条连线</span>
    </header>
  )

  if (view === 'timeline') {
    return (
      <div className={`wf-alt-view wf-alt-view--timeline ${compact ? 'wf-alt-view--compact' : ''}`}>
        {header}
        <div className="wf-timeline-track">
          {ordered.map((node, i) => (
            <div key={node.id} className="wf-timeline-step">
              <div className="wf-timeline-rail">
                <span className={`wf-timeline-dot ${statusFor(node.id) ? `is-${statusFor(node.id)}` : ''}`} />
                {i < ordered.length - 1 && <span className="wf-timeline-line" />}
              </div>
              <NodeRow node={node} index={i} variant="timeline" onSelect={onSelectNode} runStatus={statusFor(node.id)} />
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className={`wf-alt-view wf-alt-view--list ${compact ? 'wf-alt-view--compact' : ''}`}>
      {header}
      <div className="wf-alt-list-table">
        <div className="wf-alt-list-head" aria-hidden>
          <span>#</span>
          <span>节点</span>
          <span>类型</span>
          <span>状态</span>
        </div>
        {ordered.map((node, i) => (
          <NodeRow key={node.id} node={node} index={i} variant="list" onSelect={onSelectNode} runStatus={statusFor(node.id)} />
        ))}
      </div>
    </div>
  )
}
