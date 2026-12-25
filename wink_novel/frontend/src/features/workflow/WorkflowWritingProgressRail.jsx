import { useMemo } from 'react'
import { NODE_TYPES } from './nodeRegistry'
import { aggregateRunInsights } from './WorkflowRunInsights'
import './workflow.css'

function buildOrderedNodes(workflow) {
  const nodes = workflow?.nodes || []
  const edges = workflow?.edges || []
  if (!nodes.length) return []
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

function nodeStatus(nodeId, run) {
  if (!nodeId || !run) return 'pending'
  if (run.errorNodeId === nodeId) return 'error'
  if ((run.activeNodeIds || []).includes(nodeId) || run.activeNodeId === nodeId) return 'active'
  if ((run.doneNodeIds || []).includes(nodeId)) return 'done'
  const mapped = run.nodeRunMap?.[nodeId]?.status
  if (mapped === 'active' || mapped === 'done' || mapped === 'error') return mapped
  return run.running || run.hasRunData ? 'pending' : ''
}

export default function WorkflowWritingProgressRail({
  workflow = null,
  run = null,
  stageMessage = '',
  runSummary = null,
  onOpenPanel,
  className = '',
}) {
  const ordered = useMemo(() => buildOrderedNodes(workflow), [workflow])
  const insights = useMemo(
    () => aggregateRunInsights(run?.events || [], workflow),
    [run?.events, workflow],
  )

  const active = useMemo(() => {
    const id = run?.activeNodeId || run?.activeNodeIds?.[0] || ''
    if (!id) return { id: '', label: '' }
    const node = (workflow?.nodes || []).find((n) => n.id === id)
    const meta = NODE_TYPES[node?.type] || {}
    return { id, label: node?.data?.label || meta.label || id }
  }, [run?.activeNodeId, run?.activeNodeIds, workflow])

  const total = ordered.length || 0
  const doneCount = insights.doneCount || (run?.doneNodeIds || []).length
  const running = !!run?.running
  const hasError = !!run?.errorNodeId || !!run?.lastErrorMessage || runSummary?.status === 'error'
  const pct = total > 0 ? Math.min(100, Math.round((doneCount / total) * 100)) : (running ? 8 : (runSummary ? 100 : 0))

  if (!ordered.length && !run?.hasRunData && !running && !runSummary) return null

  let statusText = '记录'
  let titleText = '工作流运行记录'
  let detailText = '点击打开运行画布'

  if (running) {
    statusText = '执行中'
    titleText = runSummary?.chapter ? `第 ${runSummary.chapter} 章生成中` : '工作流执行中'
    detailText = stageMessage || active.label || '点击打开画布查看节点进度'
  } else if (runSummary) {
    statusText = runSummary.status === 'error' ? '失败' : runSummary.status === 'stopped' ? '已停止' : '成功'
    titleText = runSummary.title || (runSummary.chapter
      ? `第 ${runSummary.chapter} 章运行${runSummary.status === 'error' ? '失败' : '成功'}`
      : '上次工作流运行')
    detailText = runSummary.detail || (runSummary.status === 'error'
      ? '点击打开画布查看失败节点'
      : '点击打开画布回看节点详情')
  } else if (hasError) {
    statusText = '失败'
    titleText = '工作流运行失败'
    detailText = run?.lastErrorMessage || '点击打开画布查看详情'
  } else {
    statusText = '成功'
    titleText = '工作流运行完成'
    detailText = stageMessage || '点击打开画布回看'
  }

  return (
    <div
      className={[
        'wf-writing-rail',
        running ? 'is-running' : '',
        hasError || runSummary?.status === 'error' ? 'is-error' : '',
        !running && runSummary?.status === 'success' ? 'is-success' : '',
        !running && runSummary?.status === 'stopped' ? 'is-stopped' : '',
        className,
      ].filter(Boolean).join(' ')}
    >
      <button
        type="button"
        className="wf-writing-rail-hit"
        onClick={() => onOpenPanel?.(active.id || '')}
        title="打开运行画布"
      >
        <span
          className={[
            'wf-writing-rail-dot',
            running ? 'is-on' : '',
            (hasError || runSummary?.status === 'error') ? 'is-err' : '',
            (!running && runSummary?.status === 'success') ? 'is-ok' : '',
          ].filter(Boolean).join(' ')}
          aria-hidden
        />
        <span className="wf-writing-rail-status">{statusText}</span>
        <span className="wf-writing-rail-sep" aria-hidden />
        <span className="wf-writing-rail-copy">
          <strong>{titleText}</strong>
          <em>{detailText}</em>
        </span>
        <span className="wf-writing-rail-progress" aria-hidden>
          <i style={{ width: `${pct}%` }} />
        </span>
        <span className="wf-writing-rail-count">
          {doneCount}<em>/{total || '—'}</em>
        </span>
      </button>

      {ordered.length > 0 && (
        <div className="wf-writing-rail-steps" role="list" aria-label="节点进度">
          {ordered.map((node) => {
            const status = nodeStatus(node.id, run)
            const meta = NODE_TYPES[node.type] || {}
            const label = node.data?.label || meta.label || node.type
            return (
              <button
                key={node.id}
                type="button"
                role="listitem"
                className={`wf-writing-rail-step is-${status || 'idle'}`}
                title={label}
                aria-label={label}
                onClick={() => onOpenPanel?.(node.id)}
              />
            )
          })}
        </div>
      )}

      <div className="wf-writing-rail-actions">
        <button
          type="button"
          className="wf-writing-rail-btn is-primary"
          onClick={() => onOpenPanel?.(active.id || '')}
        >
          打开画布
        </button>
      </div>
    </div>
  )
}
