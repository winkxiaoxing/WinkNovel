import { useMemo } from 'react'
import { NODE_LAYERS, NODE_TYPES } from './nodeRegistry'
import { COPY } from './workflowCopy'
import useStickScrollBottom from './useStickScrollBottom'

function parseTs(ts) {
  if (!ts) return null
  const t = new Date(ts).getTime()
  return Number.isNaN(t) ? null : t
}

function fmtDuration(ms) {
  if (ms == null) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`
}

/**
 * 从 SSE 事件流聚合每个节点的执行指标：
 * 首个 progress/delta = 开始，step_done = 结束；delta 字符数 = 产出量
 */
export function aggregateRunInsights(events, workflow, nodeRunMap = null, running = false) {
  const nodeById = {}
  for (const n of workflow?.nodes || []) nodeById[n.id] = n

  const perNode = new Map()
  let firstTs = null
  let lastTs = null
  let errorCount = 0
  let doneEvent = null

  for (const ev of events || []) {
    const ts = parseTs(ev?.ts)
    if (ts != null) {
      if (firstTs == null) firstTs = ts
      lastTs = ts
    }
    const nid = ev?.workflow_node || ''
    if (ev?.type === 'done') doneEvent = ev
    if (ev?.type === 'error') errorCount += 1
    if (!nid) continue

    if (!perNode.has(nid)) {
      const node = nodeById[nid]
      const meta = node ? (NODE_TYPES[node.type] || {}) : {}
      perNode.set(nid, {
        nodeId: nid,
        label: node?.data?.label || meta.label || nid,
        layer: meta.layer || 'creation',
        agent: meta.agent || '',
        startTs: null,
        endTs: null,
        durationMs: null,
        chars: 0,
        deltas: 0,
        status: 'pending',
        message: '',
      })
    }
    const rec = perNode.get(nid)
    if (ev.type === 'progress' || ev.type === 'delta') {
      if (rec.startTs == null && ts != null) rec.startTs = ts
      if (rec.status === 'pending') rec.status = 'active'
    }
    if (ev.type === 'delta' && ev.delta) {
      const len = String(ev.delta).length
      rec.chars += len
      rec.deltas += 1
    }
    if (ev.type === 'step_done') {
      if (ts != null) {
        rec.endTs = ts
        if (rec.startTs == null) rec.startTs = ts
        rec.durationMs = ev.duration_ms != null ? Number(ev.duration_ms) : rec.endTs - rec.startTs
      } else if (ev.duration_ms != null) {
        rec.durationMs = Number(ev.duration_ms)
      }
      rec.status = 'done'
      rec.message = ev.message || rec.message
    }
    if (ev.type === 'error') {
      rec.status = 'error'
      rec.message = ev.message || rec.message
    }
  }

  for (const [rawNodeId, state] of Object.entries(nodeRunMap || {})) {
    const nodeId = String(rawNodeId || '').trim()
    if (!nodeId || !state) continue
    if (!perNode.has(nodeId)) {
      const node = nodeById[nodeId]
      const meta = node ? (NODE_TYPES[node.type] || {}) : {}
      perNode.set(nodeId, {
        nodeId,
        label: node?.data?.label || meta.label || nodeId,
        layer: meta.layer || 'creation',
        agent: meta.agent || '',
        startTs: null,
        endTs: null,
        durationMs: null,
        chars: 0,
        deltas: 0,
        status: 'pending',
        message: '',
      })
    }
    const rec = perNode.get(nodeId)
    const outputLength = String(state.output || '').length
    rec.chars = Math.max(rec.chars, outputLength)
    rec.deltas = Math.max(rec.deltas, Number(state.deltaCount || 0))
    if (state.message || state.error) rec.message = String(state.error || state.message)
    if (['active', 'done', 'error'].includes(state.status)) rec.status = state.status
  }

  const rows = [...perNode.values()]
  const maxDuration = rows.reduce((m, r) => Math.max(m, r.durationMs || 0), 0)
  const doneRows = rows.filter((r) => r.status === 'done')

  return {
    rows,
    maxDuration,
    totalMs: firstTs != null && (lastTs != null || running) ? (running ? Date.now() : lastTs) - firstTs : null,
    totalChars: rows.reduce((sum, row) => sum + row.chars, 0),
    errorCount,
    doneCount: doneRows.length,
    finished: !!doneEvent,
    doneMessage: doneEvent?.message || '',
    slowest: rows.reduce((acc, r) => ((r.durationMs || 0) > (acc?.durationMs || 0) ? r : acc), null),
  }
}

export default function WorkflowRunInsights({
  events = [],
  nodeRunMap = null,
  workflow = null,
  running = false,
  onSelectNode,
  compactEmpty = false,
}) {
  const insights = useMemo(
    () => aggregateRunInsights(events, workflow, nodeRunMap, running),
    [events, workflow, nodeRunMap, running],
  )
  const scrollRef = useStickScrollBottom(
    [insights.rows.length, insights.doneCount, insights.totalChars, insights.errorCount, running],
    { smooth: true },
  )
  const totalNodes = workflow?.nodes?.length || 0

  if (!insights.rows.length && !running) {
    if (compactEmpty) {
      return (
        <div className="wf-dock-panel-empty">
          <span aria-hidden>·</span>
          <p>试运行后显示概览</p>
        </div>
      )
    }
    return (
      <div className="wf-run-insights wf-run-insights--empty">
        <p>暂无运行数据</p>
        <span>试运行策略后，每个 Agent 的耗时、产出与瓶颈分析将显示在此</span>
      </div>
    )
  }

  const progressPct = totalNodes > 0 ? Math.round((insights.doneCount / totalNodes) * 100) : 0

  return (
    <div className="wf-run-insights" ref={scrollRef}>
      <div className="wf-run-insights-summary">
        <div className="wf-run-insights-kpi">
          <span>执行进度</span>
          <strong>{insights.doneCount}<em>/{totalNodes || '—'}</em></strong>
          <div className="wf-run-insights-kpi-bar"><span style={{ width: `${progressPct}%` }} /></div>
        </div>
        <div className="wf-run-insights-kpi">
          <span>总耗时</span>
          <strong>{fmtDuration(insights.totalMs)}</strong>
        </div>
        <div className="wf-run-insights-kpi">
          <span>产出字符</span>
          <strong>{insights.totalChars.toLocaleString()}</strong>
        </div>
        <div className="wf-run-insights-kpi">
          <span>瓶颈节点</span>
          <strong className="wf-run-insights-kpi-text">
            {insights.slowest?.durationMs ? insights.slowest.label : '—'}
          </strong>
        </div>
        <div className={`wf-run-insights-kpi ${insights.errorCount ? 'is-error' : ''}`}>
          <span>失败</span>
          <strong>{insights.errorCount}</strong>
        </div>
      </div>

      <div className="wf-run-insights-rows">
        {insights.rows.map((r) => {
          const layer = NODE_LAYERS[r.layer] || {}
          const widthPct = insights.maxDuration > 0 && r.durationMs != null
            ? Math.max(4, Math.round((r.durationMs / insights.maxDuration) * 100))
            : 0
          return (
            <button
              key={r.nodeId}
              type="button"
              className={`wf-run-insights-row is-${r.status}`}
              style={{ '--layer-color': layer.color || 'var(--wf-accent)' }}
              onClick={() => onSelectNode?.(r.nodeId)}
              title={r.message || r.label}
            >
              <span className="wf-run-insights-row-dot" />
              <span className="wf-run-insights-row-label">
                <strong>{r.label}</strong>
                {r.agent && <em>{r.agent}</em>}
              </span>
              <span className="wf-run-insights-row-bar">
                {widthPct > 0 && <span style={{ width: `${widthPct}%` }} />}
                {r.status === 'active' && <span className="wf-run-insights-row-bar-live" />}
              </span>
              <span className="wf-run-insights-row-duration">{fmtDuration(r.durationMs)}</span>
              <span className="wf-run-insights-row-chars">
                {r.chars > 0 ? `${r.chars.toLocaleString()} 字` : '—'}
              </span>
            </button>
          )
        })}
        {running && !insights.rows.length && (
          compactEmpty ? <div className="wf-dock-panel-empty"><span aria-hidden>·</span><p>{COPY.waitingAgent}</p></div> : <p className="wf-dock-empty">{COPY.waitingAgent}</p>
        )}
      </div>
    </div>
  )
}
