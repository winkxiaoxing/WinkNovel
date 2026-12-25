import { useMemo } from 'react'
import { NODE_LAYERS, NODE_TYPES } from './nodeRegistry'

const EDGE_DASH_PATTERNS = {
  dashed: '7 5',
  dotted: '1.5 5',
  loose: '12 8',
}

function layoutNodes(nodes, edges, width, height, rich = false) {
  const list = nodes || []
  if (!list.length) return []
  const order = []
  const indegree = {}
  const adj = {}
  list.forEach((n) => {
    indegree[n.id] = 0
    adj[n.id] = []
  })
  ;(edges || []).forEach((e) => {
    if (e.source in indegree && e.target in indegree) {
      adj[e.source].push(e.target)
      indegree[e.target] += 1
    }
  })
  const q = list.filter((n) => indegree[n.id] === 0).map((n) => n.id)
  while (q.length) {
    const id = q.shift()
    order.push(id)
    adj[id].forEach((t) => {
      indegree[t] -= 1
      if (indegree[t] === 0) q.push(t)
    })
  }
  if (order.length !== list.length) {
    list.forEach((n) => { if (!order.includes(n.id)) order.push(n.id) })
  }
  const pad = rich ? 14 : 8
  const stepX = list.length > 1 ? (width - pad * 2) / (list.length - 1) : 0
  const byId = Object.fromEntries(list.map((n) => [n.id, n]))
  const r = rich ? 8 : 6
  return order.map((id, i) => {
    const n = byId[id]
    const meta = NODE_TYPES[n.type] || {}
    const layer = NODE_LAYERS[meta.layer] || {}
    const x = pad + i * stepX
    const y = height / 2
    return {
      id,
      x,
      y,
      r,
      color: layer.color || '#8b5cf6',
      icon: meta.icon || '•',
      label: meta.label || n.type,
    }
  })
}

export default function WorkflowMiniPreview({
  workflow,
  width = 120,
  height = 72,
  className = '',
  variant = 'default',
  fluid = false,
}) {
  const rich = variant === 'rich'
  const layoutWidth = fluid ? 400 : width
  const points = useMemo(
    () => layoutNodes(workflow?.nodes, workflow?.edges, layoutWidth, height, rich),
    [workflow?.nodes, workflow?.edges, layoutWidth, height, rich],
  )

  const nodeById = useMemo(
    () => Object.fromEntries(points.map((p) => [p.id, p])),
    [points],
  )

  const gradId = useMemo(() => `wf-mini-bg-${layoutWidth}-${height}-${rich ? 'r' : 'd'}`, [layoutWidth, height, rich])

  if (!points.length) {
    return (
      <div
        className={`wf-mini-preview wf-mini-preview--empty ${rich ? 'wf-mini-preview--rich' : ''} ${fluid ? 'wf-mini-preview--fluid' : ''} ${className}`.trim()}
        style={fluid ? { height } : { width, height }}
      >
        <span>{rich ? '空白画布' : '空'}</span>
      </div>
    )
  }

  return (
    <svg
      className={`wf-mini-preview ${rich ? 'wf-mini-preview--rich' : ''} ${fluid ? 'wf-mini-preview--fluid' : ''} ${className}`.trim()}
      width={fluid ? '100%' : width}
      height={height}
      viewBox={`0 0 ${layoutWidth} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="color-mix(in srgb, var(--wf-accent) 14%, transparent)" />
          <stop offset="55%" stopColor="color-mix(in srgb, #6366f1 8%, transparent)" />
          <stop offset="100%" stopColor="transparent" />
        </linearGradient>
      </defs>
      <rect
        width={layoutWidth}
        height={height}
        rx={rich ? 16 : 8}
        fill={`url(#${gradId})`}
        stroke="color-mix(in srgb, var(--wf-border) 70%, transparent)"
        strokeWidth="1"
      />
      {(workflow?.edges || []).map((e) => {
        const s = nodeById[e.source]
        const t = nodeById[e.target]
        if (!s || !t) return null
        const data = e.data || {}
        const customWidth = Number(data.strokeWidth)
        const customOpacity = Number(data.strokeOpacity)
        return (
          <line
            key={e.id || `${e.source}-${e.target}`}
            x1={s.x}
            y1={s.y}
            x2={t.x}
            y2={t.y}
            stroke={data.strokeColor || 'color-mix(in srgb, var(--wf-accent) 55%, #6366f1)'}
            strokeWidth={customWidth > 0 ? customWidth : (rich ? 2 : 1.5)}
            strokeOpacity={customOpacity > 0 ? Math.min(1, Math.max(0.15, customOpacity)) : (rich ? 0.55 : 0.45)}
            strokeDasharray={EDGE_DASH_PATTERNS[data.dashStyle]}
            strokeLinecap="round"
          />
        )
      })}
      {points.map((p) => (
        <g key={p.id}>
          <circle cx={p.x} cy={p.y} r={p.r + (rich ? 4 : 3)} fill={p.color} opacity="0.12" />
          <circle cx={p.x} cy={p.y} r={p.r} fill={p.color} opacity="0.95" />
          <circle cx={p.x} cy={p.y} r={p.r + (rich ? 5 : 3)} fill="none" stroke={p.color} strokeWidth="1.2" opacity="0.4" />
          {rich && (
            <text
              x={p.x}
              y={p.y + p.r + 12}
              textAnchor="middle"
              fontSize="8"
              fill="var(--wf-text-muted, #64748b)"
              opacity="0.85"
            >
              {(p.label || '').slice(0, 4)}
            </text>
          )}
        </g>
      ))}
    </svg>
  )
}
