import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  forceSimulation,
  forceLink,
  forceManyBody,
  forceCenter,
  forceCollide,
} from 'd3-force'
import { formatApiErrorMessage, getWorldGraph, getEntityCard } from '../api'

const GRAPH_H = 620

const NODE_STYLE = {
  character: { fill: '#0ea5e9', stroke: '#38bdf8', glow: '#38bdf8' },
  faction: { fill: '#7c3aed', stroke: '#a78bfa', glow: '#a78bfa' },
  location: { fill: '#059669', stroke: '#34d399', glow: '#34d399' },
  item: { fill: '#d97706', stroke: '#fbbf24', glow: '#fbbf24' },
  lore: { fill: '#64748b', stroke: '#94a3b8', glow: '#94a3b8' },
}

const EDGE_KIND = {
  hostile: '#f87171',
  friendly: '#4ade80',
  romance: '#f472b6',
  suspicious: '#facc15',
  neutral: '#64748b',
}

function nodeRadius(node, focusId) {
  const imp = node.importance || 'minor'
  const base = { core: 28, major: 20, minor: 14 }[imp] || 14
  if (node.id === focusId) return base + 10
  if (node.type === 'faction') return base + 4
  return base
}

function initials(name) {
  return String(name || '?').trim().slice(0, 1)
}

export default function WorldGraphView({
  novelName,
  protagonistName = null,
  selectedEntityId = null,
  onSelectEntity,
}) {
  const wrapRef = useRef(null)
  const svgRef = useRef(null)
  const simRef = useRef(null)
  const nodesRef = useRef([])
  const panRef = useRef(null)
  const rotateRef = useRef(null)
  const pointerDownRef = useRef(null)

  const [size, setSize] = useState({ w: 800, h: GRAPH_H })
  const [graphData, setGraphData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [chapter, setChapter] = useState(1)
  const [maxChapter, setMaxChapter] = useState(1)
  const [tick, setTick] = useState(0)
  const tickThrottleRef = useRef(0)
  const [transform, setTransform] = useState({ x: 0, y: 0, k: 1 })
  const [rotation, setRotation] = useState({ x: 22, y: 0 })
  const [focusId, setFocusId] = useState(null)
  const [search, setSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [detail, setDetail] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [typeFilter, setTypeFilter] = useState({ character: true, faction: true, location: true })

  const loadGraph = useCallback(async (ch) => {
    if (!novelName) return
    setLoading(true)
    setError('')
    try {
      const res = await getWorldGraph(novelName, ch)
      const data = res.data
      setGraphData(data)
      setMaxChapter(data.max_chapter || 1)
      if (!ch || ch > (data.max_chapter || 1)) {
        setChapter(data.at_chapter || data.max_chapter || 1)
      }
    } catch (e) {
      setError(formatApiErrorMessage(e, '加载失败'))
      setGraphData(null)
    } finally {
      setLoading(false)
    }
  }, [novelName])

  useEffect(() => {
    loadGraph(chapter)
  }, [novelName, chapter, loadGraph])

  useEffect(() => {
    if (selectedEntityId) setFocusId(selectedEntityId)
  }, [selectedEntityId])

  useEffect(() => {
    if (!focusId || focusId.startsWith('ext:')) {
      setDetail(null)
      return
    }
    let cancelled = false
    setDetailLoading(true)
    getEntityCard(novelName, focusId)
      .then((r) => { if (!cancelled) setDetail(r.data) })
      .catch(() => { if (!cancelled) setDetail(null) })
      .finally(() => { if (!cancelled) setDetailLoading(false) })
    return () => { cancelled = true }
  }, [focusId, novelName])

  const filteredNodes = useMemo(() => {
    if (!graphData?.nodes) return []
    return graphData.nodes.filter((n) => {
      if (n.type === 'character' && !typeFilter.character) return false
      if (n.type === 'faction' && !typeFilter.faction) return false
      if (n.type === 'location' && !typeFilter.location) return false
      return true
    })
  }, [graphData, typeFilter])

  const filteredEdges = useMemo(() => {
    if (!graphData?.edges) return []
    const ids = new Set(filteredNodes.map((n) => n.id))
    return graphData.edges.filter((e) => ids.has(e.source) && ids.has(e.target))
  }, [graphData, filteredNodes])

  const searchHits = useMemo(() => {
    const q = search.trim()
    if (!q) return []
    return filteredNodes.filter((n) => n.name.includes(q)).slice(0, 12)
  }, [search, filteredNodes])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect
      if (!cr) return
      setSize((p) => {
        const w = Math.max(400, Math.round(cr.width))
        return p.w === w ? p : { w, h: GRAPH_H }
      })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const DEG = Math.PI / 180
  const FOCAL = 900

  const project3D = useCallback((x, y, z, cx, cy) => {
    const rx = rotation.x * DEG
    const ry = rotation.y * DEG
    const x1 = x * Math.cos(ry) + z * Math.sin(ry)
    const z1 = -x * Math.sin(ry) + z * Math.cos(ry)
    const y2 = y * Math.cos(rx) - z1 * Math.sin(rx)
    const z2 = y * Math.sin(rx) + z1 * Math.cos(rx)
    const depth = FOCAL + z2
    const scale = FOCAL / Math.max(depth, 90)
    return {
      x: cx + x1 * scale,
      y: cy + y2 * scale,
      z: z2,
      scale: Math.max(0.5, Math.min(1.2, scale)),
    }
  }, [rotation, DEG])

  const assignRadial3D = useCallback((nodes, centerId, radius) => {
    const center = nodes.find((n) => n.id === centerId)
    const satellites = nodes.filter((n) => n.id !== centerId)
    if (center) {
      center.x3 = 0
      center.y3 = 0
      center.z3 = 0
    }
    const n = satellites.length
    satellites.forEach((node, i) => {
      const theta = (2 * Math.PI * i) / Math.max(n, 1) - Math.PI / 2
      node.x3 = Math.cos(theta) * radius
      node.z3 = Math.sin(theta) * radius
      node.y3 = Math.sin(theta * 2) * radius * 0.28
    })
  }, [])

  const centerId = useMemo(() => {
    if (focusId && filteredNodes.some((n) => n.id === focusId)) return focusId
    if (graphData?.protagonist_id && filteredNodes.some((n) => n.id === graphData.protagonist_id)) {
      return graphData.protagonist_id
    }
    const core = filteredNodes.find((n) => n.importance === 'core' && n.type === 'character')
    return core?.id || filteredNodes[0]?.id
  }, [focusId, graphData, filteredNodes])

  useEffect(() => {
    simRef.current?.stop()
    if (!filteredNodes.length) {
      nodesRef.current = []
      return undefined
    }

    const simNodes = filteredNodes.map((n) => ({ ...n }))
    const orbitR = Math.min(260, 100 + simNodes.length * 22)
    assignRadial3D(simNodes, centerId, orbitR)
    for (const n of simNodes) {
      n.x = n.x3 ?? 0
      n.y = n.y3 ?? 0
    }

    const nodeById = Object.fromEntries(simNodes.map((n) => [n.id, n]))
    const simLinks = filteredEdges
      .map((l) => ({ ...l, source: nodeById[l.source], target: nodeById[l.target] }))
      .filter((l) => l.source && l.target)

    const cx = 0
    const cy = 0
    const sim = forceSimulation(simNodes)
      .velocityDecay(0.55)
      .force('link', forceLink(simLinks).id((d) => d.id).distance((l) => {
        const sa = nodeRadius(l.source, focusId)
        const ta = nodeRadius(l.target, focusId)
        return 140 + sa + ta
      }).strength(0.35))
      .force('charge', forceManyBody().strength(-520))
      .force('center', forceCenter(cx, cy).strength(0.08))
      .force('collide', forceCollide((d) => nodeRadius(d, focusId) + 18))
      .alpha(0.9)
      .alphaDecay(0.04)
      .on('tick', () => {
        const c = simNodes.find((n) => n.id === centerId)
        if (c) {
          c.x = 0
          c.y = 0
          c.fx = 0
          c.fy = 0
          c.x3 = 0
          c.y3 = 0
          c.z3 = 0
        }
        for (const n of simNodes) {
          if (n.id !== centerId) {
            n.x3 = n.x
            n.y3 = n.y
          }
        }
        nodesRef.current = simNodes
        if (sim.alpha() > 0.01) {
          const now = performance.now()
          if (now - (tickThrottleRef.current || 0) > 100) {
            tickThrottleRef.current = now
            setTick((t) => t + 1)
          }
        }
      })
      .on('end', () => {
        nodesRef.current = simNodes
        setTick((t) => t + 1)
      })

    simRef.current = sim
    nodesRef.current = simNodes
    return () => sim.stop()
  }, [filteredNodes, filteredEdges, centerId, focusId, assignRadial3D])

  const layout = useMemo(() => {
    void tick
    const { w, h } = size
    const cx = w / 2
    const cy = h / 2
    const raw = nodesRef.current || []
    if (!raw.length) return { nodes: [], links: [] }

    let zMin = Infinity
    let zMax = -Infinity
    const nodes = raw.map((node) => {
      const p = project3D(node.x3 ?? node.x, node.y3 ?? node.y, node.z3 ?? 0, cx, cy)
      zMin = Math.min(zMin, p.z)
      zMax = Math.max(zMax, p.z)
      const r = nodeRadius(node, focusId) * p.scale
      return { node, pos: { x: p.x, y: p.y }, z: p.z, r, opacity: 1, scale: p.scale }
    })
    const zSpan = Math.max(zMax - zMin, 1)
    const sorted = nodes
      .map((item) => ({
        ...item,
        opacity: 0.45 + 0.55 * ((item.z - zMin) / zSpan),
      }))
      .sort((a, b) => a.z - b.z)

    const posMap = Object.fromEntries(sorted.map(({ node, pos }) => [node.id, pos]))
    const links = filteredEdges
      .map((link) => {
        const s = posMap[link.source]
        const t = posMap[link.target]
        if (!s || !t) return null
        return { link, s, t }
      })
      .filter(Boolean)

    return { nodes: sorted, links }
  }, [tick, size, filteredEdges, focusId, project3D])

  const focusOnNode = useCallback((nodeId) => {
    setFocusId(nodeId)
    if (nodeId && !nodeId.startsWith('ext:')) onSelectEntity?.(nodeId)
    setTransform({ x: 0, y: 0, k: 1 })
  }, [onSelectEntity])

  const onPointerMove = useCallback((e) => {
    if (rotateRef.current) {
      const r = rotateRef.current
      setRotation({
        x: Math.max(-40, Math.min(60, r.startX + (e.clientY - r.my) * 0.25)),
        y: r.startY + (e.clientX - r.mx) * 0.35,
      })
      return
    }
    const pan = panRef.current
    if (pan) {
      setTransform((t) => ({
        ...t,
        x: pan.startX + (e.clientX - pan.mx),
        y: pan.startY + (e.clientY - pan.my),
      }))
    }
  }, [])

  const onPointerUp = useCallback((e) => {
    const pd = pointerDownRef.current
    if (pd && e.button === 0) {
      const dx = e.clientX - pd.x
      const dy = e.clientY - pd.y
      if (dx * dx + dy * dy < 64) focusOnNode(pd.nodeId)
    }
    pointerDownRef.current = null
    panRef.current = null
    rotateRef.current = null
  }, [focusOnNode])

  const onCanvasDown = useCallback((e) => {
    if (e.target !== svgRef.current && e.target?.tagName !== 'rect') return
    if (e.button === 2) {
      e.preventDefault()
      rotateRef.current = { mx: e.clientX, my: e.clientY, startX: rotation.x, startY: rotation.y }
      return
    }
    if (e.button === 0) {
      panRef.current = { mx: e.clientX, my: e.clientY, startX: transform.x, startY: transform.y }
    }
  }, [transform, rotation])

  const onWheel = useCallback((e) => {
    e.preventDefault()
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect) return
    const mx = e.clientX - rect.left
    const my = e.clientY - rect.top
    const factor = e.deltaY > 0 ? 0.92 : 1.08
    setTransform((t) => {
      const k = Math.min(3, Math.max(0.25, t.k * factor))
      const ratio = k / t.k
      return { k, x: mx - (mx - t.x) * ratio, y: my - (my - t.y) * ratio }
    })
  }, [])

  if (loading && !graphData) {
    return (
      <div className="wg-panel wg-loading">
        <div className="wg-spinner" />
        <span>正在构建世界图谱…</span>
      </div>
    )
  }

  if (error) {
    return (
      <div className="wg-panel wg-error">
        <p>{error}</p>
        <button type="button" className="btn-ghost btn-sm" onClick={() => loadGraph(chapter)}>重试</button>
      </div>
    )
  }

  return (
    <div
      className="wg-shell"
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerUp}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="wg-aurora" aria-hidden />

      {/* 顶栏：章节时间轴 */}
      <div className="wg-topbar">
        <div className="wg-topbar-title">
          <span className="wg-title-icon">◈</span>
          世界知识图谱
          {graphData?.stats && (
            <span className="wg-stats-inline">
              {graphData.stats.characters} 角色 · {graphData.stats.factions} 势力 · {graphData.stats.locations} 地点
            </span>
          )}
        </div>
        <div className="wg-timeline">
          <span className="wg-timeline-label">第 {chapter} 章</span>
          <input
            type="range"
            className="wg-timeline-slider"
            min={1}
            max={maxChapter}
            value={chapter}
            onChange={(e) => setChapter(Number(e.target.value))}
          />
          <span className="wg-timeline-max">/ {maxChapter}</span>
          {loading && <span className="wg-timeline-loading">更新中…</span>}
        </div>
      </div>

      <div className="wg-body">
        {/* 左侧：搜索 */}
        <aside className="wg-sidebar wg-sidebar-left">
          <div className="wg-glass-panel">
            <div className="wg-search-wrap">
              <input
                className="wg-search-input"
                placeholder="搜索角色 / 势力 / 地点…"
                value={search}
                onChange={(e) => { setSearch(e.target.value); setSearchOpen(true) }}
                onFocus={() => setSearchOpen(true)}
              />
              {searchOpen && searchHits.length > 0 && (
                <ul className="wg-search-suggest">
                  {searchHits.map((n) => (
                    <li key={n.id}>
                      <button type="button" onClick={() => { focusOnNode(n.id); setSearchOpen(false); setSearch(n.name) }}>
                        <span className={`wg-type-dot wg-type-${n.type}`} />
                        {n.name}
                        <span className="wg-suggest-meta">{n.subtitle}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="wg-filter-chips">
              {['character', 'faction', 'location'].map((t) => (
                <label key={t} className={`wg-chip ${typeFilter[t] ? 'on' : ''}`}>
                  <input
                    type="checkbox"
                    checked={typeFilter[t]}
                    onChange={(e) => setTypeFilter((f) => ({ ...f, [t]: e.target.checked }))}
                  />
                  {{ character: '人物', faction: '势力', location: '地点' }[t]}
                </label>
              ))}
            </div>
            <p className="wg-hint">左键拖动画布 · 右键旋转 3D · 滚轮缩放 · 点击节点查看详情</p>
          </div>
        </aside>

        {/* 中央画布 */}
        <div className="wg-canvas-wrap" ref={wrapRef}>
          <svg
            ref={svgRef}
            className="wg-canvas"
            width={size.w}
            height={size.h}
            onPointerDown={onCanvasDown}
            onWheel={onWheel}
          >
            <defs>
              <filter id="wg-glow" x="-80%" y="-80%" width="260%" height="260%">
                <feGaussianBlur stdDeviation="4" result="b" />
                <feMerge>
                  <feMergeNode in="b" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
              <radialGradient id="wg-orb-char" cx="35%" cy="30%" r="70%">
                <stop offset="0%" stopColor="#e0f2fe" />
                <stop offset="55%" stopColor="#0ea5e9" />
                <stop offset="100%" stopColor="#0369a1" />
              </radialGradient>
              <marker id="wg-arrow" viewBox="0 -3 6 6" refX="5" refY="0" markerWidth="5" markerHeight="5" orient="auto">
                <path d="M0,-2.5 L6,0 L0,2.5" fill="#64748b" />
              </marker>
            </defs>
            <rect width={size.w} height={size.h} className="wg-canvas-bg" />
            <g transform={`translate(${transform.x},${transform.y}) scale(${transform.k})`}>
              {layout.links.map(({ link, s, t }) => {
                const active = focusId && (link.source === focusId || link.target === focusId)
                const color = EDGE_KIND[link.kind] || EDGE_KIND.neutral
                const mx = (s.x + t.x) / 2
                const my = (s.y + t.y) / 2
                return (
                  <g key={link.id} className={`wg-edge ${active ? 'active' : ''}`} opacity={active ? 1 : 0.45}>
                    <line
                      x1={s.x} y1={s.y} x2={t.x} y2={t.y}
                      stroke={color}
                      strokeWidth={active ? 2 : 1.2}
                      markerEnd="url(#wg-arrow)"
                    />
                    {link.label && (
                      <text x={mx} y={my} className="wg-edge-label" textAnchor="middle" dominantBaseline="middle">
                        {link.label}
                      </text>
                    )}
                  </g>
                )
              })}
              {layout.nodes.map(({ node, pos, r, opacity }) => {
                const style = NODE_STYLE[node.type] || NODE_STYLE.lore
                const isFocus = node.id === focusId
                const isCenter = node.id === centerId
                return (
                  <g
                    key={node.id}
                    transform={`translate(${pos.x},${pos.y})`}
                    opacity={opacity}
                    className={`wg-node ${isFocus ? 'focused' : ''} ${node.resolved ? 'resolved' : ''}`}
                    style={{ cursor: 'pointer' }}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return
                      e.stopPropagation()
                      pointerDownRef.current = { nodeId: node.id, x: e.clientX, y: e.clientY }
                    }}
                  >
                    {isFocus && <circle r={r + 14} fill="none" stroke={style.glow} strokeWidth="2" opacity="0.7" className="wg-pulse-ring" />}
                    <circle
                      r={r}
                      fill={isCenter ? 'url(#wg-orb-char)' : style.fill}
                      stroke={isFocus ? '#fff' : style.stroke}
                      strokeWidth={isFocus ? 2.5 : 1.5}
                      filter={isFocus ? 'url(#wg-glow)' : undefined}
                      opacity={node.resolved ? 0.45 : 1}
                    />
                    <text className="wg-node-initial" textAnchor="middle" dominantBaseline="central" fontSize={r * 0.75}>
                      {initials(node.name)}
                    </text>
                    <text className="wg-node-name" y={r + 14} textAnchor="middle" fontSize={10}>
                      {node.name.length > 6 ? `${node.name.slice(0, 5)}…` : node.name}
                    </text>
                  </g>
                )
              })}
            </g>
          </svg>
        </div>

        {/* 右侧：详情卡 */}
        <aside className="wg-sidebar wg-sidebar-right">
          <div className="wg-glass-panel wg-detail-panel">
            {!focusId ? (
              <div className="wg-detail-empty">
                <span className="wg-detail-empty-icon">◎</span>
                <p>点击图中节点查看百科详情</p>
                {protagonistName && <p className="wg-detail-hint">主角：{protagonistName}</p>}
              </div>
            ) : detailLoading ? (
              <p className="wg-detail-loading">加载中…</p>
            ) : focusId.startsWith('ext:') ? (
              <div>
                <h3>{graphData?.nodes?.find((n) => n.id === focusId)?.name}</h3>
                <p className="wg-detail-meta">未建档角色（仅关系网引用）</p>
              </div>
            ) : detail ? (
              <>
                <div className="wg-detail-header">
                  <div className="wg-detail-avatar">{initials(detail.name)}</div>
                  <div>
                    <h3>{detail.name}</h3>
                    <p className="wg-detail-meta">
                      {{ characters: '角色', factions: '势力', locations: '地点', items: '物品', lore: '设定' }[detail.entity_type] || detail.entity_type}
                      · {{ core: '核心', major: '重要', minor: '次要' }[detail.importance] || '次要'}
                    </p>
                  </div>
                </div>
                {detail.current_state?.power_level && (
                  <div className="wg-detail-row"><label>境界</label><span>{detail.current_state.power_level}</span></div>
                )}
                {(detail.key_attributes?.faction || detail.current_state?.location) && (
                  <div className="wg-detail-row">
                    <label>阵营/位置</label>
                    <span>{detail.key_attributes?.faction || detail.current_state?.location}</span>
                  </div>
                )}
                {detail.current_state?.status && (
                  <div className="wg-detail-row"><label>状态</label><span>{detail.current_state.status}</span></div>
                )}
                {detail.summary && (
                  <div className="wg-detail-block">
                    <label>简介</label>
                    <p>{detail.summary}</p>
                  </div>
                )}
                {detail.current_state?.relationships && Object.keys(detail.current_state.relationships).length > 0 && (
                  <div className="wg-detail-block">
                    <label>关系</label>
                    <ul className="wg-rel-list">
                      {Object.entries(detail.current_state.relationships).slice(0, 12).map(([k, v]) => (
                        <li key={k}><strong>{k.replace(/^[,.\s"']+/, '')}</strong> {String(v).slice(0, 40)}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {Array.isArray(detail.timeline) && detail.timeline.length > 0 && (
                  <div className="wg-detail-block">
                    <label>关键事件</label>
                    <ul className="wg-timeline-events">
                      {detail.timeline.slice(-5).reverse().map((ev, i) => (
                        <li key={i}>第{ev.chapter}章 · {ev.event}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            ) : (
              <p className="wg-detail-empty">无法加载详情</p>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}
