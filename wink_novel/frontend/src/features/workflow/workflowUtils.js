/** 自动布局策略预设 */
import { workflowToFlow } from './nodeRegistry'
import { buildClipboardPayload, pasteClipboardPayload } from './canvasActions'

export const LAYOUT_PRESETS = {
  linear: { colW: 300, rowH: 203, layerGap: 48, align: 'center' },
  tree: { colW: 300, rowH: 203, layerGap: 64, align: 'center' },
  compact: { colW: 280, rowH: 195, layerGap: 36, align: 'start' },
}

/** 按拓扑层级对工作流节点做水平自动布局 */
export function autoLayoutWorkflow(workflow, strategy = 'tree') {
  const nodes = [...(workflow?.nodes || [])]
  const edges = workflow?.edges || []
  if (!nodes.length) return workflow

  const preset = LAYOUT_PRESETS[strategy] || LAYOUT_PRESETS.tree
  const { colW, rowH, layerGap, align } = preset

  const inDeg = {}
  const adj = {}
  for (const n of nodes) {
    inDeg[n.id] = 0
    adj[n.id] = []
  }
  for (const e of edges) {
    if (!adj[e.source]) adj[e.source] = []
    adj[e.source].push(e.target)
    if (inDeg[e.target] !== undefined) inDeg[e.target] += 1
  }

  const layers = []
  const queue = nodes.filter((n) => (inDeg[n.id] || 0) === 0).map((n) => n.id)
  const seen = new Set()

  while (queue.length) {
    const layer = [...queue]
    layers.push(layer)
    queue.length = 0
    for (const id of layer) {
      if (seen.has(id)) continue
      seen.add(id)
      for (const next of adj[id] || []) {
        inDeg[next] -= 1
        if (inDeg[next] <= 0) queue.push(next)
      }
    }
  }

  for (const n of nodes) {
    if (!seen.has(n.id)) {
      layers.push([n.id])
      seen.add(n.id)
    }
  }

  const maxLayerHeight = Math.max(...layers.map((l) => l.length), 1)
  const posMap = {}

  layers.forEach((layer, col) => {
    const layerHeight = layer.length * rowH
    const offsetY = align === 'center'
      ? Math.max(0, (maxLayerHeight * rowH - layerHeight) / 2)
      : 0
    layer.forEach((id, row) => {
      posMap[id] = {
        x: layerGap + col * colW,
        y: layerGap + offsetY + row * rowH,
      }
    })
  })

  return {
    ...workflow,
    nodes: nodes.map((n) => ({
      ...n,
      position: posMap[n.id] || n.position || { x: 0, y: 0 },
    })),
  }
}

/** 仅对指定节点 id 重排，其余节点保持原位；以选区左上角为锚点，避免跳到画布原点 */
export function autoLayoutSelectedNodes(workflow, nodeIds, strategy = 'tree') {
  const ids = new Set(nodeIds || [])
  if (!ids.size || ids.size < 2) return workflow

  const selected = (workflow?.nodes || []).filter((n) => ids.has(n.id))
  const anchorX = Math.min(...selected.map((n) => n.position?.x ?? 0))
  const anchorY = Math.min(...selected.map((n) => n.position?.y ?? 0))

  const sub = {
    ...workflow,
    nodes: selected,
    edges: (workflow?.edges || []).filter((e) => ids.has(e.source) && ids.has(e.target)),
  }
  const laid = autoLayoutWorkflow(sub, strategy)
  if (!laid.nodes.length) return workflow

  const laidMinX = Math.min(...laid.nodes.map((n) => n.position?.x ?? 0))
  const laidMinY = Math.min(...laid.nodes.map((n) => n.position?.y ?? 0))
  const dx = anchorX - laidMinX
  const dy = anchorY - laidMinY

  const posMap = Object.fromEntries(
    laid.nodes.map((n) => [n.id, {
      x: (n.position?.x ?? 0) + dx,
      y: (n.position?.y ?? 0) + dy,
    }]),
  )

  return {
    ...workflow,
    nodes: (workflow?.nodes || []).map((n) => (
      ids.has(n.id) ? { ...n, position: posMap[n.id] || n.position } : n
    )),
  }
}

/** 在画布 flow 坐标系内重排选中节点（含片段内部子节点） */
export function layoutSelectedFlowNodes(allNodes, allEdges, selectedNodes, strategy = 'tree') {
  if (!selectedNodes?.length || selectedNodes.length < 2) return allNodes

  const nodeById = new Map(allNodes.map((n) => [n.id, n]))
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

  const ids = new Set(selectedNodes.map((n) => n.id))
  const absNodes = selectedNodes.map((node) => ({
    id: node.id,
    position: toAbsolute(node),
  }))
  const anchorX = Math.min(...absNodes.map((n) => n.position.x))
  const anchorY = Math.min(...absNodes.map((n) => n.position.y))

  const sub = autoLayoutWorkflow({
    nodes: absNodes,
    edges: (allEdges || [])
      .filter((e) => ids.has(e.source) && ids.has(e.target))
      .map((e) => ({ source: e.source, target: e.target })),
  }, strategy)

  if (!sub.nodes?.length) return allNodes

  const laidMinX = Math.min(...sub.nodes.map((n) => n.position?.x ?? 0))
  const laidMinY = Math.min(...sub.nodes.map((n) => n.position?.y ?? 0))
  const dx = anchorX - laidMinX
  const dy = anchorY - laidMinY

  const absPosMap = Object.fromEntries(
    sub.nodes.map((n) => [n.id, {
      x: (n.position?.x ?? 0) + dx,
      y: (n.position?.y ?? 0) + dy,
    }]),
  )

  return allNodes.map((n) => {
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

export function workflowSnapshot(wf) {
  if (!wf) return ''
  const nodes = [...(wf.nodes || [])].sort((a, b) => String(a.id).localeCompare(String(b.id)))
  const edges = [...(wf.edges || [])].sort((a, b) => String(a.id || `${a.source}-${a.target}`).localeCompare(String(b.id || `${b.source}-${b.target}`)))
  const slim = {
    id: wf.id,
    name: wf.name,
    description: wf.description,
    nodes: nodes.map((n) => ({
      id: n.id,
      type: n.type,
      position: n.position
        ? { x: Math.round(n.position.x || 0), y: Math.round(n.position.y || 0) }
        : { x: 0, y: 0 },
      config: n.config || {},
      data: n.data || undefined,
      // 片段节点内部的子节点/连线必须一起保存，否则草稿恢复后片段内容会丢失
      snippet: n.snippet || undefined,
    })),
    edges: edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? null,
      targetHandle: e.targetHandle ?? null,
      data: e.data || {},
    })),
  }
  return JSON.stringify(slim)
}

/** 从 workflowSnapshot 字符串还原工作流内容（用于放弃未保存修改） */
export function workflowFromSnapshot(snapshot, base = {}) {
  if (!snapshot) return null
  try {
    const slim = typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot
    if (!slim || typeof slim !== 'object') return null
    return {
      ...base,
      id: slim.id,
      name: slim.name,
      description: slim.description,
      nodes: slim.nodes || [],
      edges: slim.edges || [],
    }
  } catch {
    return null
  }
}

export function downloadWorkflowJson(workflow, filename) {
  const blob = new Blob([JSON.stringify(workflow, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename || `${workflow?.id || 'workflow'}.json`
  a.click()
  URL.revokeObjectURL(url)
}

/** 单工作流无损导入/导出文件标识（区别于工作区迁移包 winknovel-workflow-data） */
export const WORKFLOW_FILE_FORMAT = 'winknovel-workflow'
export const WORKFLOW_FILE_SCHEMA_VERSION = 1

const EDGE_RUNTIME_KEYS = new Set(['active', 'running', 'edgeScope'])

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value ?? null))
}

function sanitizeEdgeForTransfer(edge) {
  if (!edge || typeof edge !== 'object') return edge
  const raw = edge.data && typeof edge.data === 'object' ? edge.data : {}
  const data = {}
  for (const [k, v] of Object.entries(raw)) {
    if (EDGE_RUNTIME_KEYS.has(k)) continue
    data[k] = v
  }
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle ?? null,
    targetHandle: edge.targetHandle ?? null,
    data,
  }
}

function sanitizeSnippetForTransfer(snippet) {
  if (!snippet || typeof snippet !== 'object') return snippet
  const out = cloneJson(snippet)
  if (Array.isArray(out.edges)) {
    out.edges = out.edges.map(sanitizeEdgeForTransfer)
  }
  if (Array.isArray(out.nodes)) {
    out.nodes = out.nodes.map(sanitizeNodeForTransfer)
  }
  return out
}

function sanitizeNodeForTransfer(node) {
  if (!node || typeof node !== 'object') return node
  const out = cloneJson(node)
  if (out.snippet) out.snippet = sanitizeSnippetForTransfer(out.snippet)
  if (out.data?.snippet) out.data.snippet = sanitizeSnippetForTransfer(out.data.snippet)
  return out
}

/** 导出/导入共用：保留节点配置、prompt、连线等全部设置，仅去掉运行态脏字段 */
export function sanitizeWorkflowForTransfer(workflow) {
  const wf = cloneJson(workflow || {})
  if (!wf || typeof wf !== 'object') return { nodes: [], edges: [] }
  wf.nodes = Array.isArray(wf.nodes) ? wf.nodes.map(sanitizeNodeForTransfer) : []
  wf.edges = Array.isArray(wf.edges) ? wf.edges.map(sanitizeEdgeForTransfer) : []
  wf.preset = false
  delete wf.migration_conflict_of
  return wf
}

export function buildWorkflowExportPackage(workflow) {
  return {
    format: WORKFLOW_FILE_FORMAT,
    schema_version: WORKFLOW_FILE_SCHEMA_VERSION,
    exported_at: new Date().toISOString(),
    workflow: sanitizeWorkflowForTransfer(workflow),
  }
}

/** 批量导出：始终写入 workflows 数组，仍为单个 JSON 文件 */
export function buildWorkflowsExportPackage(workflows) {
  const list = (Array.isArray(workflows) ? workflows : [])
    .filter(Boolean)
    .map(sanitizeWorkflowForTransfer)
  return {
    format: WORKFLOW_FILE_FORMAT,
    schema_version: WORKFLOW_FILE_SCHEMA_VERSION,
    exported_at: new Date().toISOString(),
    count: list.length,
    workflows: list,
  }
}

/**
 * 解析导入文件，返回工作流列表（支持单条 / 批量包 / 旧版裸 JSON）。
 */
export function parseWorkflowImportPackage(data) {
  if (!data || typeof data !== 'object') {
    throw new Error('文件格式无效，请选择有效的 JSON 工作流文件')
  }
  if (data.format === 'winknovel-workflow-data') {
    throw new Error('这是工作区迁移包，请使用「我的工作流」导出的工作流 JSON')
  }

  let list = []
  if (Array.isArray(data)) {
    list = data
  } else if (data.format === WORKFLOW_FILE_FORMAT) {
    if (Array.isArray(data.workflows)) list = data.workflows
    else if (data.workflow) list = [data.workflow]
  } else if (Array.isArray(data.workflows)) {
    list = data.workflows
  } else if (Array.isArray(data.nodes)) {
    list = [data]
  } else {
    throw new Error('无法识别的工作流文件（缺少 nodes / workflows）')
  }

  if (!list.length) {
    throw new Error('文件中没有可导入的工作流')
  }

  return list.map((item, index) => {
    if (!item || typeof item !== 'object' || !Array.isArray(item.nodes)) {
      throw new Error(`第 ${index + 1} 条工作流内容无效`)
    }
    if (!item.nodes.length) {
      throw new Error(`第 ${index + 1} 条工作流至少需要一个节点`)
    }
    return sanitizeWorkflowForTransfer(item)
  })
}

/**
 * 解析单工作流导入文件（兼容旧调用）。
 * 支持：新格式包 { format: winknovel-workflow, workflow|workflows }，以及旧版裸工作流 JSON。
 */
export function parseWorkflowImportPayload(data) {
  const list = parseWorkflowImportPackage(data)
  if (list.length !== 1) {
    throw new Error(`该文件包含 ${list.length} 条工作流，请使用批量导入`)
  }
  return list[0]
}

export function downloadWorkflowExport(workflow, filename) {
  const pkg = buildWorkflowExportPackage(workflow)
  const base = sanitizeWorkflowId(workflow?.id, '')
    || sanitizeWorkflowId(workflow?.name, '')
    || 'workflow'
  downloadWorkflowJson(pkg, filename || `${base}.json`)
}

export function downloadWorkflowsExport(workflows, filename) {
  const list = (Array.isArray(workflows) ? workflows : []).filter(Boolean)
  if (!list.length) throw new Error('没有可导出的工作流')
  if (list.length === 1) {
    downloadWorkflowExport(list[0], filename)
    return
  }
  const pkg = buildWorkflowsExportPackage(list)
  const stamp = new Date().toISOString().slice(0, 10)
  downloadWorkflowJson(pkg, filename || `winknovel-workflows-${stamp}.json`)
}

const WORKFLOW_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/

/** 与后端 workflow_store._SAFE_ID 一致 */
export function sanitizeWorkflowId(value, fallback = 'workflow') {
  const s = String(value || '')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 64)
  return WORKFLOW_ID_RE.test(s) ? s : fallback
}

export function makeDuplicateWorkflowId(sourceId, sourceName = '') {
  const base = sanitizeWorkflowId(sourceId, '')
    || sanitizeWorkflowId(sourceName, '')
    || 'workflow'
  const suffix = `_copy_${Date.now().toString(36).slice(-4)}`
  const trimmed = base.slice(0, Math.max(1, 64 - suffix.length))
  return `${trimmed}${suffix}`
}

/** 多节点叠在同一位置时自动布局，避免打开后画布看似空白 */
export function ensureWorkflowLayout(workflow, strategy = 'tree') {
  const wf = workflow || { nodes: [], edges: [] }
  const nodes = wf.nodes || []
  if (nodes.length <= 1) return wf
  const positions = nodes.map(
    (n) => `${Math.round(n.position?.x || 0)},${Math.round(n.position?.y || 0)}`,
  )
  if (new Set(positions).size > 1) return wf
  return autoLayoutWorkflow(wf, strategy)
}

/** 将工作流模板转为可插入画布的节点/连线（新 id，锚定到落点） */
export function insertTemplateAtAnchor(template, anchor, idGen) {
  const flow = workflowToFlow(template || { nodes: [], edges: [] })
  const nodesMarked = flow.nodes.map((n) => ({ ...n, selected: true }))
  const clipboard = buildClipboardPayload(nodesMarked, flow.edges)
  if (!clipboard) return { nodes: [], edges: [] }
  return pasteClipboardPayload(clipboard, idGen, anchor)
}
