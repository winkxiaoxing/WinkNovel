/** 画布统一选区模型 */

export function getSelectedNodes(nodes = []) {
  return nodes.filter((n) => n.selected)
}

export function getSelectedEdges(edges = []) {
  return edges.filter((e) => e.selected)
}

export function summarizeCanvasSelection(nodes = [], edges = []) {
  const selNodes = getSelectedNodes(nodes)
  const selEdges = getSelectedEdges(edges)
  const nodeCount = selNodes.length
  const edgeCount = selEdges.length
  let mode = 'none'
  if (nodeCount > 0 && edgeCount > 0) mode = 'mixed'
  else if (nodeCount > 1) mode = 'nodes'
  else if (nodeCount === 1) mode = 'node'
  else if (edgeCount > 1) mode = 'edges'
  else if (edgeCount === 1) mode = 'edge'

  return {
    nodes: selNodes,
    edges: selEdges,
    nodeCount,
    edgeCount,
    mode,
    hasSelection: nodeCount + edgeCount > 0,
  }
}

export function summarizeEdgeStyles(edges = []) {
  if (!edges.length) return { unified: true, lineStyle: 'bezier' }
  const styles = new Set(edges.map((e) => e.data?.lineStyle || 'bezier'))
  if (styles.size === 1) return { unified: true, lineStyle: [...styles][0] }
  return { unified: false, lineStyle: 'mixed' }
}

export function summarizeEdgeAnimate(edges = []) {
  if (!edges.length) return { unified: true, animated: true }
  const vals = edges.map((e) => e.animated !== false && e.data?.animated !== false)
  if (vals.every(Boolean)) return { unified: true, animated: true }
  if (vals.every((v) => !v)) return { unified: true, animated: false }
  return { unified: false, animated: true }
}

export function summarizeEdgeColors(edges = []) {
  if (!edges.length) return { unified: true, strokeColor: '' }
  const colors = new Set(edges.map((e) => e.data?.strokeColor || ''))
  if (colors.size === 1) return { unified: true, strokeColor: [...colors][0] }
  return { unified: false, strokeColor: '' }
}

export function summarizeEdgeWidth(edges = []) {
  if (!edges.length) return { unified: true, strokeWidth: 0 }
  const widths = new Set(edges.map((e) => Number(e.data?.strokeWidth) || 0))
  if (widths.size === 1) return { unified: true, strokeWidth: [...widths][0] }
  return { unified: false, strokeWidth: 0 }
}

export function summarizeEdgeDash(edges = []) {
  if (!edges.length) return { unified: true, dashStyle: 'solid' }
  const dashes = new Set(edges.map((e) => e.data?.dashStyle || 'solid'))
  if (dashes.size === 1) return { unified: true, dashStyle: [...dashes][0] }
  return { unified: false, dashStyle: 'solid' }
}

export function summarizeEdgeOpacity(edges = []) {
  if (!edges.length) return { unified: true, strokeOpacity: 0 }
  const vals = new Set(edges.map((e) => Number(e.data?.strokeOpacity) || 0))
  if (vals.size === 1) return { unified: true, strokeOpacity: [...vals][0] }
  return { unified: false, strokeOpacity: 0 }
}

export function summarizeEdgeRadius(edges = []) {
  if (!edges.length) return { unified: true, smoothStepRadius: 12 }
  const vals = new Set(edges.map((e) => {
    if (e.data?.smoothStepRadius != null) return Number(e.data.smoothStepRadius)
    return (e.data?.lineStyle || 'bezier') === 'step' ? 0 : 12
  }))
  if (vals.size === 1) return { unified: true, smoothStepRadius: [...vals][0] }
  return { unified: false, smoothStepRadius: 12 }
}

export function summarizeEdgeArrow(edges = []) {
  if (!edges.length) return { unified: true, showArrow: true }
  const vals = edges.map((e) => e.data?.showArrow !== false)
  if (vals.every(Boolean)) return { unified: true, showArrow: true }
  if (vals.every((v) => !v)) return { unified: true, showArrow: false }
  return { unified: false, showArrow: true }
}

export function summarizeEdgeAnimSpeed(edges = []) {
  if (!edges.length) return { unified: true, animSpeed: 'normal' }
  const vals = new Set(edges.map((e) => e.data?.animSpeed || 'normal'))
  if (vals.size === 1) return { unified: true, animSpeed: [...vals][0] }
  return { unified: false, animSpeed: 'normal' }
}

export function summarizeEdgeLabel(edges = []) {
  if (!edges.length) return { unified: true, label: '' }
  const vals = new Set(edges.map((e) => e.data?.label || ''))
  if (vals.size === 1) return { unified: true, label: [...vals][0] }
  return { unified: false, label: '' }
}

export function summarizeEdgeInputKey(edges = []) {
  if (!edges.length) return { unified: true, inputKey: '' }
  const values = new Set(edges.map((edge) => edge.data?.inputKey || ''))
  if (values.size === 1) return { unified: true, inputKey: [...values][0] }
  return { unified: false, inputKey: '' }
}

export function summarizeEdgeInputLabel(edges = []) {
  if (!edges.length) return { unified: true, inputLabel: '' }
  const values = new Set(edges.map((edge) => edge.data?.inputLabel || ''))
  if (values.size === 1) return { unified: true, inputLabel: [...values][0] }
  return { unified: false, inputLabel: '' }
}

export function patchSelectedEdges(edges, selectedIds, patch) {
  const ids = selectedIds instanceof Set ? selectedIds : new Set(selectedIds)
  const DATA_KEYS = [
    'lineStyle', 'animated', 'strokeColor', 'strokeWidth', 'dashStyle',
    'strokeOpacity', 'smoothStepRadius', 'showArrow', 'animSpeed', 'label',
    'inputKey', 'inputLabel',
  ]
  return edges.map((e) => {
    if (!ids.has(e.id)) return e
    const dataPatch = typeof patch === 'function' ? patch(e) : patch
    if (DATA_KEYS.some((k) => dataPatch[k] !== undefined)) {
      const nextData = { ...(e.data || {}) }
      if (dataPatch.lineStyle !== undefined) nextData.lineStyle = dataPatch.lineStyle
      if (dataPatch.animated !== undefined) nextData.animated = dataPatch.animated
      if (dataPatch.strokeColor !== undefined) {
        if (dataPatch.strokeColor) nextData.strokeColor = dataPatch.strokeColor
        else delete nextData.strokeColor
      }
      if (dataPatch.strokeWidth !== undefined) {
        if (Number(dataPatch.strokeWidth) > 0) nextData.strokeWidth = Number(dataPatch.strokeWidth)
        else delete nextData.strokeWidth
      }
      if (dataPatch.dashStyle !== undefined) {
        if (dataPatch.dashStyle && dataPatch.dashStyle !== 'solid') nextData.dashStyle = dataPatch.dashStyle
        else delete nextData.dashStyle
      }
      if (dataPatch.strokeOpacity !== undefined) {
        if (Number(dataPatch.strokeOpacity) > 0) nextData.strokeOpacity = Number(dataPatch.strokeOpacity)
        else delete nextData.strokeOpacity
      }
      if (dataPatch.smoothStepRadius !== undefined) {
        nextData.smoothStepRadius = Number(dataPatch.smoothStepRadius)
      }
      if (dataPatch.showArrow !== undefined) {
        nextData.showArrow = !!dataPatch.showArrow
      }
      if (dataPatch.animSpeed !== undefined) {
        nextData.animSpeed = dataPatch.animSpeed || 'normal'
      }
      if (dataPatch.label !== undefined) {
        const text = String(dataPatch.label || '').trim()
        if (text) nextData.label = text
        else delete nextData.label
      }
      if (dataPatch.inputKey !== undefined) {
        const text = String(dataPatch.inputKey || '').trim()
        if (text) nextData.inputKey = text
        else delete nextData.inputKey
      }
      if (dataPatch.inputLabel !== undefined) {
        const text = String(dataPatch.inputLabel || '').trim()
        if (text) nextData.inputLabel = text
        else delete nextData.inputLabel
      }
      return {
        ...e,
        animated: dataPatch.animated !== undefined ? dataPatch.animated : e.animated,
        data: nextData,
      }
    }
    return { ...e, ...dataPatch, data: { ...(e.data || {}), ...(dataPatch.data || {}) } }
  })
}

import { isProtectedNodeType } from './workflowBoundaryNodes'

export function deleteCanvasSelection(nodes, edges) {
  const initiallySelected = getSelectedNodes(nodes).filter((n) => !isProtectedNodeType(n.data?.nodeType))
  const selNodeIds = new Set(initiallySelected.map((n) => n.id))
  const selGroupIds = new Set(
    initiallySelected
      .filter((n) => n.data?._snippetGroup)
      .map((n) => n.id),
  )
  if (selGroupIds.size) {
    nodes.forEach((n) => {
      if (n.parentId && selGroupIds.has(n.parentId)) selNodeIds.add(n.id)
    })
  }
  const selEdgeIds = new Set(getSelectedEdges(edges).map((e) => e.id))
  const nextNodes = nodes.filter((n) => !selNodeIds.has(n.id))
  const nextEdges = edges.filter((e) => {
    if (selEdgeIds.has(e.id)) return false
    if (selNodeIds.has(e.source) || selNodeIds.has(e.target)) return false
    return true
  })
  return { nodes: nextNodes, edges: nextEdges }
}

export function clearCanvasSelection(nodes, edges) {
  return {
    nodes: nodes.map((n) => ({ ...n, selected: false })),
    edges: edges.map((e) => ({ ...e, selected: false })),
  }
}

export function selectOnlyNode(nodes, edges, nodeId) {
  return {
    nodes: nodes.map((n) => ({ ...n, selected: n.id === nodeId })),
    edges: edges.map((e) => ({ ...e, selected: false })),
  }
}

export function selectOnlyEdge(nodes, edges, edgeId) {
  return {
    nodes: nodes.map((n) => ({ ...n, selected: false })),
    edges: edges.map((e) => ({ ...e, selected: e.id === edgeId })),
  }
}

/** 选中节点的上游 / 下游 / 全部相连节点 */
export function selectConnectedNodes(nodes, edges, rootId, direction = 'all') {
  const nodeIds = new Set([rootId])
  if (direction === 'all' || direction === 'downstream') {
    const queue = [rootId]
    while (queue.length) {
      const id = queue.shift()
      edges.filter((e) => e.source === id).forEach((e) => {
        if (!nodeIds.has(e.target)) {
          nodeIds.add(e.target)
          queue.push(e.target)
        }
      })
    }
  }
  if (direction === 'all' || direction === 'upstream') {
    const queue = [rootId]
    const seen = new Set([rootId])
    while (queue.length) {
      const id = queue.shift()
      edges.filter((e) => e.target === id).forEach((e) => {
        if (!seen.has(e.source)) {
          seen.add(e.source)
          nodeIds.add(e.source)
          queue.push(e.source)
        }
      })
    }
  }
  return {
    nodes: nodes.map((n) => ({ ...n, selected: nodeIds.has(n.id) })),
    edges: edges.map((e) => ({ ...e, selected: false })),
  }
}

/** 选中与当前节点选区相关的连线 */
export function selectLinkedEdges(nodes, edges) {
  const selIds = new Set(getSelectedNodes(nodes).map((n) => n.id))
  if (!selIds.size) return { nodes, edges }
  return {
    nodes,
    edges: edges.map((e) => ({
      ...e,
      selected: selIds.has(e.source) || selIds.has(e.target),
    })),
  }
}

export function selectAllNodes(nodes, edges) {
  return {
    nodes: nodes.map((n) => ({ ...n, selected: true })),
    edges: edges.map((e) => ({ ...e, selected: false })),
  }
}

export function selectAllEdges(nodes, edges) {
  return {
    nodes: nodes.map((n) => ({ ...n, selected: false })),
    edges: edges.map((e) => ({ ...e, selected: true })),
  }
}

export function selectEdgeEndpoints(nodes, edges, edgeId, which = 'both') {
  const edge = edges.find((e) => e.id === edgeId)
  if (!edge) return { nodes, edges }
  const pick = (id) => {
    if (which === 'source') return id === edge.source
    if (which === 'target') return id === edge.target
    return id === edge.source || id === edge.target
  }
  return {
    nodes: nodes.map((n) => ({ ...n, selected: pick(n.id) })),
    edges: edges.map((e) => ({ ...e, selected: e.id === edgeId })),
  }
}
