import { useMemo } from 'react'
import { NODE_TYPES } from './nodeRegistry'
import WorkflowMiniNodeCard from './WorkflowMiniNodeCard'

const NODE_W = 260
const NODE_H = 168

function computeLayout(nodes, edges, viewW, viewH) {
  const list = nodes || []
  if (!list.length) {
    return { boxes: [], edges: [], viewW, viewH }
  }

  const xs = list.map((n) => n.position?.x ?? 0)
  const ys = list.map((n) => n.position?.y ?? 0)
  const minX = Math.min(...xs)
  const minY = Math.min(...ys)
  const maxX = Math.max(...list.map((n) => (n.position?.x ?? 0) + NODE_W))
  const maxY = Math.max(...list.map((n) => (n.position?.y ?? 0) + NODE_H))
  const bw = Math.max(maxX - minX, NODE_W)
  const bh = Math.max(maxY - minY, NODE_H)
  const pad = 24
  const scale = Math.min((viewW - pad * 2) / bw, (viewH - pad * 2) / bh, 1)
  const scaledW = bw * scale
  const scaledH = bh * scale
  const ox = (viewW - scaledW) / 2
  const oy = (viewH - scaledH) / 2

  const boxes = list.map((n) => {
    const meta = NODE_TYPES[n.type] || {}
    const x = ox + ((n.position?.x ?? 0) - minX) * scale
    const y = oy + ((n.position?.y ?? 0) - minY) * scale
    const w = NODE_W * scale
    const h = NODE_H * scale
    return {
      id: n.id,
      x,
      y,
      w,
      h,
      scale,
      outX: x + w,
      outY: y + h / 2,
      inX: x,
      inY: y + h / 2,
      nodeType: n.type,
      label: n.data?.label || meta.label || n.type,
      config: n.config || {},
    }
  })

  const byId = Object.fromEntries(boxes.map((b) => [b.id, b]))
  const edgeLines = (edges || []).map((e, i) => {
    const s = byId[e.source]
    const t = byId[e.target]
    if (!s || !t) return null
    const mx = (s.outX + t.inX) / 2
    return {
      id: e.id || `e-${i}`,
      d: `M ${s.outX} ${s.outY} C ${mx} ${s.outY}, ${mx} ${t.inY}, ${t.inX} ${t.inY}`,
    }
  }).filter(Boolean)

  return { boxes, edges: edgeLines, viewW, viewH }
}

export default function WorkflowSnippetCanvasPreview({
  workflow,
  height = 168,
  className = '',
  emptyLabel = '空片段',
  selectedNodeId = '',
  onNodeSelect,
  interactive = false,
}) {
  const viewW = 560
  const viewH = height

  const layout = useMemo(
    () => computeLayout(workflow?.nodes, workflow?.edges, viewW, viewH),
    [workflow?.nodes, workflow?.edges, viewW, viewH],
  )

  if (!layout.boxes.length) {
    return (
      <div
        className={`wf-snippet-canvas-preview wf-snippet-canvas-preview--empty ${className}`.trim()}
        style={{ height: viewH }}
        onClick={() => onNodeSelect?.('')}
      >
        <span>{emptyLabel}</span>
      </div>
    )
  }

  return (
    <div
      className={`wf-snippet-canvas-preview ${interactive ? 'is-interactive' : ''} ${className}`.trim()}
      style={{ height: viewH }}
      aria-hidden={interactive ? undefined : true}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        onNodeSelect?.('')
      }}
    >
      <svg
        className="wf-snippet-canvas-edges"
        viewBox={`0 0 ${viewW} ${viewH}`}
        preserveAspectRatio="xMidYMid meet"
      >
        {layout.edges.map((e) => (
          <path
            key={e.id}
            d={e.d}
            fill="none"
            stroke="var(--wf-edge, #a78bfa)"
            strokeOpacity="0.72"
            strokeWidth="2"
            strokeLinecap="round"
          />
        ))}
      </svg>
      <div className="wf-snippet-canvas-nodes">
        {layout.boxes.map((box) => (
          <div
            key={box.id}
            className={[
              'wf-snippet-preview-node-wrap',
              interactive ? 'is-clickable' : '',
              selectedNodeId === box.id ? 'is-selected' : '',
            ].filter(Boolean).join(' ')}
            style={{
              left: box.x,
              top: box.y,
              width: box.w,
              height: box.h,
            }}
            onClick={() => onNodeSelect?.(box.id)}
          >
            <div
              className="wf-snippet-preview-node-scale"
              style={{
                transform: `scale(${box.scale})`,
                width: NODE_W,
                height: NODE_H,
              }}
            >
              <WorkflowMiniNodeCard
                nodeType={box.nodeType}
                label={box.label}
                config={box.config}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
