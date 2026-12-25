import { NODE_TYPES } from './nodeRegistry'
import { analyzeWorkflowHealth } from './workflowGraphAnalysis'
import {
  isSnippetPortType,
} from './workflowSnippetUtils'
import { hasExecutableWorkflowNode } from './workflowExecutablePolicy'

function workflowNodeType(node) {
  return node?.data?.nodeType || node?.type || ''
}

function isLoopRetryEdge(edge, nodeById) {
  return (
    workflowNodeType(nodeById.get(String(edge?.source || ''))) === 'loop'
    && String(edge?.sourceHandle || '') === 'retry'
  )
}

function buildAdjacency(edges, nodes = []) {
  const adj = new Map()
  const indegree = new Map()
  const nodeById = new Map((nodes || []).map((node) => [String(node.id), node]))
  for (const e of edges) {
    if (isLoopRetryEdge(e, nodeById)) continue
    if (!adj.has(e.source)) adj.set(e.source, [])
    adj.get(e.source).push(e.target)
    indegree.set(e.target, (indegree.get(e.target) || 0) + 1)
    if (!indegree.has(e.source)) indegree.set(e.source, indegree.get(e.source) || 0)
  }
  return { adj, indegree }
}

function resolveConnectionHandles(sourceMeta, targetMeta, sourceHandleId, targetHandleId) {
  const outs = sourceMeta.outputs || []
  const ins = targetMeta.inputs || []
  let sourceHandle = sourceHandleId || ''
  let targetHandle = targetHandleId || ''
  if (!sourceHandle && outs.length === 1) sourceHandle = outs[0]
  if (!targetHandle && ins.length === 1) targetHandle = ins[0]
  if (!targetHandle && sourceHandle && ins.includes(sourceHandle)) targetHandle = sourceHandle
  if (!sourceHandle && targetHandle && outs.includes(targetHandle)) sourceHandle = targetHandle
  return { sourceHandle, targetHandle }
}

export function normalizeWorkflowConnection(nodes, connection) {
  const sourceNode = (nodes || []).find((n) => n.id === connection?.source)
  const targetNode = (nodes || []).find((n) => n.id === connection?.target)
  if (!sourceNode || !targetNode) return connection
  const sourceType = sourceNode.data?.nodeType || sourceNode.type
  const targetType = targetNode.data?.nodeType || targetNode.type
  const sourceMeta = NODE_TYPES[sourceType] || {}
  const targetMeta = NODE_TYPES[targetType] || {}
  const rawSourceHandle = connection?.sourceHandle || ''
  const rawTargetHandle = connection?.targetHandle || ''
  const sourceHandle = sourceType === 'snippet' && rawSourceHandle === 'snippet-out'
    ? 'out'
    : rawSourceHandle
  const targetHandle = targetType === 'snippet' && rawTargetHandle === 'snippet-in'
    ? 'in'
    : rawTargetHandle
  const resolved = resolveConnectionHandles(sourceMeta, targetMeta, sourceHandle, targetHandle)
  return {
    ...connection,
    sourceHandle: resolved.sourceHandle || undefined,
    targetHandle: resolved.targetHandle || undefined,
  }
}

function validatePortCompatibility(sourceMeta, targetMeta, sourceHandle, targetHandle) {
  const outs = sourceMeta.outputs || []
  const ins = targetMeta.inputs || []
  if (!outs.length) {
    return { valid: false, message: `「${sourceMeta.label || '源节点'}」没有可输出端口` }
  }
  if (!ins.length) {
    return { valid: false, message: `「${targetMeta.label || '目标节点'}」没有可输入端口` }
  }
  if (sourceHandle && !outs.includes(sourceHandle)) {
    return { valid: false, message: `无效输出端口：${sourceHandle}` }
  }
  if (targetHandle && !ins.includes(targetHandle)) {
    return { valid: false, message: `无效输入端口：${targetHandle}` }
  }
  return { valid: true, message: '' }
}

export function validateWorkflowConnection(nodes, edges, connection) {
  const source = String(connection?.source || '')
  const target = String(connection?.target || '')
  if (!source || !target) return { valid: false, message: '连线缺少源节点或目标节点' }
  if (source === target) return { valid: false, message: '不能连接节点自身' }
  const sourceNode = (nodes || []).find((n) => n.id === source)
  const targetNode = (nodes || []).find((n) => n.id === target)
  if (!sourceNode || !targetNode) return { valid: false, message: '连线引用了不存在的节点' }
  const sourceType = sourceNode.data?.nodeType || sourceNode.type
  const targetType = targetNode.data?.nodeType || targetNode.type
  const sourceHandleId = String(connection?.sourceHandle || '')
  const targetHandleId = String(connection?.targetHandle || '')

  if (sourceType === 'snippetGroup' || targetType === 'snippetGroup') {
    const validSourceHandles = new Set(['snippet-out', 'snippet-port-out'])
    const validTargetHandles = new Set(['snippet-in', 'snippet-port-in'])
    if (sourceType === 'snippetGroup' && sourceHandleId && !validSourceHandles.has(sourceHandleId)) {
      return { valid: false, message: `无效片段输出端口：${sourceHandleId}` }
    }
    if (targetType === 'snippetGroup' && targetHandleId && !validTargetHandles.has(targetHandleId)) {
      return { valid: false, message: `无效片段输入端口：${targetHandleId}` }
    }
    if (sourceType === 'snippetGroup' && sourceHandleId === 'snippet-port-out') {
      if (targetNode.parentId !== sourceNode.id) {
        return { valid: false, message: '片段输入只能连向当前分组内部节点' }
      }
      return { valid: true, message: '' }
    }
    if (targetType === 'snippetGroup' && targetHandleId === 'snippet-port-in') {
      if (sourceNode.parentId !== targetNode.id) {
        return { valid: false, message: '片段输出只能来自当前分组内部节点' }
      }
      return { valid: true, message: '' }
    }
    if (sourceType === 'snippetGroup' && sourceHandleId === 'snippet-out' && targetNode.parentId === sourceNode.id) {
      return { valid: false, message: '片段对外输出不能直接连回片段内部节点' }
    }
    if (targetType === 'snippetGroup' && targetHandleId === 'snippet-in' && sourceNode.parentId === targetNode.id) {
      return { valid: false, message: '片段对外输入不能直接由片段内部节点提供' }
    }
    return { valid: true, message: '' }
  }

  if (
    sourceType === 'snippet_port_in'
    || (sourceType === 'snippetEdgeAnchor' && sourceNode.data?.anchorKind === 'in')
  ) {
    if (
      targetType === 'snippet_port_in'
      || targetType === 'snippet_port_out'
      || (targetType === 'snippetEdgeAnchor' && targetNode.data?.anchorKind === 'in')
    ) {
      return { valid: false, message: '边界连接点不能互连' }
    }
    return { valid: true, message: '' }
  }
  if (
    targetType === 'snippet_port_out'
    || (targetType === 'snippetEdgeAnchor' && targetNode.data?.anchorKind === 'out')
  ) {
    if (
      sourceType === 'snippet_port_in'
      || sourceType === 'snippet_port_out'
      || (sourceType === 'snippetEdgeAnchor' && sourceNode.data?.anchorKind === 'out')
    ) {
      return { valid: false, message: '边界连接点不能连到边界' }
    }
    return { valid: true, message: '' }
  }
  if (isSnippetPortType(sourceType) || isSnippetPortType(targetType)) {
    return { valid: false, message: '无效的片段边界连线' }
  }

  const sourceMeta = NODE_TYPES[sourceType] || {}
  const targetMeta = NODE_TYPES[targetType] || {}
  const rawSourceHandle = sourceHandleId
  const rawTargetHandle = targetHandleId
  const sourceHandle = sourceType === 'snippet' && rawSourceHandle === 'snippet-out'
    ? 'out'
    : rawSourceHandle
  const targetHandle = targetType === 'snippet' && rawTargetHandle === 'snippet-in'
    ? 'in'
    : rawTargetHandle
  const resolved = resolveConnectionHandles(sourceMeta, targetMeta, sourceHandle, targetHandle)
  const portCheck = validatePortCompatibility(
    sourceMeta,
    targetMeta,
    resolved.sourceHandle,
    resolved.targetHandle,
  )
  if (!portCheck.valid) return portCheck
  const duplicated = (edges || []).some((edge) => (
    edge.source === source
    && edge.target === target
    && String(edge.sourceHandle || '') === resolved.sourceHandle
    && String(edge.targetHandle || '') === resolved.targetHandle
  ))
  if (duplicated) return { valid: false, message: '这条连线已经存在' }
  return { valid: true, message: '' }
}

export function validateWorkflow(workflow, { requireExecutable = true } = {}) {
  const errors = []
  const nodes = workflow?.nodes || []
  const edges = workflow?.edges || []
  if (!nodes.length) {
    errors.push('工作流至少需要一个节点')
    return { valid: false, errors, warnings: [] }
  }
  const nodeIdList = nodes.map((n) => n.id)
  const nodeIds = new Set(nodeIdList)
  if (nodeIds.size !== nodeIdList.length) {
    errors.push('工作流包含重复节点 id')
  }
  for (const e of edges) {
    if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) {
      errors.push(`连线 ${e.id || ''} 引用了不存在的节点`)
    }
    const checked = validateWorkflowConnection(nodes, edges.filter((edge) => edge.id !== e.id), e)
    if (!checked.valid) errors.push(`连线 ${e.id || ''} ${checked.message}`)
  }
  for (const n of nodes) {
    const type = workflowNodeType(n)
    if (!NODE_TYPES[type]) {
      errors.push(`未知节点类型：${type || n.id}`)
    }
  }
  const { indegree, adj } = buildAdjacency(edges, nodes)
  const q = [...nodeIds].filter((id) => (indegree.get(id) || 0) === 0)
  let visited = 0
  const qCopy = [...q]
  while (qCopy.length) {
    const cur = qCopy.shift()
    visited += 1
    for (const nxt of adj.get(cur) || []) {
      indegree.set(nxt, (indegree.get(nxt) || 0) - 1)
      if (indegree.get(nxt) === 0) qCopy.push(nxt)
    }
  }
  if (visited < nodes.length) {
    errors.push('工作流存在环路，请检查连线')
  }

  if (requireExecutable && !hasExecutableWorkflowNode(nodes)) {
    errors.push('工作流需要至少一个可执行节点（Agent、写作、润色、检查、状态更新、人工确认或非空片段）')
  }
  for (const n of nodes) {
    if (workflowNodeType(n) === 'snippet') {
      const innerNodes = n.snippet?.nodes || n.data?.snippet?.nodes || []
      if (!innerNodes.length) {
        errors.push(`片段「${n.data?.label || n.id}」内部为空`)
      }
    }
  }
  const warnings = analyzeWorkflowHealth(workflow).map((w) => w.message)
  const deduped = [...new Set(errors)]
  return { valid: deduped.length === 0, errors: deduped, warnings }
}

export function validateWorkflowDraft(workflow) {
  return validateWorkflow(workflow, { requireExecutable: false })
}

export function detectCycle(edges, nodeIds, nodes = []) {
  const { indegree, adj } = buildAdjacency(edges, nodes)
  const q = [...nodeIds].filter((id) => (indegree.get(id) || 0) === 0)
  let visited = 0
  while (q.length) {
    const cur = q.shift()
    visited += 1
    for (const nxt of adj.get(cur) || []) {
      indegree.set(nxt, (indegree.get(nxt) || 0) - 1)
      if (indegree.get(nxt) === 0) q.push(nxt)
    }
  }
  return visited < nodeIds.length
}
