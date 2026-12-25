import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

const LINK_STROKE = '#9eb8d4'
const LINK_STROKE_ACTIVE = '#5a9fd4'

function normalizeRelName(raw) {
  return String(raw || '')
    .trim()
    .replace(/^[,.\s"']+/, '')
    .replace(/["']/g, '')
    .slice(0, 40)
}

function classifyRelation(text) {
  const t = String(text || '')
  if (/敌|仇|杀|恨|对抗|追杀|结仇|打压|陷害/.test(t)) return 'hostile'
  if (/信任|友|盟|亲信|拥护|师徒|同盟|示好|合作/.test(t)) return 'friendly'
  if (/恋|情|婚|喜欢|爱慕/.test(t)) return 'romance'
  if (/疑|注意|试探|警惕|可疑/.test(t)) return 'suspicious'
  return 'neutral'
}

/** 从大纲主角设定或卡片中推断主角名 */
export function findProtagonistName(cards, hint) {
  const h = String(hint || '').trim()
  if (h) {
    const exact = (cards || []).find((c) => String(c?.name || '').trim() === h)
    if (exact) return exact.name
    const partial = (cards || []).find((c) => String(c?.name || '').includes(h) || h.includes(String(c?.name || '')))
    if (partial) return partial.name
  }
  const cores = (cards || []).filter((c) => c.importance === 'core' && !c.external)
  if (cores.length === 1) return cores[0].name
  const tagged = (cards || []).find((c) => /主角|protagonist/i.test(String(c?.tags || c?.role || '')))
  if (tagged) return tagged.name
  return cores[0]?.name || null
}

/** 仅保留与中心角色直接相连的子图（主角关系网） */
export function filterEgoNetwork(graph, centerName) {
  if (!centerName || !graph?.nodes?.length) return graph
  const linked = new Set([centerName])
  for (const l of graph.links || []) {
    if (l.source === centerName) linked.add(l.target)
    if (l.target === centerName) linked.add(l.source)
  }
  const nodes = graph.nodes.filter((n) => linked.has(n.name))
  const names = new Set(nodes.map((n) => n.name))
  const links = graph.links.filter((l) => names.has(l.source) && names.has(l.target))
  return { nodes, links }
}

function nodeRadius(node, { centerName, viewingName }) {
  const name = String(node?.name || '').trim()
  const len = Math.min(name.length, 6)
  const extra = Math.max(0, len - 2) * 2
  if (name === centerName) return 46 + extra
  if (viewingName && name === viewingName) return 36 + extra
  return 22 + extra
}

function displayNodeName(name, r) {
  const n = String(name || '').trim()
  const max = r >= 40 ? 5 : r >= 30 ? 4 : 3
  if (n.length <= max) return n
  return `${n.slice(0, max)}…`
}

function nodeFontSize(r) {
  return Math.max(9, Math.min(14, r * 0.34))
}

function shortRelLabel(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  const terms = [
    '外祖母', '外祖父', '祖母', '祖父', '父亲', '母亲', '儿子', '女儿',
    '兄弟', '姐妹', '夫妻', '恋人', '师父', '徒弟', '老师', '学生',
    '上司', '下属', '同事', '朋友', '盟友', '敌人', '仇人', '主仆',
    '信任', '敌视', '爱慕', '怀疑', '合作', '对立',
  ]
  for (const t of terms) {
    if (s.includes(t)) return t
  }
  if (s.length <= 8) return s
  return `${s.slice(0, 7)}…`
}

const GRAPH_HEIGHT = 560
const DEG = Math.PI / 180
const FOCAL = 920

/** 3D 点绕相机旋转后透视投影到屏幕（右键旋转时产生真实景深） */
function project3D(x, y, z, rotXDeg, rotYDeg, cx, cy, focal = FOCAL) {
  const rx = rotXDeg * DEG
  const ry = rotYDeg * DEG

  const x1 = x * Math.cos(ry) + z * Math.sin(ry)
  const z1 = -x * Math.sin(ry) + z * Math.cos(ry)
  const y1 = y

  const y2 = y1 * Math.cos(rx) - z1 * Math.sin(rx)
  const z2 = y1 * Math.sin(rx) + z1 * Math.cos(rx)
  const x2 = x1

  const depth = focal + z2
  const scale = focal / Math.max(depth, 90)

  return {
    x: cx + x2 * scale,
    y: cy + y2 * scale,
    z: z2,
    scale: Math.max(0.48, Math.min(1.22, scale)),
  }
}

/**
 * 当前查看实体位于原点，其余角色在 3D 球面上 360° 均匀散射
 * （少量节点用赤道环，多节点用斐波那契球面）
 */
function assignRadial3D(nodes, centerName, radius) {
  const center = nodes.find((n) => n.name === centerName)
  const satellites = nodes.filter((n) => n.name !== centerName)
  if (center) {
    center.x3 = 0
    center.y3 = 0
    center.z3 = 0
  }
  const n = satellites.length
  if (n === 0) return

  const golden = Math.PI * (3 - Math.sqrt(5))
  satellites.forEach((node, i) => {
    if (n <= 14) {
      const theta = (2 * Math.PI * i) / n - Math.PI / 2
      node.x3 = Math.cos(theta) * radius
      node.z3 = Math.sin(theta) * radius
      node.y3 = Math.sin(theta * 2) * radius * 0.3
    } else {
      const t = (i + 0.5) / n
      const incl = Math.acos(1 - 2 * t)
      const az = golden * i
      node.x3 = radius * Math.sin(incl) * Math.cos(az)
      node.y3 = radius * Math.cos(incl)
      node.z3 = radius * Math.sin(incl) * Math.sin(az)
    }
  })
}

export function buildRelationGraphFromCards(cards, options = {}) {
  const { hideExternal = false, importanceFilter = 'all' } = options
  const nameToNode = new Map()
  const nodes = []
  const links = []
  const linkKeys = new Set()

  const passesImportance = (imp) => {
    if (importanceFilter === 'core') return imp === 'core'
    if (importanceFilter === 'core_major') return imp === 'core' || imp === 'major'
    return true
  }

  const addNode = (node) => {
    if (!node?.name || nameToNode.has(node.name)) return nameToNode.get(node.name)
    if (node.external && hideExternal) return null
    if (!node.external && !passesImportance(node.importance || 'minor')) return null
    nameToNode.set(node.name, node)
    nodes.push(node)
    return node
  }

  for (const card of cards || []) {
    const name = String(card?.name || '').trim()
    if (!name) continue
    addNode({
      id: card.entity_id || name,
      name,
      entityId: card.entity_id || null,
      importance: card.importance || 'minor',
      lifecycle: card.lifecycle_status || 'active',
      external: false,
    })
  }

  for (const card of cards || []) {
    const sourceName = String(card?.name || '').trim()
    if (!sourceName || !nameToNode.has(sourceName)) continue
    const rels = card?.current_state?.relationships
    if (!rels || typeof rels !== 'object') continue

    for (const [targetRaw, descRaw] of Object.entries(rels)) {
      const targetName = normalizeRelName(targetRaw)
      if (!targetName || targetName === sourceName || targetName.length < 2) continue

      if (!nameToNode.has(targetName)) {
        addNode({
          id: `ext:${targetName}`,
          name: targetName,
          entityId: null,
          importance: 'minor',
          lifecycle: 'active',
          external: true,
        })
      }
      if (!nameToNode.has(targetName)) continue

      const kind = classifyRelation(descRaw)
      const label = String(descRaw || '').trim().slice(0, 60)
      const key = `${sourceName}→${targetName}:${kind}`
      if (linkKeys.has(key)) continue
      linkKeys.add(key)

      links.push({ id: key, source: sourceName, target: targetName, label, kind })
    }
  }

  return { nodes, links }
}

function curvedLinkPath(s, t, bend = 0.06) {
  const mx = (s.x + t.x) / 2
  const my = (s.y + t.y) / 2
  const dx = t.x - s.x
  const dy = t.y - s.y
  const cx = mx - dy * bend
  const cy = my + dx * bend
  return { d: `M ${s.x} ${s.y} Q ${cx} ${cy} ${t.x} ${t.y}`, mx: (s.x + t.x + cx) / 3, my: (s.y + t.y + cy) / 3 }
}

function GraphDefs() {
  return (
    <defs>
      <radialGradient id="sphere-orb-light" cx="34%" cy="28%" r="72%" fx="30%" fy="24%">
        <stop offset="0%" stopColor="#ffffff" stopOpacity="0.98" />
        <stop offset="22%" stopColor="#eef7ff" />
        <stop offset="55%" stopColor="#b8daf5" />
        <stop offset="88%" stopColor="#6eb5e8" />
        <stop offset="100%" stopColor="#4a90c4" />
      </radialGradient>
      <radialGradient id="sphere-orb-center" cx="34%" cy="28%" r="72%" fx="30%" fy="24%">
        <stop offset="0%" stopColor="#ffffff" stopOpacity="0.98" />
        <stop offset="18%" stopColor="#e8f4ff" />
        <stop offset="50%" stopColor="#8ec5f5" />
        <stop offset="85%" stopColor="#3d9ae8" />
        <stop offset="100%" stopColor="#2563a8" />
      </radialGradient>
      <radialGradient id="sphere-shadow-light" cx="50%" cy="90%" r="55%">
        <stop offset="0%" stopColor="#000" stopOpacity="0.28" />
        <stop offset="100%" stopColor="#000" stopOpacity="0" />
      </radialGradient>
      <radialGradient id="sphere-specular-light" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="#fff" stopOpacity="0.9" />
        <stop offset="50%" stopColor="#fff" stopOpacity="0.15" />
        <stop offset="100%" stopColor="#fff" stopOpacity="0" />
      </radialGradient>
      <filter id="sphere-drop" x="-50%" y="-50%" width="200%" height="200%">
        <feDropShadow dx="0" dy="4" stdDeviation="5" floodColor="#1a4a7a" floodOpacity="0.22" />
      </filter>
      <marker id="relation-arrow" viewBox="0 -3 6 6" refX="5.5" refY="0" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M0,-2.5 L6,0 L0,2.5" fill={LINK_STROKE} />
      </marker>
      <marker id="relation-arrow-active" viewBox="0 -3 6 6" refX="5.5" refY="0" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M0,-2.5 L6,0 L0,2.5" fill={LINK_STROKE_ACTIVE} />
      </marker>
    </defs>
  )
}

/** 浅色 3D 球体节点（随景深缩放） */
function SphereNode({ r, name, role, opacity = 1 }) {
  const label = displayNodeName(name, r)
  const fs = nodeFontSize(r)
  const grad = role === 'center' ? 'url(#sphere-orb-center)' : 'url(#sphere-orb-light)'
  const stroke = role === 'center' ? '#2d7ec8' : role === 'viewing' ? '#4a9fd4' : '#6eb5e8'
  const sw = role === 'center' ? 2.2 : 1.5

  return (
    <g className={`relation-sphere relation-sphere--${role}`} filter="url(#sphere-drop)" opacity={opacity}>
      <ellipse cx={0} cy={r * 1.05} rx={r * 0.72} ry={r * 0.12} fill="#000" opacity={0.12} />
      <circle r={r} fill={grad} stroke={stroke} strokeWidth={sw} className="relation-sphere-body" />
      <circle r={r} fill="url(#sphere-shadow-light)" />
      <ellipse cx={-r * 0.32} cy={-r * 0.36} rx={r * 0.38} ry={r * 0.26} fill="url(#sphere-specular-light)" opacity={0.75} />
      <text
        className="relation-node-inner-label"
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={fs}
      >
        {label}
      </text>
    </g>
  )
}

export default function CharacterRelationGraphView({
  cards = [],
  loading = false,
  selectedEntityId = null,
  protagonistName: protagonistHint = null,
  onSelectEntity,
}) {
  const wrapRef = useRef(null)
  const svgRef = useRef(null)
  const nodesRef = useRef([])
  const panRef = useRef(null)
  const rotateRef = useRef(null)
  const pointerDownRef = useRef(null)

  const [size, setSize] = useState({ w: 900, h: GRAPH_HEIGHT })
  const [tick, setTick] = useState(0)
  const [hoverNode, setHoverNode] = useState(null)
  const [hoverLink, setHoverLink] = useState(null)
  const [transform, setTransform] = useState({ x: 0, y: 0, k: 1 })
  const [rotation, setRotation] = useState({ x: 20, y: 0 })
  const [importanceFilter, setImportanceFilter] = useState('all')
  const [hideExternal, setHideExternal] = useState(false)
  const [search, setSearch] = useState('')
  const [centerName, setCenterName] = useState(null)

  const protagonistName = useMemo(
    () => findProtagonistName(cards, protagonistHint),
    [cards, protagonistHint]
  )

  const viewingName = useMemo(() => {
    if (!selectedEntityId) return null
    const card = cards.find((c) => c.entity_id === selectedEntityId)
    return card?.name || null
  }, [cards, selectedEntityId])

  const fullGraph = useMemo(
    () => buildRelationGraphFromCards(cards, { hideExternal, importanceFilter }),
    [cards, hideExternal, importanceFilter]
  )

  const graph = useMemo(
    () => filterEgoNetwork(fullGraph, centerName),
    [fullGraph, centerName]
  )

  const radiusCtx = useMemo(
    () => ({ centerName, viewingName }),
    [centerName, viewingName]
  )
  const getR = useCallback((n) => nodeRadius(n, radiusCtx), [radiusCtx])

  const focusName = useMemo(() => {
    const q = search.trim()
    if (!q) return null
    const hit = graph.nodes.find((n) => n.name.includes(q))
    return hit?.name || null
  }, [search, graph.nodes])

  const highlightName = focusName || centerName

  // 默认以当前查看实体为中心；无选中时用主角
  useEffect(() => {
    const next = viewingName || protagonistName
    if (next) setCenterName(next)
  }, [viewingName, protagonistName])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect
      if (!cr) return
      setSize((prev) => {
        const w = Math.max(320, Math.round(cr.width))
        if (prev.w === w) return prev
        return { w, h: GRAPH_HEIGHT }
      })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const handleCenterNode = useCallback((node) => {
    if (!node?.name) return
    setCenterName(node.name)
    setTransform({ x: 0, y: 0, k: 1 })
    setRotation({ x: 20, y: 0 })
    if (node.entityId) onSelectEntity?.(node.entityId)
  }, [onSelectEntity])

  useEffect(() => {
    if (!graph.nodes.length || !centerName) {
      nodesRef.current = []
      return
    }
    const orbitR = Math.min(280, 120 + graph.nodes.length * 26)
    const nodes = graph.nodes.map((n) => ({ ...n }))
    assignRadial3D(nodes, centerName, orbitR)
    nodesRef.current = nodes
    setTick((t) => t + 1)
  }, [graph, centerName, size.w])

  const layout = useMemo(() => {
    void tick
    const { w, h } = size
    const cx = w / 2
    const cy = h / 2
    const raw = nodesRef.current || []
    if (!raw.length) return { sortedNodes: [], sortedLinks: [] }

    let zMin = Infinity
    let zMax = -Infinity
    const projected = raw.map((node) => {
      const p = project3D(node.x3 ?? 0, node.y3 ?? 0, node.z3 ?? 0, rotation.x, rotation.y, cx, cy)
      zMin = Math.min(zMin, p.z)
      zMax = Math.max(zMax, p.z)
      const baseR = getR(node)
      return {
        node,
        pos: { x: p.x, y: p.y },
        z: p.z,
        scale: p.scale,
        displayR: baseR * p.scale,
      }
    })

    const zSpan = Math.max(zMax - zMin, 1)
    const sortedNodes = projected
      .map((item) => ({
        ...item,
        opacity: 0.42 + 0.58 * ((item.z - zMin) / zSpan),
      }))
      .sort((a, b) => a.z - b.z)

    const nodePos = Object.fromEntries(sortedNodes.map(({ node, pos }) => [node.name, pos]))
    const sortedLinks = graph.links
      .map((link) => {
        const s = nodePos[link.source]
        const t = nodePos[link.target]
        if (!s || !t) return null
        return { link, s, t }
      })
      .filter(Boolean)

    return { sortedNodes, sortedLinks }
  }, [tick, rotation, graph.links, size, getR])

  const onNodePointerDown = useCallback((node, e) => {
    if (e.button !== 0) return
    e.stopPropagation()
    pointerDownRef.current = { node, x: e.clientX, y: e.clientY }
  }, [])

  const onPointerMove = useCallback((e) => {
    if (rotateRef.current) {
      const r = rotateRef.current
      const dx = e.clientX - r.mx
      const dy = e.clientY - r.my
      setRotation({
        x: Math.max(-35, Math.min(55, r.startX + dy * 0.25)),
        y: r.startY + dx * 0.35,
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
      if (dx * dx + dy * dy < 64) {
        handleCenterNode(pd.node)
      }
    }
    pointerDownRef.current = null
    panRef.current = null
    rotateRef.current = null
  }, [handleCenterNode])

  const onCanvasPointerDown = useCallback((e) => {
    if (e.target !== svgRef.current && e.target?.tagName !== 'rect') return
    if (e.button === 2) {
      e.preventDefault()
      rotateRef.current = {
        mx: e.clientX,
        my: e.clientY,
        startX: rotation.x,
        startY: rotation.y,
      }
      return
    }
    if (e.button === 0) {
      panRef.current = {
        mx: e.clientX,
        my: e.clientY,
        startX: transform.x,
        startY: transform.y,
      }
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
      const k = Math.min(2.8, Math.max(0.35, t.k * factor))
      const ratio = k / t.k
      return { k, x: mx - (mx - t.x) * ratio, y: my - (my - t.y) * ratio }
    })
  }, [])

  const handleReheat = () => {
    if (!graph.nodes.length || !centerName) return
    const orbitR = Math.min(280, 120 + graph.nodes.length * 26)
    const nodes = graph.nodes.map((n) => ({ ...n }))
    assignRadial3D(nodes, centerName, orbitR)
    nodesRef.current = nodes
    setRotation({ x: 20, y: 0 })
    setTick((t) => t + 1)
  }

  const connected = useMemo(() => {
    if (!highlightName) return new Set()
    const set = new Set([highlightName])
    for (const l of graph.links) {
      if (l.source === highlightName) set.add(l.target)
      if (l.target === highlightName) set.add(l.source)
    }
    return set
  }, [graph.links, highlightName])

  if (loading) {
    return (
      <div className="relation-graph-panel relation-graph-panel--loading">
        <div className="relation-graph-loading">正在加载角色关系数据…</div>
      </div>
    )
  }

  if (!fullGraph.nodes.length) {
    return (
      <div className="relation-graph-panel relation-graph-panel--empty">
        <p className="empty-hint">暂无符合条件的角色关系。可放宽筛选或继续生成章节以积累关系数据。</p>
      </div>
    )
  }

  return (
    <div
      className="relation-graph-panel relation-graph-panel--clean relation-graph-panel--3d"
      ref={wrapRef}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerUp}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="relation-graph-toolbar">
        <div className="relation-graph-toolbar-left">
          <span className="relation-graph-hint">
            中心：{centerName || '—'}
            {protagonistName && centerName === protagonistName ? '（主角）' : ''}
            · 左键拖动画布 · 右键旋转 3D 视角 · 滚轮缩放 · 点击节点切换中心
          </span>
          <div className="relation-graph-filters">
            <select
              className="relation-filter-select"
              value={importanceFilter}
              onChange={(e) => setImportanceFilter(e.target.value)}
            >
              <option value="all">全部角色</option>
              <option value="core_major">核心 + 重要</option>
              <option value="core">仅核心</option>
            </select>
            <label className="relation-filter-check">
              <input type="checkbox" checked={hideExternal} onChange={(e) => setHideExternal(e.target.checked)} />
              隐藏未建档
            </label>
            <input
              className="relation-search-input"
              placeholder="搜索角色…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {protagonistName && centerName !== protagonistName && (
              <button type="button" className="btn-ghost btn-sm" onClick={() => handleCenterNode({ name: protagonistName, entityId: cards.find((c) => c.name === protagonistName)?.entity_id })}>
                回到主角
              </button>
            )}
            <button type="button" className="btn-ghost btn-sm" onClick={handleReheat}>重新布局</button>
          </div>
        </div>
      </div>

      <div className="relation-graph-scene relation-graph-scene--orbit">
          <svg
            ref={svgRef}
            className="relation-graph-svg"
            width={size.w}
            height={size.h}
            onPointerDown={onCanvasPointerDown}
            onWheel={onWheel}
          >
            <GraphDefs />
            <rect width={size.w} height={size.h} className="relation-graph-bg" />
            <clipPath id="relation-graph-clip">
              <rect x={0} y={0} width={size.w} height={size.h} />
            </clipPath>
            <g clipPath="url(#relation-graph-clip)" transform={`translate(${transform.x},${transform.y}) scale(${transform.k})`}>
              {layout.sortedLinks.map(({ link, s, t }) => {
                const active =
                  hoverLink?.id === link.id ||
                  (highlightName && (link.source === highlightName || link.target === highlightName))
                const dimmed = highlightName && !active
                const { d, mx, my } = curvedLinkPath(s, t)
                const edgeLabel = shortRelLabel(link.label)
                return (
                  <g
                    key={link.id}
                    className={`relation-link ${active ? 'active' : ''} ${dimmed ? 'dimmed' : ''}`}
                    onMouseEnter={() => setHoverLink(link)}
                    onMouseLeave={() => setHoverLink(null)}
                  >
                    <path
                      d={d}
                      fill="none"
                      stroke={active ? LINK_STROKE_ACTIVE : LINK_STROKE}
                      strokeWidth={active ? 2 : 1.5}
                      strokeLinecap="round"
                      markerEnd={active ? 'url(#relation-arrow-active)' : 'url(#relation-arrow)'}
                    />
                    {edgeLabel && (
                      <text x={mx} y={my} className="relation-link-label" textAnchor="middle" dominantBaseline="middle">
                        {edgeLabel}
                      </text>
                    )}
                  </g>
                )
              })}

              {layout.sortedNodes.map(({ node, pos, displayR, opacity }) => {
                const isCenter = node.name === centerName
                const isViewing = viewingName && node.name === viewingName
                const isConnected = connected.has(node.name)
                const dimmed = highlightName && !isCenter && !isConnected && node.name !== viewingName
                const role = isCenter ? 'center' : isViewing ? 'viewing' : 'other'

                return (
                  <g
                    key={node.id}
                    className={`relation-node ${dimmed ? 'dimmed' : ''} ${isCenter ? 'is-center' : ''}`}
                    transform={`translate(${pos.x},${pos.y})`}
                    opacity={dimmed ? opacity * 0.35 : opacity}
                    style={{ cursor: 'pointer' }}
                    onPointerDown={(e) => onNodePointerDown(node, e)}
                    onMouseEnter={() => setHoverNode(node)}
                    onMouseLeave={() => setHoverNode(null)}
                  >
                    <SphereNode r={displayR} name={node.name} role={role} opacity={1} />
                  </g>
                )
              })}
            </g>
          </svg>
      </div>

      {(hoverNode || hoverLink) && (
        <div className="relation-graph-tooltip">
          {hoverNode && (
            <>
              <strong>{hoverNode.name}</strong>
              {hoverNode.name === centerName && <span className="relation-tooltip-tag">关系中心</span>}
              {hoverNode.external && <span className="relation-tooltip-tag">未建档</span>}
              {!hoverNode.external && (
                <span className="relation-tooltip-meta">
                  {{ core: '核心', major: '重要', minor: '次要' }[hoverNode.importance] || '次要'}
                  · {hoverNode.lifecycle || 'active'}
                </span>
              )}
            </>
          )}
          {hoverLink && !hoverNode && (
            <>
              <strong>{hoverLink.source} → {hoverLink.target}</strong>
              <p>{hoverLink.label}</p>
            </>
          )}
        </div>
      )}

      <div className="relation-graph-stats">
        {graph.nodes.length} 节点 · {graph.links.length} 关系
        {centerName && ` · 中心：${centerName}`}
      </div>
    </div>
  )
}
