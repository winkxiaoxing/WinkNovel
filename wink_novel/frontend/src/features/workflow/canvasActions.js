/** 画布节点复制、对齐、分布等操作 */

let pasteOffset = 0

export function resetPasteOffset() {
  pasteOffset = 0
}

export function cloneNodeForPaste(node, idGen) {
  const id = idGen()
  return {
    ...node,
    id,
    selected: true,
    position: {
      x: (node.position?.x || 0) + 32 + pasteOffset,
      y: (node.position?.y || 0) + 32 + pasteOffset,
    },
    data: node.data ? JSON.parse(JSON.stringify(node.data)) : {},
  }
}

export function buildClipboardPayload(nodes, edges) {
  const selectedIds = new Set(nodes.filter((n) => n.selected).map((n) => n.id))
  if (!selectedIds.size) return null
  const selectedNodes = nodes.filter((n) => selectedIds.has(n.id))
  const internalEdges = edges.filter((e) => selectedIds.has(e.source) && selectedIds.has(e.target))
  const minX = Math.min(...selectedNodes.map((n) => n.position?.x || 0))
  const minY = Math.min(...selectedNodes.map((n) => n.position?.y || 0))
  return {
    nodes: selectedNodes.map((n) => ({
      ...n,
      position: {
        x: (n.position?.x || 0) - minX,
        y: (n.position?.y || 0) - minY,
      },
      data: n.data ? JSON.parse(JSON.stringify(n.data)) : {},
    })),
    edges: internalEdges.map((e) => ({
      sourceHandle: e.sourceHandle,
      targetHandle: e.targetHandle,
      data: e.data ? { ...e.data } : {},
      animated: e.animated,
      type: e.type,
    })),
    edgeLinks: internalEdges.map((e) => ({
      sourceIndex: selectedNodes.findIndex((n) => n.id === e.source),
      targetIndex: selectedNodes.findIndex((n) => n.id === e.target),
      sourceHandle: e.sourceHandle,
      targetHandle: e.targetHandle,
      data: e.data ? { ...e.data } : {},
      animated: e.animated,
      type: e.type,
    })),
  }
}

export function pasteClipboardPayload(clipboard, idGen, anchor = { x: 80, y: 80 }) {
  if (!clipboard?.nodes?.length) return { nodes: [], edges: [] }
  pasteOffset = (pasteOffset + 24) % 120
  const baseX = anchor.x + pasteOffset
  const baseY = anchor.y + pasteOffset
  const idMap = {}
  const newNodes = clipboard.nodes.map((n) => {
    const id = idGen()
    idMap[clipboard.nodes.indexOf(n)] = id
    return {
      ...n,
      id,
      selected: true,
      position: {
        x: baseX + (n.position?.x || 0),
        y: baseY + (n.position?.y || 0),
      },
    }
  })
  const newEdges = (clipboard.edgeLinks || []).map((link, i) => {
    const source = idMap[link.sourceIndex]
    const target = idMap[link.targetIndex]
    if (!source || !target) return null
    return {
      id: `e_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`,
      source,
      target,
      sourceHandle: link.sourceHandle,
      targetHandle: link.targetHandle,
      type: link.type || 'workflowEdge',
      animated: link.animated !== false,
      data: { lineStyle: link.data?.lineStyle || 'bezier', ...(link.data || {}) },
    }
  }).filter(Boolean)
  return { nodes: newNodes, edges: newEdges }
}

export function duplicateNodes(nodes, edges, idGen) {
  const clipboard = buildClipboardPayload(nodes, edges)
  if (!clipboard) return { nodes: [], edges: [] }
  const selected = nodes.filter((n) => n.selected)
  const maxX = Math.max(...selected.map((n) => n.position?.x || 0))
  return pasteClipboardPayload(clipboard, idGen, {
    x: maxX + 40,
    y: Math.min(...selected.map((n) => n.position?.y || 0)),
  })
}

function getSelected(nodes) {
  return nodes.filter((n) => n.selected)
}

export function alignSelectedNodes(nodes, mode) {
  const selected = getSelected(nodes)
  if (selected.length < 2) return nodes
  const ids = new Set(selected.map((n) => n.id))
  const xs = selected.map((n) => n.position?.x || 0)
  const ys = selected.map((n) => n.position?.y || 0)
  let target
  switch (mode) {
    case 'left':
      target = Math.min(...xs)
      return nodes.map((n) => (ids.has(n.id) ? { ...n, position: { ...n.position, x: target } } : n))
    case 'right':
      target = Math.max(...xs)
      return nodes.map((n) => (ids.has(n.id) ? { ...n, position: { ...n.position, x: target } } : n))
    case 'center-h':
      target = (Math.min(...xs) + Math.max(...xs)) / 2
      return nodes.map((n) => (ids.has(n.id) ? { ...n, position: { ...n.position, x: target } } : n))
    case 'top':
      target = Math.min(...ys)
      return nodes.map((n) => (ids.has(n.id) ? { ...n, position: { ...n.position, y: target } } : n))
    case 'bottom':
      target = Math.max(...ys)
      return nodes.map((n) => (ids.has(n.id) ? { ...n, position: { ...n.position, y: target } } : n))
    case 'center-v':
      target = (Math.min(...ys) + Math.max(...ys)) / 2
      return nodes.map((n) => (ids.has(n.id) ? { ...n, position: { ...n.position, y: target } } : n))
    default:
      return nodes
  }
}

export function distributeSelectedNodes(nodes, mode) {
  const selected = getSelected(nodes).sort((a, b) => {
    if (mode === 'distribute-h') return (a.position?.x || 0) - (b.position?.x || 0)
    return (a.position?.y || 0) - (b.position?.y || 0)
  })
  if (selected.length < 3) return nodes
  const ids = new Set(selected.map((n) => n.id))
  const key = mode === 'distribute-h' ? 'x' : 'y'
  const values = selected.map((n) => n.position?.[key] || 0)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const step = (max - min) / (selected.length - 1)
  const posMap = {}
  selected.forEach((n, i) => {
    posMap[n.id] = min + step * i
  })
  return nodes.map((n) => {
    if (!ids.has(n.id)) return n
    return { ...n, position: { ...n.position, [key]: posMap[n.id] } }
  })
}

export function arrangeSelectedCompact(nodes, gap = 24) {
  const selected = getSelected(nodes).sort((a, b) => (a.position?.x || 0) - (b.position?.x || 0))
  if (selected.length < 2) return nodes
  const nodeById = new Map(nodes.map((n) => [n.id, n]))
  const toAbsolute = (node) => {
    if (!node?.parentId) {
      return { x: node.position?.x ?? 0, y: node.position?.y ?? 0 }
    }
    const parent = nodeById.get(node.parentId)
    return {
      x: (parent?.position?.x ?? 0) + (node.position?.x ?? 0),
      y: (parent?.position?.y ?? 0) + (node.position?.y ?? 0),
    }
  }
  const ids = new Set(selected.map((n) => n.id))
  const baseY = Math.min(...selected.map((n) => toAbsolute(n).y))
  let x = Math.min(...selected.map((n) => toAbsolute(n).x))
  const absPosMap = {}
  selected.forEach((n) => {
    absPosMap[n.id] = { x, y: baseY }
    x += (n.width || 260) + gap
  })
  return nodes.map((n) => {
    if (!ids.has(n.id)) return n
    const absPos = absPosMap[n.id]
    if (!absPos) return n
    if (n.parentId) {
      const parent = nodeById.get(n.parentId)
      return {
        ...n,
        position: {
          x: absPos.x - (parent?.position?.x ?? 0),
          y: absPos.y - (parent?.position?.y ?? 0),
        },
      }
    }
    return { ...n, position: absPos }
  })
}

export function bringToFront(nodes, nodeIds) {
  const ids = new Set(nodeIds)
  const maxZ = Math.max(0, ...nodes.map((n) => n.zIndex || 0))
  return nodes.map((n) => (ids.has(n.id) ? { ...n, zIndex: maxZ + 1 } : n))
}

export function sendToBack(nodes, nodeIds) {
  const ids = new Set(nodeIds)
  const minZ = Math.min(0, ...nodes.map((n) => n.zIndex || 0))
  return nodes.map((n) => (ids.has(n.id) ? { ...n, zIndex: minZ - 1 } : n))
}

export const EDGE_LINE_STYLES = [
  { id: 'bezier', label: '曲线' },
  { id: 'smoothstep', label: '平滑' },
  { id: 'straight', label: '直线' },
  { id: 'step', label: '折线' },
]

export const EDGE_COLORS = [
  { id: 'auto', label: '自动', value: '' },
  { id: 'purple', label: '紫', value: '#a78bfa' },
  { id: 'blue', label: '蓝', value: '#3b82f6' },
  { id: 'cyan', label: '青', value: '#0ea5e9' },
  { id: 'green', label: '绿', value: '#10b981' },
  { id: 'teal', label: '蓝绿', value: '#14b8a6' },
  { id: 'yellow', label: '黄', value: '#eab308' },
  { id: 'orange', label: '橙', value: '#f59e0b' },
  { id: 'red', label: '红', value: '#ef4444' },
  { id: 'pink', label: '粉', value: '#ec4899' },
  { id: 'slate', label: '石板', value: '#64748b' },
  { id: 'gray', label: '灰', value: '#94a3b8' },
]

export const EDGE_WIDTHS = [
  { id: 'auto', label: '默认', value: 0 },
  { id: 'thin', label: '细', value: 1.2 },
  { id: 'medium', label: '中', value: 2 },
  { id: 'thick', label: '粗', value: 3 },
  { id: 'bold', label: '特粗', value: 4.5 },
]

export const EDGE_DASHES = [
  { id: 'solid', label: '实线', value: 'solid' },
  { id: 'dashed', label: '虚线', value: 'dashed' },
  { id: 'dotted', label: '点线', value: 'dotted' },
  { id: 'loose', label: '疏虚线', value: 'loose' },
]
