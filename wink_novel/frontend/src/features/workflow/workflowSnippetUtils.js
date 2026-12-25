import { NODE_TYPES, deriveWorkflowVariables } from './nodeRegistry'
import { saveWorkflowSnippet } from './workflowSnippetsStore'
import { isProtectedNodeType } from './workflowBoundaryNodes'

export const SNIPPET_PORT_IN_ID = '__snippet_port_in__'
export const SNIPPET_PORT_OUT_ID = '__snippet_port_out__'
export const SNIPPET_PORT_TYPES = new Set(['snippet_port_in', 'snippet_port_out'])

export function isSnippetPortType(nodeType) {
  return SNIPPET_PORT_TYPES.has(nodeType)
}

export function deriveSnippetIoBindings(snippet) {
  const edges = snippet?.edges || []
  const inputs = edges
    .filter((e) => e.source === SNIPPET_PORT_IN_ID)
    .map((e) => ({ nodeId: e.target, port: e.targetHandle || 'in' }))
  const outputs = edges
    .filter((e) => e.target === SNIPPET_PORT_OUT_ID)
    .map((e) => ({ nodeId: e.source, port: e.sourceHandle || 'out' }))
  return { inputs, outputs }
}

const _AGENT_NODE_W = 260
const _AGENT_NODE_H = 183
const ANCHOR_SIZE = 12
const DEFAULT_PREVIEW_WIDTH = 536

function pickEntryNode(agentNodes, edges) {
  const agentIds = new Set(agentNodes.map((n) => n.id))
  const hasIncoming = new Set(
    edges
      .filter((e) => agentIds.has(e.target) && e.source !== SNIPPET_PORT_IN_ID)
      .map((e) => e.target),
  )
  const entries = agentNodes.filter((n) => !hasIncoming.has(n.id))
  const pool = entries.length ? entries : agentNodes
  return [...pool].sort((a, b) => (a.position?.x || 0) - (b.position?.x || 0))[0]
}

function pickExitNode(agentNodes, edges) {
  const agentIds = new Set(agentNodes.map((n) => n.id))
  const hasOutgoing = new Set(
    edges
      .filter((e) => agentIds.has(e.source) && e.target !== SNIPPET_PORT_OUT_ID)
      .map((e) => e.source),
  )
  const exits = agentNodes.filter((n) => !hasOutgoing.has(n.id))
  const pool = exits.length ? exits : agentNodes
  return [...pool].sort((a, b) => (b.position?.x || 0) - (a.position?.x || 0))[0]
}

/** 补全子画布左右边缘到首/末节点的默认连线 */
export function ensureSnippetDefaultIoEdges(agentNodes, edges = []) {
  if (!agentNodes?.length) return edges || []
  const agentIds = new Set(agentNodes.map((n) => n.id))
  const result = [...(edges || [])]
  const hasInEdge = result.some(
    (e) => e.source === SNIPPET_PORT_IN_ID && agentIds.has(e.target),
  )
  const hasOutEdge = result.some(
    (e) => e.target === SNIPPET_PORT_OUT_ID && agentIds.has(e.source),
  )

  if (!hasInEdge) {
    const first = pickEntryNode(agentNodes, result)
    if (first) {
      result.push({
        id: `edge_${SNIPPET_PORT_IN_ID}_${first.id}`,
        source: SNIPPET_PORT_IN_ID,
        target: first.id,
        sourceHandle: 'out',
        targetHandle: null,
        data: {},
      })
    }
  }
  if (!hasOutEdge) {
    const last = pickExitNode(agentNodes, result)
    if (last) {
      result.push({
        id: `edge_${last.id}_${SNIPPET_PORT_OUT_ID}`,
        source: last.id,
        target: SNIPPET_PORT_OUT_ID,
        sourceHandle: null,
        targetHandle: 'in',
        data: {},
      })
    }
  }
  return result
}

/** 子画布：去掉 start/end，补左右边缘锚点与默认 I/O 连线 */
export function prepareSnippetForEmbeddedCanvas(
  snippet,
  previewWidth = DEFAULT_PREVIEW_WIDTH,
  previewHeight = 232,
) {
  const rawNodes = snippet?.nodes || []
  const rawEdges = snippet?.edges || []

  const agentNodes = rawNodes.filter((n) => !isProtectedNodeType(n.type) && !isSnippetPortType(n.type))
  const agentIds = new Set(agentNodes.map((n) => n.id))

  let edges = rawEdges.filter((e) => {
    const sourceOk = agentIds.has(e.source) || e.source === SNIPPET_PORT_IN_ID
    const targetOk = agentIds.has(e.target) || e.target === SNIPPET_PORT_OUT_ID
    return sourceOk && targetOk
  })
  edges = ensureSnippetDefaultIoEdges(agentNodes, edges)

  const safePreviewWidth = Math.max(120, Number(previewWidth) || DEFAULT_PREVIEW_WIDTH)
  const anchorY = Math.max(8, (previewHeight / 2) - (ANCHOR_SIZE / 2))

  const portIn = {
    id: SNIPPET_PORT_IN_ID,
    type: 'snippet_port_in',
    position: { x: -ANCHOR_SIZE, y: anchorY },
    config: {},
    data: { label: '输入' },
  }
  const portOut = {
    id: SNIPPET_PORT_OUT_ID,
    type: 'snippet_port_out',
    position: { x: safePreviewWidth, y: anchorY },
    config: {},
    data: { label: '输出' },
  }

  return {
    nodes: [portIn, portOut, ...agentNodes],
    edges,
  }
}

/** 保存子画布：剥离边界端口，保留纯 Agent 图 */
export function serializeSnippetFromEmbeddedCanvas(snippet) {
  const nodes = (snippet?.nodes || []).filter((n) => (
    !isProtectedNodeType(n.type) && !isSnippetPortType(n.type)
  ))
  const agentIds = new Set(nodes.map((n) => n.id))
  const edges = (snippet?.edges || []).filter((e) => {
    const sourceOk = agentIds.has(e.source) || e.source === SNIPPET_PORT_IN_ID
    const targetOk = agentIds.has(e.target) || e.target === SNIPPET_PORT_OUT_ID
    return sourceOk && targetOk
  })
  return { nodes, edges }
}

/** 从工作流选区构建片段内容（相对坐标） */
export function buildSnippetContentFromWorkflow(workflow, nodeIds) {
  const idSet = new Set(nodeIds || [])
  if (!idSet.size) return { nodes: [], edges: [] }

  const selectedNodes = (workflow?.nodes || []).filter((n) => idSet.has(n.id))
  if (!selectedNodes.length) return { nodes: [], edges: [] }

  const internalEdges = (workflow?.edges || []).filter(
    (e) => idSet.has(e.source) && idSet.has(e.target),
  )

  const minX = Math.min(...selectedNodes.map((n) => n.position?.x || 0))
  const minY = Math.min(...selectedNodes.map((n) => n.position?.y || 0))

  return {
    nodes: selectedNodes.map((n) => {
      const base = {
        id: n.id,
        type: n.type,
        position: {
          x: (n.position?.x || 0) - minX + 32,
          y: (n.position?.y || 0) - minY,
        },
        config: n.config ? JSON.parse(JSON.stringify(n.config)) : {},
        data: n.data ? JSON.parse(JSON.stringify(n.data)) : undefined,
      }
      if (n.type === 'snippet' && n.snippet) {
        base.snippet = JSON.parse(JSON.stringify(n.snippet))
      }
      return base
    }),
    edges: ensureSnippetDefaultIoEdges(
      selectedNodes,
      internalEdges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle || null,
        targetHandle: e.targetHandle || null,
        data: e.data ? JSON.parse(JSON.stringify(e.data)) : {},
      })),
    ),
  }
}

export function getSnippetStats(snippet) {
  const nodes = snippet?.nodes || []
  const edges = snippet?.edges || []
  return {
    nodeCount: nodes.length,
    edgeCount: edges.length,
    stepCount: Math.max(1, edges.length + (nodes.length > 1 ? 1 : 0)),
  }
}

export function snippetHasWriteNode(snippet) {
  return (snippet?.nodes || []).some((n) => {
    if (n.type === 'write') return true
    if (n.type === 'gate') return true
    return false
  })
}

/** 创建折叠片段节点（画布上显示内嵌画布区域） */
export function createSnippetFlowNode(snippetRecord, position, idGen) {
  const nodeId = idGen()
  const content = {
    nodes: JSON.parse(JSON.stringify(snippetRecord.nodes || [])),
    edges: JSON.parse(JSON.stringify(snippetRecord.edges || [])),
  }
  return {
    id: nodeId,
    type: 'workflowNode',
    position: { x: position.x - 280, y: position.y - 180 },
    width: 560,
    height: 360,
    data: {
      nodeType: 'snippet',
      label: snippetRecord.name || '流程片段',
      config: {
        snippetId: snippetRecord.id || '',
        description: snippetRecord.description || '',
        display_width: 560,
        display_height: 360,
      },
      snippet: content,
    },
  }
}

/** 工作流模板 → 片段内部结构（相对坐标） */
export function workflowTemplateToSnippetContent(template) {
  const nodeIds = (template?.nodes || []).map((n) => n.id)
  if (!nodeIds.length) return { nodes: [], edges: [] }
  return buildSnippetContentFromWorkflow(template, nodeIds)
}

/** 工作流模板 → 折叠块画布节点（与流程片段相同展示） */
export function createWorkflowTemplateFlowNode(template, position, idGen, { isOfficial = false } = {}) {
  const content = workflowTemplateToSnippetContent(template)
  if (!content.nodes?.length) return null
  const nodeId = idGen()
  return {
    id: nodeId,
    type: 'workflowNode',
    position: { x: position.x - 280, y: position.y - 180 },
    width: 560,
    height: 360,
    data: {
      nodeType: 'snippet',
      label: template.name || template.id || '工作流组件',
        config: {
          sourceType: 'workflow',
          templateId: template.id || '',
          isOfficial: !!isOfficial,
          description: template.description || '',
          display_width: 560,
          display_height: 360,
        },
      snippet: content,
    },
  }
}

export function isWorkflowBlockNode(node) {
  return node?.data?.nodeType === 'snippet'
    && node?.data?.config?.sourceType === 'workflow'
}

export function getWorkflowBlockMeta(node) {
  const cfg = node?.data?.config || {}
  if (cfg.sourceType !== 'workflow') return null
  return {
    templateId: cfg.templateId || '',
    isOfficial: !!cfg.isOfficial,
    description: cfg.description || '',
  }
}

export function snippetToMiniWorkflow(snippet) {
  return {
    nodes: snippet?.nodes || [],
    edges: snippet?.edges || [],
  }
}

export function describeSnippetAgents(snippet, limit = 3) {
  const labels = (snippet?.nodes || [])
    .map((n) => n.data?.label || NODE_TYPES[n.type]?.label || n.type)
    .filter(Boolean)
  if (!labels.length) return '空片段'
  if (labels.length <= limit) return labels.join(' · ')
  return `${labels.slice(0, limit).join(' · ')} +${labels.length - limit}`
}

export function describeSnippetBindingLabels(snippet, bindings) {
  const nodeById = new Map((snippet?.nodes || []).map((n) => [n.id, n]))
  const labelOf = (nodeId) => {
    const node = nodeById.get(nodeId)
    return node?.data?.label || NODE_TYPES[node?.type]?.label || nodeId
  }
  const inputs = (bindings?.inputs || []).map((b) => labelOf(b.nodeId))
  const outputs = (bindings?.outputs || []).map((b) => labelOf(b.nodeId))
  return {
    inputs: inputs.length ? inputs.join(' · ') : '',
    outputs: outputs.length ? outputs.join(' · ') : '',
  }
}

/** 片段 footer：合并外部连线与内部 I/O 绑定 */
export function describeSnippetFooterIo(snippet, bindings, flowLinks) {
  const internal = describeSnippetBindingLabels(snippet, bindings)
  const externalIn = (flowLinks?.inputs || []).map((item) => item.label).filter(Boolean)
  const externalOut = (flowLinks?.outputs || []).map((item) => item.label).filter(Boolean)

  const buildInputText = () => {
    const parts = []
    if (externalIn.length) parts.push(`← ${externalIn.join(' · ')}`)
    if (internal.inputs) parts.push(`→ ${internal.inputs}`)
    return parts.length ? parts.join('  ') : '未连接'
  }

  const buildOutputText = () => {
    const parts = []
    if (internal.outputs) parts.push(`← ${internal.outputs}`)
    if (externalOut.length) parts.push(`→ ${externalOut.join(' · ')}`)
    return parts.length ? parts.join('  ') : '未连接'
  }

  return {
    inputs: buildInputText(),
    outputs: buildOutputText(),
    hasExternalIn: externalIn.length > 0,
    hasExternalOut: externalOut.length > 0,
    hasInternalIn: !!internal.inputs,
    hasInternalOut: !!internal.outputs,
  }
}

/** 片段内部节点 → 变量列表 */
export function deriveSnippetVariables(snippet) {
  const wf = {
    nodes: (snippet?.nodes || []).map((n) => ({
      id: n.id,
      type: n.type,
      data: { label: n.data?.label },
      config: n.config || {},
    })),
    edges: snippet?.edges || [],
  }
  return deriveWorkflowVariables(wf)
}

/** 片段 → 可在创作台编辑的工作流 */
export function snippetToEditableWorkflow(snippet) {
  if (!snippet?.id) throw new Error('片段缺少 id')
  return {
    id: `snippet_edit_${snippet.id}`,
    snippetEditId: snippet.id,
    name: snippet.name || '流程片段',
    description: snippet.description || '',
    scope: 'chapter',
    version: 1,
    preset: false,
    nodes: (snippet.nodes || []).map((n) => ({
      id: n.id,
      type: n.type,
      position: { ...(n.position || { x: 0, y: 0 }) },
      config: JSON.parse(JSON.stringify(n.config || {})),
      data: n.data ? JSON.parse(JSON.stringify(n.data)) : undefined,
    })),
    edges: JSON.parse(JSON.stringify(snippet.edges || [])),
  }
}

export function isSnippetEditWorkflow(workflow) {
  if (!workflow) return false
  if (workflow.snippetEditId) return true
  return String(workflow.id || '').startsWith('snippet_edit_')
}

export function getSnippetEditId(workflow) {
  if (workflow?.snippetEditId) return workflow.snippetEditId
  const id = String(workflow?.id || '')
  if (id.startsWith('snippet_edit_')) return id.slice('snippet_edit_'.length)
  return ''
}

/** 将创作台中的片段编辑工作流写回片段库 */
export function syncWorkflowToSnippet(workflow) {
  const snippetId = getSnippetEditId(workflow)
  if (!snippetId) throw new Error('不是片段编辑工作流')
  return saveWorkflowSnippet({
    id: snippetId,
    name: workflow.name || '流程片段',
    description: workflow.description || '',
    nodes: workflow.nodes || [],
    edges: workflow.edges || [],
  })
}
