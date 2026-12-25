import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
} from 'd3-force'
import { ASSET_ROOT_GROUPS } from './workflowAssetRootGroups'
import { loadUniverseData } from './universeGraphBuilder'

/* Apple 风柔和配色 */
const TYPE_STYLE = {
  core: { color: '#6366f1', label: '中枢', fill: '#6366f1' },
  function: { color: '#8b5cf6', label: '功能域', fill: '#8b5cf6' },
  novel: { color: '#ff9500', label: '小说', fill: '#ff9500' },
  workflow: { color: '#007aff', label: '工作流', fill: '#007aff' },
  group: { color: '#34c759', label: '分组', fill: '#34c759' },
  asset: { color: '#5ac8fa', label: '资产', fill: '#5ac8fa' },
}

const RELATION_LABEL = {
  clusters: '聚类',
  powers: '驱动',
  creates: '创作',
  drives: '绑定',
  fuels: '注入',
  stores: '存储',
  contains: '包含',
  organizes: '组织',
}

const RADIUS = {
  core: 7,
  function: 5.5,
  novel: 5,
  workflow: 5,
  group: 4.5,
  asset: 4,
}

const LEGEND_TYPES = ['core', 'function', 'novel', 'workflow', 'group', 'asset']

const FN_ANGLES = Object.fromEntries(
  ASSET_ROOT_GROUPS.map((g, i) => [g.id, (i / ASSET_ROOT_GROUPS.length) * Math.PI * 2 - Math.PI / 2]),
)

function nodeRadius(node) {
  return RADIUS[node.type] || 10
}

function clusterTarget(node, radius = 180) {
  if (node.type === 'core') return { x: 0, y: 0 }
  if (node.type === 'function') {
    const a = FN_ANGLES[node.rootGroup || node.ref] ?? 0
    return { x: Math.cos(a) * 72, y: Math.sin(a) * 72 }
  }
  const root = node.rootGroup || 'write'
  const a = FN_ANGLES[root] ?? 0
  const dist = node.type === 'asset' ? radius * 0.65 : radius * 0.5
  const jitter = ((node.id?.length || 0) % 7) * 6 - 18
  return {
    x: Math.cos(a) * dist + jitter,
    y: Math.sin(a) * dist + jitter * 0.5,
  }
}

function getLinkPath(s, t, curvature = 0) {
  const sx = s.x || 0
  const sy = s.y || 0
  const tx = t.x || 0
  const ty = t.y || 0
  if (curvature === 0) return `M${sx},${sy} L${tx},${ty}`
  const dx = tx - sx
  const dy = ty - sy
  const dist = Math.sqrt(dx * dx + dy * dy) || 1
  const offset = Math.max(20, dist * 0.22) * curvature
  const cx = (sx + tx) / 2 + (-dy / dist) * offset
  const cy = (sy + ty) / 2 + (dx / dist) * offset
  return `M${sx},${sy} Q${cx},${cy} ${tx},${ty}`
}

function getLinkMidpoint(s, t, curvature = 0) {
  const sx = s.x || 0
  const sy = s.y || 0
  const tx = t.x || 0
  const ty = t.y || 0
  if (curvature === 0) return { x: (sx + tx) / 2, y: (sy + ty) / 2 }
  const dx = tx - sx
  const dy = ty - sy
  const dist = Math.sqrt(dx * dx + dy * dy) || 1
  const offset = Math.max(20, dist * 0.22) * curvature
  const cx = (sx + tx) / 2 + (-dy / dist) * offset
  const cy = (sy + ty) / 2 + (dx / dist) * offset
  return { x: 0.25 * sx + 0.5 * cx + 0.25 * tx, y: 0.25 * sy + 0.5 * cy + 0.25 * ty }
}

const DRAG_THRESHOLD = 3
const BASE_LINK_STRENGTH = 0.42
const DRAG_LINK_STRENGTH = 0.72
const BASE_VELOCITY_DECAY = 0.52
const DRAG_VELOCITY_DECAY = 0.22
const SETTLE_VELOCITY_DECAY = 0.58

function linkStretchMeta(s, t, ideal = 72) {
  const dx = (t.x || 0) - (s.x || 0)
  const dy = (t.y || 0) - (s.y || 0)
  const dist = Math.sqrt(dx * dx + dy * dy)
  const ratio = dist / ideal
  if (ratio > 1.2) return { cls: 'is-stretch', width: Math.min(2.2, 1 + (ratio - 1) * 0.8) }
  if (ratio > 1.06) return { cls: 'is-taut', width: 1.3 }
  return { cls: '', width: 1 }
}

function truncateLabel(text, max = 8) {
  const s = String(text || '')
  return s.length > max ? `${s.slice(0, max)}…` : s
}

export default function WorkflowUniverseView({
  templates,
  onOpenWorkflow,
  onGoTemplates,
  onCreateBlank,
  fnFilter = 'all',
}) {
  const wrapRef = useRef(null)
  const simRef = useRef(null)
  const linkForceRef = useRef(null)
  const nodesRef = useRef([])
  const linksRef = useRef([])
  const panRef = useRef(null)
  const dragRef = useRef(null)
  const draggingRef = useRef(false)
  const rafRef = useRef(null)

  const [size, setSize] = useState({ w: 900, h: 560 })
  const [graph, setGraph] = useState(null)
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)
  const tickThrottleRef = useRef(0)
  const [transform, setTransform] = useState({ x: 0, y: 0, k: 1 })
  const [focusId, setFocusId] = useState('')
  const [hoverId, setHoverId] = useState('')
  const [draggingId, setDraggingId] = useState('')
  const [showEdgeLabels, setShowEdgeLabels] = useState(false)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return undefined
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect?.width) setSize({ w: rect.width, h: Math.max(420, rect.height) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    loadUniverseData(templates)
      .then((g) => { if (!cancelled) setGraph(g) })
      .catch(() => { if (!cancelled) setGraph({ nodes: [], edges: [], stats: {} }) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [templates])

  const visibleGraph = useMemo(() => {
    if (!graph) return { nodes: [], edges: [] }

    const finalNodes = graph.nodes.filter((n) => {
      if (n.type === 'core') return true
      if (n.type === 'function') {
        if (fnFilter === 'all') return true
        return n.rootGroup === fnFilter || n.ref === fnFilter
      }
      if (fnFilter !== 'all') {
        if (n.type === 'novel' || n.type === 'group') return false
        return n.rootGroup === fnFilter
      }
      return true
    })

    const keepIds = new Set(finalNodes.map((n) => n.id))
    const edges = graph.edges.filter((e) => keepIds.has(e.source?.id || e.source) && keepIds.has(e.target?.id || e.target))
    return { nodes: finalNodes, edges }
  }, [graph, fnFilter])

  useEffect(() => {
    const { nodes, edges } = visibleGraph
    if (!nodes.length) {
      simRef.current?.stop()
      nodesRef.current = []
      linksRef.current = []
      setTick((t) => t + 1)
      return undefined
    }
    const prevPos = new Map(nodesRef.current.map((n) => [n.id, n]))
    const simNodes = nodes.map((n) => {
      const prev = prevPos.get(n.id)
      const target = clusterTarget(n)
      return {
        ...n,
        x: prev?.x ?? target.x + (Math.random() - 0.5) * 30,
        y: prev?.y ?? target.y + (Math.random() - 0.5) * 30,
      }
    })
    const core = simNodes.find((n) => n.type === 'core')
    if (core) {
      core.fx = 0
      core.fy = 0
    }
    for (const fn of simNodes.filter((n) => n.type === 'function')) {
      const t = clusterTarget(fn, 72)
      fn.fx = t.x
      fn.fy = t.y
    }
    const simLinks = edges.map((e) => ({
      ...e,
      source: e.source?.id || e.source,
      target: e.target?.id || e.target,
    }))
    nodesRef.current = simNodes
    linksRef.current = simLinks

    simRef.current?.stop()
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    const linkForce = forceLink(simLinks).id((d) => d.id).distance((l) => {
      const st = l.source.type
      const tt = l.target.type
      if (st === 'function' && tt === 'workflow') return 80
      if (st === 'core' && tt === 'function') return 100
      if (tt === 'asset') return 55
      return 90
    }).strength(BASE_LINK_STRENGTH)
    linkForceRef.current = linkForce

    const sim = forceSimulation(simNodes)
      .velocityDecay(BASE_VELOCITY_DECAY)
      .force('link', linkForce)
      .force('charge', forceManyBody().strength((d) => {
        if (draggingRef.current) return -180
        if (d.type === 'core') return -260
        if (d.type === 'function') return -160
        if (d.type === 'asset') return -40
        return -90
      }))
      .force('center', forceCenter(0, 0))
      .force('collide', forceCollide().radius((d) => nodeRadius(d) + 10))
      .force('x', forceX((d) => clusterTarget(d).x).strength((d) => {
        if (draggingRef.current) return 0.015
        return d.type === 'core' || d.type === 'function' ? 0 : 0.05
      }))
      .force('y', forceY((d) => clusterTarget(d).y).strength((d) => {
        if (draggingRef.current) return 0.015
        return d.type === 'core' || d.type === 'function' ? 0 : 0.05
      }))
      .on('tick', () => {
        const now = performance.now()
        const interval = draggingRef.current ? 8 : 24
        if (now - tickThrottleRef.current > interval) {
          tickThrottleRef.current = now
          setTick((t) => t + 1)
        }
      })
      .on('end', () => setTick((t) => t + 1))
    if (reduceMotion) {
      sim.stop()
      for (let i = 0; i < 280; i += 1) sim.tick()
      setTick((t) => t + 1)
    }
    simRef.current = sim
    return () => sim.stop()
  }, [visibleGraph])

  const stopDragLoop = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [])

  const startDragLoop = useCallback(() => {
    if (rafRef.current) return
    const loop = () => {
      if (!draggingRef.current) {
        rafRef.current = null
        return
      }
      const sim = simRef.current
      if (sim) {
        sim.tick()
        setTick((t) => t + 1)
      }
      rafRef.current = requestAnimationFrame(loop)
    }
    rafRef.current = requestAnimationFrame(loop)
  }, [])

  useEffect(() => () => stopDragLoop(), [stopDragLoop])

  const handleRefresh = useCallback(() => {
    for (const n of nodesRef.current) {
      n.fx = null
      n.fy = null
    }
    const core = nodesRef.current.find((n) => n.type === 'core')
    if (core) {
      core.fx = 0
      core.fy = 0
    }
    for (const fn of nodesRef.current.filter((n) => n.type === 'function')) {
      const t = clusterTarget(fn, 72)
      fn.fx = t.x
      fn.fy = t.y
    }
    linkForceRef.current?.strength(BASE_LINK_STRENGTH)
    simRef.current?.alpha(0.85).restart()
  }, [])

  const clientToGraph = useCallback((clientX, clientY) => {
    const el = wrapRef.current
    if (!el) return { x: 0, y: 0 }
    const rect = el.getBoundingClientRect()
    const centerX = size.w / 2 + transform.x
    const centerY = size.h / 2 + transform.y
    return {
      x: (clientX - rect.left - centerX) / transform.k,
      y: (clientY - rect.top - centerY) / transform.k,
    }
  }, [size.w, size.h, transform.x, transform.y, transform.k])

  const endNodeDrag = useCallback((moved) => {
    const d = dragRef.current
    if (!d) return
    const node = nodesRef.current.find((n) => n.id === d.nodeId)
    dragRef.current = null
    draggingRef.current = false
    setDraggingId('')
    stopDragLoop()

    linkForceRef.current?.strength(BASE_LINK_STRENGTH)
    const sim = simRef.current
    if (!sim) return

    if (moved && node) {
      node.fx = null
      node.fy = null
      sim.velocityDecay(SETTLE_VELOCITY_DECAY)
      sim.alphaTarget(0)
      sim.alpha(0.45).restart()
      setTimeout(() => {
        sim.velocityDecay(BASE_VELOCITY_DECAY)
      }, 600)
    } else {
      sim.alphaTarget(0)
    }
  }, [stopDragLoop])

  const onNodePointerDown = useCallback((e, node) => {
    e.stopPropagation()
    const { x, y } = clientToGraph(e.clientX, e.clientY)
    dragRef.current = {
      nodeId: node.id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      offsetX: (node.x || 0) - x,
      offsetY: (node.y || 0) - y,
      prevFx: node.fx,
      prevFy: node.fy,
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // ignore
    }
  }, [clientToGraph])

  const onNodePointerMove = useCallback((e, node) => {
    const d = dragRef.current
    if (!d || d.nodeId !== node.id) return

    const dx = e.clientX - d.startX
    const dy = e.clientY - d.startY
    if (!d.moved) {
      if (Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD) return
      d.moved = true
      draggingRef.current = true
      setDraggingId(node.id)
      setFocusId(node.id)
      linkForceRef.current?.strength(DRAG_LINK_STRENGTH)
      const sim = simRef.current
      if (sim) {
        sim.velocityDecay(DRAG_VELOCITY_DECAY)
        sim.alphaTarget(0.28).restart()
      }
      startDragLoop()
    }

    const { x, y } = clientToGraph(e.clientX, e.clientY)
    node.fx = x + d.offsetX
    node.fy = y + d.offsetY
  }, [clientToGraph, startDragLoop])

  const onNodePointerUp = useCallback((e, node) => {
    const d = dragRef.current
    if (!d || d.nodeId !== node.id) return

    const moved = d.moved
    endNodeDrag(moved)

    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // ignore
    }

    if (!moved) {
      setFocusId((prev) => (prev === node.id ? '' : node.id))
    }
  }, [endNodeDrag])

  const onNodeLostPointerCapture = useCallback((e, node) => {
    const d = dragRef.current
    if (!d || d.nodeId !== node.id) return
    endNodeDrag(d.moved)
  }, [endNodeDrag])

  const zoomBy = useCallback((factor) => {
    setTransform((t) => ({
      ...t,
      k: Math.min(3, Math.max(0.25, t.k * factor)),
    }))
  }, [])

  const onPointerDown = useCallback((e) => {
    if (e.button !== 0 || dragRef.current) return
    panRef.current = { x: e.clientX, y: e.clientY, tx: transform.x, ty: transform.y, moved: false }
  }, [transform])

  const onPointerMove = useCallback((e) => {
    if (dragRef.current) return
    const p = panRef.current
    if (!p) return
    const dx = e.clientX - p.x
    const dy = e.clientY - p.y
    if (Math.abs(dx) + Math.abs(dy) > 3) p.moved = true
    setTransform((t) => ({ ...t, x: p.tx + dx, y: p.ty + dy }))
  }, [])

  const onPointerUp = useCallback(() => {
    if (dragRef.current) return
    const p = panRef.current
    panRef.current = null
    if (p && !p.moved) setFocusId('')
  }, [])

  const onWheel = useCallback((e) => {
    e.preventDefault()
    setTransform((t) => {
      const k = Math.min(3, Math.max(0.25, t.k * (e.deltaY < 0 ? 1.08 : 0.92)))
      return { ...t, k }
    })
  }, [])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return undefined
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [onWheel])

  const focusNode = useMemo(
    () => {
      void tick
      return nodesRef.current.find((n) => n.id === focusId) || null
    },
    [focusId, tick],
  )

  const neighborIds = useMemo(() => {
    void tick
    const id = focusId || hoverId
    if (!id) return null
    const set = new Set([id])
    for (const l of linksRef.current) {
      const s = l.source?.id || l.source
      const t = l.target?.id || l.target
      if (s === id) set.add(t)
      if (t === id) set.add(s)
    }
    return set
  }, [focusId, hoverId, tick])

  const webNeighborIds = useMemo(() => {
    void tick
    if (!draggingId) return null
    const set = new Set([draggingId])
    for (const l of linksRef.current) {
      const s = l.source?.id || l.source
      const t = l.target?.id || l.target
      if (s === draggingId) set.add(t)
      if (t === draggingId) set.add(s)
    }
    return set
  }, [draggingId, tick])

  const typeCounts = useMemo(() => {
    const counts = {}
    for (const n of visibleGraph.nodes) {
      counts[n.type] = (counts[n.type] || 0) + 1
    }
    return counts
  }, [visibleGraph.nodes])

  const cx = size.w / 2 + transform.x
  const cy = size.h / 2 + transform.y
  const k = transform.k

  const isEmpty = !loading && (graph?.nodes?.length || 0) <= 1

  return (
    <div className="wf-universe-graph wf-universe-graph--apple">
      <div
        ref={wrapRef}
        className={`wf-universe-graph-stage wf-universe-graph-stage--apple ${loading ? 'is-loading' : ''} ${draggingId ? 'is-dragging' : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
        role="application"
        aria-label="创作宇宙图谱"
      >
        {!loading && !isEmpty && (
          <>
            <div className="wf-universe-graph-panel-head">
              <span className="wf-universe-graph-panel-title">创作关系图谱</span>
              <div className="wf-universe-graph-panel-tools">
                <label className="wf-universe-graph-toggle">
                  <input
                    type="checkbox"
                    checked={showEdgeLabels}
                    onChange={(e) => setShowEdgeLabels(e.target.checked)}
                  />
                  显示连线标签
                </label>
                <button type="button" className="wf-universe-tool-btn" onClick={handleRefresh}>
                  刷新布局
                </button>
                <div className="wf-universe-zoom-group">
                  <button type="button" className="wf-universe-zoom-btn" onClick={() => zoomBy(1.12)} aria-label="放大">+</button>
                  <button type="button" className="wf-universe-zoom-btn" onClick={() => zoomBy(0.89)} aria-label="缩小">−</button>
                </div>
                <button type="button" className="wf-universe-tool-btn" onClick={() => setTransform({ x: 0, y: 0, k: 1 })}>
                  复位
                </button>
              </div>
            </div>

            <svg className="wf-universe-graph-svg" width={size.w} height={size.h}>
              <defs>
                <filter id="wf-universe-node-glow" x="-100%" y="-100%" width="300%" height="300%">
                  <feDropShadow dx="0" dy="1" stdDeviation="1.5" floodColor="#000" floodOpacity="0.1" />
                </filter>
              </defs>
              <g transform={`translate(${cx}, ${cy}) scale(${k})`}>
                <g className="wf-universe-links">
                  {linksRef.current.map((l) => {
                    const s = l.source
                    const t = l.target
                    if (typeof s !== 'object' || typeof t !== 'object') return null
                    const dimmed = !draggingId && neighborIds && !(neighborIds.has(s.id) && neighborIds.has(t.id))
                    const active = focusId && neighborIds?.has(s.id) && neighborIds?.has(t.id)
                    const webActive = draggingId && (s.id === draggingId || t.id === draggingId)
                    const curvature = l.relation === 'drives' ? 0.22 : 0.08
                    const stretch = draggingId && webActive ? linkStretchMeta(s, t) : { cls: '', width: 1 }
                    return (
                      <path
                        key={l.id}
                        d={getLinkPath(s, t, curvature)}
                        fill="none"
                        style={webActive ? { strokeWidth: stretch.width } : undefined}
                        className={`wf-universe-link wf-universe-link--apple ${dimmed ? 'is-dim' : ''} ${active ? 'is-active' : ''} ${webActive ? 'is-web' : ''} ${stretch.cls}`}
                      />
                    )
                  })}
                </g>

                {showEdgeLabels && (
                  <g className="wf-universe-link-labels">
                    {linksRef.current.map((l) => {
                      const s = l.source
                      const t = l.target
                      if (typeof s !== 'object' || typeof t !== 'object') return null
                      const dimmed = !draggingId && neighborIds && !(neighborIds.has(s.id) && neighborIds.has(t.id))
                      const active = focusId && neighborIds?.has(s.id) && neighborIds?.has(t.id)
                      const webActive = draggingId && (s.id === draggingId || t.id === draggingId)
                      const curvature = l.relation === 'drives' ? 0.22 : 0.08
                      const mid = getLinkMidpoint(s, t, curvature)
                      const label = RELATION_LABEL[l.relation] || l.relation
                      return (
                        <g key={`lbl-${l.id}`} className={`${dimmed ? 'is-dim' : ''} ${active ? 'is-active' : ''} ${webActive ? 'is-web' : ''}`}>
                          <rect
                            x={mid.x - label.length * 5}
                            y={mid.y - 7}
                            width={label.length * 10}
                            height={14}
                            rx={7}
                            className="wf-universe-link-label-bg"
                          />
                          <text
                            x={mid.x}
                            y={mid.y + 1}
                            textAnchor="middle"
                            dominantBaseline="middle"
                            className="wf-universe-link-label-text"
                          >
                            {label}
                          </text>
                        </g>
                      )
                    })}
                  </g>
                )}

                <g className="wf-universe-nodes">
                  {nodesRef.current.map((n) => {
                    const style = TYPE_STYLE[n.type] || TYPE_STYLE.asset
                    const r = nodeRadius(n)
                    const dimmed = !draggingId && neighborIds && !neighborIds.has(n.id)
                    const active = n.id === focusId
                    const dragging = n.id === draggingId
                    const webNeighbor = draggingId && webNeighborIds?.has(n.id) && !dragging
                    const fill = n.color || style.fill
                    const label = truncateLabel(n.label, 10)
                    return (
                      <g
                        key={n.id}
                        transform={`translate(${n.x || 0}, ${n.y || 0})`}
                        className={`wf-universe-node wf-universe-node--apple is-${n.type} ${dimmed ? 'is-dim' : ''} ${active ? 'is-focus' : ''} ${dragging ? 'is-dragging' : ''} ${webNeighbor ? 'is-web-neighbor' : ''}`}
                        onPointerDown={(e) => onNodePointerDown(e, n)}
                        onPointerMove={(e) => onNodePointerMove(e, n)}
                        onPointerUp={(e) => onNodePointerUp(e, n)}
                        onLostPointerCapture={(e) => onNodeLostPointerCapture(e, n)}
                        onMouseEnter={() => setHoverId(n.id)}
                        onMouseLeave={() => setHoverId('')}
                        style={{ cursor: dragging ? 'grabbing' : 'grab', touchAction: 'none' }}
                      >
                        {dragging && webNeighborIds && [...webNeighborIds].filter((id) => id !== n.id).map((nid) => {
                          const nb = nodesRef.current.find((x) => x.id === nid)
                          if (!nb) return null
                          return (
                            <line
                              key={`web-${nid}`}
                              x1={0}
                              y1={0}
                              x2={(nb.x || 0) - (n.x || 0)}
                              y2={(nb.y || 0) - (n.y || 0)}
                              className="wf-universe-web-ray"
                            />
                          )
                        })}
                        {dragging && (
                          <circle r={r + 8} className="wf-universe-node-drag-ring" fill="none" />
                        )}
                        <circle
                          r={r}
                          fill={fill}
                          stroke="#fff"
                          strokeWidth={1.5}
                          filter="url(#wf-universe-node-glow)"
                          className={active || dragging ? 'is-highlight' : ''}
                        />
                        {(active || dragging) && (
                          <circle
                            r={r + 3}
                            fill="none"
                            stroke="#007aff"
                            strokeWidth={1.5}
                            opacity={dragging ? 0.7 : 0.5}
                          />
                        )}
                        <text
                          x={r + 5}
                          y={3}
                          textAnchor="start"
                          className="wf-universe-node-label wf-universe-node-label--apple"
                        >
                          {label}
                        </text>
                      </g>
                    )
                  })}
                </g>
              </g>
            </svg>

            <aside className="wf-universe-legend wf-universe-legend--apple" aria-label="节点类型图例">
              <span className="wf-universe-legend-title">节点类型</span>
              <div className="wf-universe-legend-items">
                {LEGEND_TYPES.filter((t) => typeCounts[t]).map((t) => (
                  <div key={t} className="wf-universe-legend-item">
                    <span
                      className="wf-universe-legend-dot"
                      style={{ background: TYPE_STYLE[t]?.fill }}
                    />
                    <span>{TYPE_STYLE[t]?.label}</span>
                  </div>
                ))}
              </div>
            </aside>
          </>
        )}

        {loading && (
          <div className="wf-universe-graph-boot wf-universe-graph-boot--apple">
            <span className="wf-universe-graph-boot-dot" />
            <span>构建星图中…</span>
          </div>
        )}

        {isEmpty && (
          <div className="wf-empty-hint wf-universe-graph-empty wf-universe-graph-empty--apple">
            <span className="wf-universe-graph-empty-icon" aria-hidden>❖</span>
            <p>你的宇宙还很安静</p>
            <span>创建第一本小说或安装一条工作流，星图会自动点亮</span>
            <div className="wf-universe-graph-empty-actions">
              <button type="button" className="wf-btn-raised wf-btn-raised--sm" onClick={onCreateBlank}>启动新工作流</button>
              <button type="button" className="wf-btn-ghost wf-btn-ghost--sm" onClick={onGoTemplates}>浏览模板商店</button>
            </div>
          </div>
        )}

        {focusNode && (
          <aside className="wf-universe-detail wf-universe-detail--apple" aria-label="节点详情">
            <header className="wf-universe-detail-header">
              <div className="wf-universe-detail-head">
                <strong className="wf-universe-detail-title">{focusNode.label}</strong>
                <span className="wf-universe-detail-sub">{TYPE_STYLE[focusNode.type]?.label}{focusNode.sub ? ` · ${focusNode.sub}` : ''}</span>
              </div>
              <button type="button" className="wf-universe-detail-close" onClick={() => setFocusId('')} aria-label="关闭详情">×</button>
            </header>

            <div className="wf-universe-detail-section">
              {focusNode.type === 'novel' && focusNode.progress?.total > 0 && (
                <div className="wf-universe-detail-row">
                  <span className="wf-universe-detail-label">章节</span>
                  <span className="wf-universe-detail-value">{focusNode.progress.done}/{focusNode.progress.total}</span>
                </div>
              )}
              {focusNode.type === 'workflow' && (
                <div className="wf-universe-detail-row">
                  <span className="wf-universe-detail-label">节点</span>
                  <span className="wf-universe-detail-value">{focusNode.nodeCount ?? 0}</span>
                </div>
              )}
              {focusNode.preset != null && (
                <div className="wf-universe-detail-row">
                  <span className="wf-universe-detail-label">来源</span>
                  <span className="wf-universe-detail-value">{focusNode.preset ? '官方模板' : '自定义'}</span>
                </div>
              )}
            </div>

            {focusNode.description && (
              <div className="wf-universe-detail-section">
                <p className="wf-universe-detail-summary">{focusNode.description}</p>
              </div>
            )}

            {focusNode.type === 'novel' && focusNode.progress?.total > 0 && (
              <div className="wf-universe-detail-progress">
                <div className="wf-universe-detail-progress-bar">
                  <span style={{ width: `${Math.round(focusNode.progress.ratio * 100)}%` }} />
                </div>
              </div>
            )}

            <footer className="wf-universe-detail-footer">
              {focusNode.type === 'workflow' && (
                <button
                  type="button"
                  className="wf-btn-raised wf-btn-raised--sm"
                  onClick={() => onOpenWorkflow?.(focusNode.ref)}
                >
                  进入驾驶舱
                </button>
              )}
              {focusNode.type === 'core' && (
                <button type="button" className="wf-btn-ghost wf-btn-ghost--sm" onClick={onGoTemplates}>
                  浏览模板商店
                </button>
              )}
            </footer>
          </aside>
        )}
      </div>
    </div>
  )
}
