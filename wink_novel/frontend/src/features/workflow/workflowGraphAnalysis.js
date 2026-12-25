/**
 * 工作流图分析 — 节点上下游、健康度 warning
 */

import { nodeMeta } from './nodeRegistry'
import { INPUT_PORT_META } from './workflowPromptCatalog'
import { readCreativePrompt, readPromptSections } from './workflowAssetConfig'
import {
  listInputReferences,
  listMalformedInputReferences,
  listNodeInputBindings,
  sanitizeInputKey,
} from './workflowInputBindings'

/** 由 start 上下文背包满足、无需连线的输入端口 */
const BACKPACK_PORTS = new Set(['context', 'plan', 'state', 'hint'])

function nodeLabel(workflow, nodeId) {
  const n = (workflow?.nodes || []).find((x) => x.id === nodeId)
  if (!n) return nodeId
  return n.data?.label || nodeMeta(n.type)?.label || n.type || nodeId
}

function resolveTargetPortKey(edge, meta) {
  const handle = edge.targetHandle || edge.target_handle
  if (handle && meta?.inputs?.includes(handle)) return handle
  return meta?.inputs?.[0] || handle || 'in'
}

function resolveSourcePortKey(workflow, edge) {
  const handle = edge.sourceHandle || edge.source_handle
  const sourceMeta = nodeMeta(workflowNodeById(workflow, edge.source)?.type)
  if (handle && sourceMeta?.outputs?.includes(handle)) return handle
  return sourceMeta?.outputs?.[0] || handle || 'out'
}

function workflowNodeById(workflow, nodeId) {
  return (workflow?.nodes || []).find((n) => n.id === nodeId)
}

function buildInputLink(workflow, edge, targetNode) {
  const meta = nodeMeta(targetNode?.type) || {}
  const sourceNode = workflowNodeById(workflow, edge.source)
  const sourceMeta = nodeMeta(sourceNode?.type) || {}
  const portKey = resolveTargetPortKey(edge, meta)
  const sourcePort = edge.sourceHandle || edge.source_handle || sourceMeta.outputs?.[0] || 'out'
  const portMeta = INPUT_PORT_META[portKey] || {}
  return {
    nodeId: edge.source,
    nodeLabel: nodeLabel(workflow, edge.source),
    nodeType: sourceNode?.type,
    portKey,
    portLabel: edge.data?.inputLabel || portMeta.label || portKey,
    inputKey: edge.data?.inputKey || portKey,
    reference: `{{inputs.${edge.data?.inputKey || portKey}}}`,
    sourcePort,
    sourcePortLabel: sourceMeta.outputLabels?.[sourcePort] || sourcePort,
    edgeId: edge.id,
    status: 'connected',
    direction: 'in',
  }
}

function buildOutputLink(workflow, edge, sourceNode) {
  const meta = nodeMeta(sourceNode?.type) || {}
  const targetNode = workflowNodeById(workflow, edge.target)
  const targetMeta = nodeMeta(targetNode?.type) || {}
  const sourcePort = resolveSourcePortKey(workflow, edge)
  const targetPort = edge.targetHandle || edge.target_handle || targetMeta.inputs?.[0] || 'in'
  const targetPortMeta = INPUT_PORT_META[targetPort] || {}
  return {
    nodeId: edge.target,
    nodeLabel: nodeLabel(workflow, edge.target),
    nodeType: targetNode?.type,
    portKey: sourcePort,
    portLabel: meta.outputLabels?.[sourcePort] || sourcePort,
    targetPort,
    targetPortLabel: targetPortMeta.label || targetPort,
    edgeId: edge.id,
    status: 'connected',
    direction: 'out',
  }
}

/**
 * @param {object} workflow
 * @param {string} nodeId
 */
export function analyzeNodeFlow(workflow, nodeId) {
  const node = workflowNodeById(workflow, nodeId)
  if (!node) {
    return { inputs: [], outputs: [], missing: [], warnings: [] }
  }
  const meta = nodeMeta(node.type) || {}
  const edges = workflow?.edges || []
  const inEdges = edges.filter((e) => e.target === nodeId)
  const outEdges = edges.filter((e) => e.source === nodeId)

  const inputs = inEdges.map((e) => buildInputLink(workflow, e, node))
  const outputs = outEdges.map((e) => buildOutputLink(workflow, e, node))

  const connectedPorts = new Set(
    inEdges.map((e) => e.targetHandle || e.target_handle || meta.inputs?.[0]).filter(Boolean),
  )
  const hasStart = (workflow?.nodes || []).some((n) => n.type === 'start')
  const missing = (meta.inputs || []).filter((p) => {
    if (connectedPorts.has(p)) return false
    if (hasStart && BACKPACK_PORTS.has(p)) return false
    if (node.type === 'start') return false
    return true
  })

  const warnings = []
  for (const port of missing) {
    const portMeta = INPUT_PORT_META[port] || {}
    warnings.push(`输入端口「${portMeta.label || port}」尚未连线`)
  }
  if (node.type !== 'start' && (meta.inputs || []).some((p) => !BACKPACK_PORTS.has(p)) && !inEdges.length) {
    const needsWire = (meta.inputs || []).filter((p) => !BACKPACK_PORTS.has(p) || !hasStart)
    if (needsWire.length) warnings.push('此节点需要上游内容连线（上下文由「开始」背包提供，无需连线）')
  }
  if ((meta.outputs || []).length && !outEdges.length && node.type !== 'end' && node.type !== 'start') {
    warnings.push('此节点尚无下游引用')
  }

  return { inputs, outputs, missing, warnings, nodeLabel: nodeLabel(workflow, nodeId) }
}

/** 工作流级健康度 warnings（不阻断保存） */
export function analyzeWorkflowHealth(workflow) {
  const warnings = []
  const nodes = workflow?.nodes || []
  const edges = workflow?.edges || []

  if (!nodes.some((n) => n.type === 'start')) {
    warnings.push({ message: '缺少「开始」节点，无法构建上下文背包', nodeId: '' })
  }
  if (!nodes.some((n) => n.type === 'end')) {
    warnings.push({ message: '缺少「结束」节点，无法收束输出', nodeId: '' })
  }

  const endNode = nodes.find((n) => n.type === 'end')
  if (endNode) {
    const endIn = edges.filter((e) => e.target === endNode.id)
    const fromEditor = endIn.some((e) => nodes.find((n) => n.id === e.source)?.type === 'editor_agent')
    if (!fromEditor && endIn.length === 0) {
      warnings.push({ message: '「结束」节点建议连接「编辑 Agent」输出', nodeId: endNode.id })
    }
  }

  const hasProducer = nodes.some((n) => ['write', 'transform_agent', 'character_agent'].includes(n.type))
  const hasEditor = nodes.some((n) => n.type === 'editor_agent')
  if (hasProducer && !hasEditor && nodes.some((n) => n.type === 'end')) {
    warnings.push({ message: '建议在「编辑 Agent」汇总后再连接「结束」', nodeId: '' })
  }

  for (const n of nodes) {
    const flow = analyzeNodeFlow(workflow, n.id)
    for (const w of flow.warnings) {
      if (w.includes('尚未连线') && w.includes('上下文')) continue
      if (w.includes('尚未连线') || w.includes('需要上游')) {
        warnings.push({ message: `${nodeLabel(workflow, n.id)}：${w}`, nodeId: n.id })
      }
    }

    const bindings = listNodeInputBindings(workflow, n.id)
    const availableKeys = new Set(bindings.map((binding) => binding.key))
    const promptConfig = n.config || n.data?.config || {}
    const promptText = readCreativePrompt(promptConfig)
    const sections = readPromptSections(promptConfig)
    const references = listInputReferences(promptText)
    for (const key of references) {
      if (!availableKeys.has(key)) {
        warnings.push({
          message: `${nodeLabel(workflow, n.id)}：Prompt 引用了未连接的 {{inputs.${key}}}`,
          nodeId: n.id,
        })
      }
    }
    for (const invalid of listMalformedInputReferences(promptText)) {
      warnings.push({
        message: `${nodeLabel(workflow, n.id)}：Prompt 包含无效局部输入变量 ${invalid}`,
        nodeId: n.id,
      })
    }
    const misplaced = listInputReferences(`${sections.exec}\n${sections.output}`)
    if (misplaced.length) {
      warnings.push({
        message: `${nodeLabel(workflow, n.id)}：局部输入引用应放在“输入说明”，运行时真实内容只注入第二层 system`,
        nodeId: n.id,
      })
    }
    const rawKeys = edges
      .filter((edge) => edge.target === n.id)
      .map((edge) => sanitizeInputKey(edge.data?.inputKey || 'input'))
    if (new Set(rawKeys).size !== rawKeys.length) {
      warnings.push({
        message: `${nodeLabel(workflow, n.id)}：存在重名局部输入，保存时将自动追加序号`,
        nodeId: n.id,
      })
    }
  }

  for (const n of nodes) {
    if (n.type === 'condition') {
      const outs = edges.filter((e) => e.source === n.id)
      if (outs.length < 2) {
        warnings.push({ message: `条件分支「${nodeLabel(workflow, n.id)}」建议连接 pass / fail 两路`, nodeId: n.id })
      }
    }
  }

  const dangling = edges.filter((e) => {
    const ids = new Set(nodes.map((nd) => nd.id))
    return !ids.has(e.source) || !ids.has(e.target)
  })
  if (dangling.length) {
    warnings.push({ message: `存在 ${dangling.length} 条悬空连线`, nodeId: '' })
  }

  return warnings
}

export function getRelatedHighlightIds(workflow, nodeId) {
  const flow = analyzeNodeFlow(workflow, nodeId)
  const nodeIds = new Set([nodeId])
  const edgeIds = new Set()
  for (const link of [...flow.inputs, ...flow.outputs]) {
    if (link.nodeId) nodeIds.add(link.nodeId)
    if (link.edgeId) edgeIds.add(link.edgeId)
  }
  return { nodeIds: [...nodeIds], edgeIds: [...edgeIds] }
}
