import { useMemo } from 'react'
import { reconcileProcessTimelineItems } from '../../components/SystemProcessTimeline'
import { NODE_TYPES } from './nodeRegistry'

function stepLabel(step, workflowNode) {
  if (workflowNode) {
    const byNode = Object.values(NODE_TYPES).find((m) => m.step === step)
    if (byNode) return byNode.label
  }
  const map = {
    start: '开始',
    volume_outline: '卷纲',
    block_outline: '块纲',
    write: '正文写作',
    refine: '润色',
    quality_check: '逻辑检验',
    state_update: '状态更新',
    snapshot: '快照',
    condition: '条件分支',
    loop: '重写循环',
    gate: '人工确认',
    chapter_rewrite: '重写正文',
    done: '完成',
  }
  return map[step] || step || '处理中'
}

const STATUS_LABEL = {
  active: '执行中',
  done: '完成',
  error: '失败',
}

export default function WorkflowRunTimeline({
  events = [],
  workflow = null,
  running = false,
  className = '',
  compact = false,
  onSelectNode,
}) {
  const nodeLabelById = useMemo(() => {
    const m = {}
    for (const n of workflow?.nodes || []) {
      m[n.id] = n.data?.label || NODE_TYPES[n.type]?.label || n.type
    }
    return m
  }, [workflow])

  const items = useMemo(() => {
    const rows = []
    for (const ev of events) {
      const t = String(ev?.type || '')
      const step = String(ev?.step || '')
      const nodeId = ev?.workflow_node || ''
      if (t === 'delta') continue
      if (t === 'progress') {
        rows.push({
          id: `${step}-${nodeId}-${rows.length}`,
          step,
          nodeId,
          label: nodeLabelById[nodeId] || stepLabel(step, nodeId),
          message: ev.message || '',
          status: 'active',
          ts: ev.ts,
          duration_ms: ev.duration_ms,
          type: t,
        })
      } else if (t === 'step_done') {
        rows.push({
          id: `${step}-${nodeId}-done-${rows.length}`,
          step,
          nodeId,
          label: nodeLabelById[nodeId] || stepLabel(step, nodeId),
          message: ev.message || '',
          status: 'done',
          ts: ev.ts,
          duration_ms: ev.duration_ms,
          type: t,
        })
      } else if (t === 'error') {
        rows.push({
          id: `err-${rows.length}`,
          step,
          nodeId,
          label: stepLabel(step, nodeId),
          message: ev.message || '失败',
          status: 'error',
          ts: ev.ts,
          type: t,
        })
      } else if (t === 'done') {
        rows.push({
          id: `done-${rows.length}`,
          step: 'done',
          label: '完成',
          message: ev.message || '',
          status: 'done',
          ts: ev.ts,
          type: t,
        })
      }
    }
    const normalized = reconcileProcessTimelineItems(rows)
    return compact ? normalized.slice(-8) : normalized
  }, [events, nodeLabelById, compact])

  const stats = useMemo(() => {
    const done = items.filter((i) => i.status === 'done').length
    const errors = items.filter((i) => i.status === 'error').length
    return { total: items.length, done, errors }
  }, [items])

  if (!items.length && !running) {
    return null
  }

  return (
    <div className={`workflow-run-timeline ${compact ? 'is-compact' : ''} ${className}`.trim()}>
      {!compact && (
        <header className="wf-log-structured-head">
          <h4>工作流执行</h4>
          <span>{stats.done}/{stats.total} 步完成{stats.errors > 0 ? ` · ${stats.errors} 失败` : ''}</span>
        </header>
      )}
      <table className="wf-log-table-grid">
        <thead>
          <tr>
            <th>状态</th>
            <th>节点</th>
            <th>步骤</th>
            <th>消息</th>
            <th>耗时</th>
            <th>时间</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr
              key={item.id}
              className={`wf-log-table-row is-${item.status} ${item.nodeId && onSelectNode ? 'is-clickable' : ''}`}
              title={item.nodeId && onSelectNode ? `${item.message || ''}（点击定位节点）` : (item.message || '')}
              onClick={() => item.nodeId && onSelectNode?.(item.nodeId)}
            >
              <td><span className={`wf-log-status-badge is-${item.status}`}>{STATUS_LABEL[item.status] || item.status}</span></td>
              <td>{item.nodeId ? (nodeLabelById[item.nodeId] || item.nodeId) : '—'}</td>
              <td><code>{item.step || '—'}</code></td>
              <td className="wf-log-table-msg">{item.message || '—'}</td>
              <td>{item.duration_ms != null ? `${item.duration_ms}ms` : '—'}</td>
              <td>{item.ts ? String(item.ts).slice(11, 19) : '—'}</td>
            </tr>
          ))}
          {running && !items.length && (
            <tr className="wf-log-table-row is-active">
              <td><span className="wf-log-status-badge is-active">准备中</span></td>
              <td colSpan={5}>等待首个节点开始执行…</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

export { stepLabel }
