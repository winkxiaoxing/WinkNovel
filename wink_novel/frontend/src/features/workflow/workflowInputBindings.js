import { nodeMeta } from './nodeRegistry'

export const INPUT_REFERENCE_PATTERN = /\{\{\s*inputs\.([a-zA-Z_][a-zA-Z0-9_]{0,63})\s*\}\}/g
export const ANY_INPUT_REFERENCE_PATTERN = /\{\{\s*inputs\.([^{}]*?)\s*\}\}/g

export function sanitizeInputKey(value, fallback = 'input') {
  const clean = String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (clean && /^[a-zA-Z_]/.test(clean)) return clean.slice(0, 64)
  const fallbackClean = String(fallback || 'input')
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
  return (fallbackClean && /^[a-zA-Z_]/.test(fallbackClean) ? fallbackClean : 'input').slice(0, 64)
}

export function formatInputReference(inputKey) {
  return `{{inputs.${sanitizeInputKey(inputKey)}}}`
}

export function rewriteInputReference(text, oldInputKey, nextInputKey) {
  const oldKey = sanitizeInputKey(oldInputKey)
  const nextReference = formatInputReference(nextInputKey)
  const pattern = new RegExp(`\\{\\{\\s*inputs\\.${oldKey}\\s*\\}\\}`, 'g')
  return String(text || '').replace(pattern, nextReference)
}

export function listInputReferences(text) {
  const keys = []
  for (const match of String(text || '').matchAll(INPUT_REFERENCE_PATTERN)) {
    if (match[1] && !keys.includes(match[1])) keys.push(match[1])
  }
  return keys
}

export function listMalformedInputReferences(text) {
  const raw = String(text || '')
  const invalid = []
  for (const match of raw.matchAll(ANY_INPUT_REFERENCE_PATTERN)) {
    const value = String(match[1] || '').trim()
    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(value)) {
      const display = value || '<空变量名>'
      if (!invalid.includes(display)) invalid.push(display)
    }
  }
  const remainder = raw.replace(ANY_INPUT_REFERENCE_PATTERN, '')
  if (/\{\{\s*inputs\./.test(remainder) && !invalid.includes('<引用未闭合>')) {
    invalid.push('<引用未闭合>')
  }
  return invalid
}

function nodeType(node) {
  return node?.data?.nodeType || node?.type || ''
}

function nodeConfig(node) {
  return node?.data?.config || node?.config || {}
}

function nodeLabel(node) {
  return node?.data?.label || nodeMeta(nodeType(node))?.label || node?.id || '上游输入'
}

function sourceSlot(node, edge = {}) {
  const meta = nodeMeta(nodeType(node)) || {}
  return nodeConfig(node)?.output_slot
    || edge.sourceHandle
    || edge.source_handle
    || meta.outputs?.[0]
    || node?.id
    || 'input'
}

function uniqueInputKey(requested, used) {
  const base = sanitizeInputKey(requested)
  let candidate = base
  let suffix = 2
  while (used.has(candidate)) {
    const tail = `_${suffix}`
    candidate = `${base.slice(0, 64 - tail.length)}${tail}`
    suffix += 1
  }
  used.add(candidate)
  return candidate
}

export function uniqueInputKeyForTarget(workflow, targetNodeId, requested, excludeEdgeId = '') {
  const used = new Set(
    (workflow?.edges || [])
      .filter((edge) => edge.target === targetNodeId && edge.id !== excludeEdgeId)
      .map((edge) => sanitizeInputKey(edge.data?.inputKey || 'input')),
  )
  return uniqueInputKey(requested, used)
}

export function listNodeInputBindings(workflow, targetNodeId) {
  const nodes = workflow?.nodes || []
  const edges = (workflow?.edges || []).filter((edge) => edge.target === targetNodeId)
  const used = new Set()
  return edges.map((edge) => {
    const source = nodes.find((node) => node.id === edge.source)
    const data = edge.data || {}
    const key = uniqueInputKey(data.inputKey || sourceSlot(source, edge), used)
    const label = String(data.inputLabel || nodeLabel(source) || key).trim() || key
    return {
      edgeId: edge.id,
      sourceNodeId: edge.source,
      sourceNodeLabel: nodeLabel(source),
      key,
      label,
      reference: formatInputReference(key),
    }
  })
}

export function buildEdgeInputBindingData(nodes, edges, connection) {
  const source = (nodes || []).find((node) => node.id === connection?.source)
  const used = new Set(
    (edges || [])
      .filter((edge) => edge.target === connection?.target)
      .map((edge) => sanitizeInputKey(edge.data?.inputKey || sourceSlot(
        (nodes || []).find((node) => node.id === edge.source),
        edge,
      ))),
  )
  const key = uniqueInputKey(sourceSlot(source, connection), used)
  return {
    inputKey: key,
    inputLabel: nodeLabel(source),
  }
}
