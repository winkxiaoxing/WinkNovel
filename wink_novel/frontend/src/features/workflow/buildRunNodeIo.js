/** 运行记录 I/O 展示 — 将节点输入按「用户入参 / 上游传入」分组 */

import { getInjectionSchemaForNodeType } from './agentInjectionSchema'
import { nodeMeta } from './nodeRegistry'
import { readCreativePrompt, readPromptSections } from './workflowAssetConfig'
import { INPUT_PORT_META } from './workflowPromptCatalog'
import { getGlobalVariableLabel } from './workflowGlobalVariables'

const USER_PARAM_KEYS = new Set([
  'creative_prompt',
  'window',
  'message',
  'max_attempts',
  'field',
  'pass_value',
  'hint',
  'text',
  'content',
])

const SKIP_CONFIG_KEYS = new Set([
  'context_fields',
  'model_id',
  'model_override',
  'llm_model',
  'temperature',
  'max_tokens',
  'output_slot',
  'agent',
  'parallel',
  'allow_parallel',
  'prompt_preset_id',
  'prompt_preset_kind',
  'prompt_preset_project_id',
  'prompt_preset_file_key',
  'prompt_preset_asset_id',
  'system_prompt',
  'user_prompt',
])

function nodeDisplayLabel(workflow, node) {
  return node?.data?.label || nodeMeta(node?.type)?.label || node?.type || node?.id || '节点'
}

function slotForNode(slots, nodeId, nodeType) {
  return (slots || []).find((s) => s.node_id === nodeId)
    || (slots || []).find((s) => !s.node_id && s.node_type === nodeType)
}

function eventMessageForNode(events, nodeId) {
  const ev = (events || []).find((item) => item.workflow_node === nodeId && item.message)
  return ev?.message || ''
}

function nodeEvents(detail, nodeId) {
  return (detail?.events || []).filter((e) => e?.workflow_node === nodeId)
}

function eventOutputForNode(detail, nodeId) {
  const events = nodeEvents(detail, nodeId)
  const deltaText = events
    .filter((e) => e.type === 'delta' && e.delta)
    .map((e) => String(e.delta || ''))
    .join('')
    .trim()
  if (deltaText) return deltaText
  const preview = [...events].reverse().find((e) => e.output_preview)?.output_preview
  if (preview) return String(preview || '').trim()
  const doneMsg = [...events].reverse().find((e) => e.type === 'step_done' && e.message)?.message
  return String(doneMsg || '').trim()
}

function llmInputForNode(detail, nodeId) {
  const ev = nodeEvents(detail, nodeId).find((item) => item?.llm_input && typeof item.llm_input === 'object')
  return ev?.llm_input || null
}

function formatValue(value) {
  if (value == null || value === '') return ''
  if (typeof value === 'object') return JSON.stringify(value, null, 2)
  return String(value)
}

function splitMarkdownSections(text) {
  const source = String(text || '').trim()
  if (!source) return []
  const lines = source.split(/\r?\n/)
  const sections = []
  let current = null
  for (const line of lines) {
    const m = line.match(/^#{1,3}\s+(.+?)\s*$/)
    if (m) {
      if (current) sections.push(current)
      current = { title: m[1].trim(), body: [] }
      continue
    }
    if (!current) current = { title: '全局输入', body: [] }
    current.body.push(line)
  }
  if (current) sections.push(current)
  return sections
    .map((item, index) => ({
      title: item.title || `全局输入 ${index + 1}`,
      value: item.body.join('\n').trim(),
    }))
    .filter((item) => item.value)
}

const USER_PARAM_LABELS = {
  window: '近章窗口',
  message: '提示消息',
  max_attempts: '最大重试次数',
  field: '判断字段',
  pass_value: '通过值',
  hint: '用户指令',
  text: '文本内容',
  content: '内容',
}

function buildInjectionUserParams(nodeType, config) {
  const schema = getInjectionSchemaForNodeType(nodeType)
  if (!schema?.fields?.length) return []

  return schema.fields
    .filter((field) => config[`inj_enabled_${field.key}`] !== false)
    .map((field) => {
      const count = config[`inj_${field.key}`]
      const hasCount = field.hasCount && count != null
      const value = hasCount
        ? `${count}${field.countLabel || ''}`
        : '已启用'
      return {
        key: `inj_${field.key}`,
        name: field.label,
        value,
        source: '用户入参',
        sourceDetail: '节点级注入配置',
      }
    })
}

function buildConfigUserParams(nodeType, config) {
  const cfg = config || {}
  const fields = []
  const creative = readCreativePrompt(cfg)
  if (creative) {
    fields.push({
      key: 'creative_prompt',
      name: '创作指令',
      value: creative,
      source: '用户入参',
      sourceDetail: cfg.prompt_preset_label ? `模板 · ${cfg.prompt_preset_label}` : '自定义',
    })
  } else if (cfg.prompt_preset_label) {
    fields.push({
      key: 'prompt_preset_label',
      name: '提示词模板',
      value: cfg.prompt_preset_label,
      source: '用户入参',
      sourceDetail: '模板库',
    })
  }

  for (const [key, raw] of Object.entries(cfg)) {
    if (SKIP_CONFIG_KEYS.has(key)) continue
    if (key.startsWith('inj_')) continue
    if (key === 'creative_prompt') continue
    if (!USER_PARAM_KEYS.has(key) && !key.startsWith('user_')) continue
    const value = formatValue(raw)
    if (!value) continue
    fields.push({
      key,
      name: USER_PARAM_LABELS[key] || key,
      value,
      source: '用户入参',
      sourceDetail: '节点配置',
    })
  }

  const meta = nodeMeta(nodeType)
  for (const [key, defaultVal] of Object.entries(meta?.defaultConfig || {})) {
    if (cfg[key] == null || cfg[key] === defaultVal) continue
    if (fields.some((f) => f.key === key)) continue
    fields.push({
      key,
      name: USER_PARAM_LABELS[key] || key,
      value: formatValue(cfg[key]),
      source: '用户入参',
      sourceDetail: '节点配置',
    })
  }

  return fields
}

function buildPromptInputs(config, runtimeInput = null) {
  if (runtimeInput) {
    const runtimeFields = []
    const inputPrompt = String(runtimeInput.input_prompt || '').trim()
    const taskPrompt = String(runtimeInput.task_prompt || runtimeInput.prompt || '').trim()
    if (inputPrompt) {
      runtimeFields.push({
        key: 'runtime_input_prompt',
        name: '输入 Prompt · system',
        value: inputPrompt,
        source: '提示词',
        sourceDetail: '本次请求 · 第二层 system',
      })
    }
    if (taskPrompt) {
      runtimeFields.push({
        key: 'runtime_task_prompt',
        name: '执行逻辑 + 输出说明 · user',
        value: taskPrompt,
        source: '提示词',
        sourceDetail: '本次请求 · user',
      })
    }
    if (runtimeFields.length) return runtimeFields
  }
  const cfg = config || {}
  const fields = []
  const sections = readPromptSections(cfg)
  if (sections.input) {
    fields.push({
      key: 'prompt_input_desc',
      name: '输入 Prompt · system',
      value: `# 输入说明\n${sections.input}`,
      source: '提示词',
      sourceDetail: cfg.prompt_preset_label ? `模板 · ${cfg.prompt_preset_label}` : '节点配置 · 第二层 system',
    })
  }
  const taskPrompt = [
    sections.exec ? `# 执行逻辑\n${sections.exec}` : '',
    sections.output ? `# 输出说明\n${sections.output}` : '',
  ].filter(Boolean).join('\n\n')
  if (taskPrompt) {
    fields.push({
      key: 'runtime_task_prompt',
      name: '执行逻辑 + 输出说明 · user',
      value: taskPrompt,
      source: '提示词',
      sourceDetail: cfg.prompt_preset_label ? `模板 · ${cfg.prompt_preset_label}` : '节点配置 · user',
    })
  } else if (cfg.prompt_preset_label) {
    fields.push({
      key: 'prompt_preset_label',
      name: '提示词模板',
      value: cfg.prompt_preset_label,
      source: '提示词',
      sourceDetail: '模板库',
    })
  }
  if (cfg.prompt_preset_id && !fields.some((f) => f.key === 'prompt_preset_label')) {
    fields.push({
      key: 'prompt_preset_id',
      name: '提示词模板',
      value: cfg.prompt_preset_label || cfg.prompt_preset_id,
      source: '提示词',
      sourceDetail: cfg.prompt_preset_kind || '模板',
    })
  }
  return fields
}

function buildGlobalInputs(config, runtimeInput = null) {
  if (runtimeInput && String(runtimeInput.global_input || '').trim()) {
    const sections = splitMarkdownSections(runtimeInput.global_input)
    if (sections.length) {
      return sections.map((section, index) => ({
        key: `runtime_global_input:${index}`,
        name: section.title,
        value: section.value,
        source: '全局输入',
        sourceDetail: '本次请求',
      }))
    }
    return [{
      key: 'runtime_global_input',
      name: '全局输入',
      value: String(runtimeInput.global_input || '').trim(),
      source: '全局输入',
      sourceDetail: '本次请求',
    }]
  }
  const fields = []
  const keys = Array.isArray(config?.context_fields) ? config.context_fields : []
  for (const key of keys) {
    const cleanKey = String(key || '').trim()
    if (!cleanKey) continue
    fields.push({
      key: `global:${cleanKey}`,
      name: getGlobalVariableLabel(cleanKey),
      value: cleanKey,
      source: '全局输入',
      sourceDetail: 'WorkflowContext',
    })
  }
  return fields
}

function buildLocalInputs(node, workflow, detail, runtimeInput = null) {
  if (Array.isArray(runtimeInput?.local_inputs) && runtimeInput.local_inputs.length > 0) {
    return runtimeInput.local_inputs.map((item, index) => ({
      key: `runtime_local_input:${item.key || index}`,
      name: item.label || item.key || `局部输入 ${index + 1}`,
      value: String(item.content || ''),
      source: '上游传入',
      sourceDetail: item.source_node_label || item.source_node_id || '本次请求',
      sourceNodeId: item.source_node_id,
      inputKey: item.key,
      reference: item.reference,
    }))
  }
  if (runtimeInput && String(runtimeInput.local_input || '').trim()) {
    return [{
      key: 'runtime_local_input',
      name: '局部输入',
      value: String(runtimeInput.local_input || '').trim(),
      source: '上游传入',
      sourceDetail: '本次请求',
    }]
  }
  return buildUpstreamInputs(node, workflow, detail)
}

function topologicalWorkflowNodes(workflow) {
  const nodes = workflow?.nodes || []
  const edges = workflow?.edges || []
  const nodeIds = nodes.map((n) => n.id).filter(Boolean)
  const indegree = new Map(nodeIds.map((id) => [id, 0]))
  const adj = new Map(nodeIds.map((id) => [id, []]))
  for (const edge of edges) {
    const source = edge?.source
    const target = edge?.target
    if (!indegree.has(source) || !indegree.has(target)) continue
    adj.get(source).push(target)
    indegree.set(target, (indegree.get(target) || 0) + 1)
  }
  const queue = nodeIds.filter((id) => (indegree.get(id) || 0) === 0)
  const orderedIds = []
  while (queue.length) {
    const id = queue.shift()
    orderedIds.push(id)
    for (const next of adj.get(id) || []) {
      indegree.set(next, (indegree.get(next) || 0) - 1)
      if ((indegree.get(next) || 0) === 0) queue.push(next)
    }
  }
  if (orderedIds.length !== nodeIds.length) return nodes
  const byId = new Map(nodes.map((n) => [n.id, n]))
  return orderedIds.map((id) => byId.get(id)).filter(Boolean)
}

function resolvePortKey(edge, meta) {
  const handle = edge.targetHandle || edge.target_handle
  if (handle && meta?.inputs?.includes(handle)) return handle
  if (handle) return handle
  return meta?.inputs?.[0] || 'in'
}

function buildUpstreamInputs(node, workflow, detail) {
  const edges = (workflow?.edges || []).filter((e) => e.target === node.id)
  if (!edges.length) return []

  const nodes = workflow?.nodes || []
  const slots = detail?.document_slots || []
  const events = detail?.events || []
  const meta = nodeMeta(node.type) || {}

  return edges.map((edge) => {
    const sourceNode = nodes.find((n) => n.id === edge.source)
    const portKey = resolvePortKey(edge, meta)
    const portMeta = INPUT_PORT_META[portKey] || {}
    const sourceLabel = sourceNode ? nodeDisplayLabel(workflow, sourceNode) : edge.source
    const slot = sourceNode ? slotForNode(slots, sourceNode.id, sourceNode.type) : null
    const value = slot?.content
      || (sourceNode?.type === 'write' && detail?.final_output ? detail.final_output : '')
      || eventMessageForNode(events, edge.source)
      || '（上游节点无输出记录）'

    return {
      key: `${edge.source}:${portKey}`,
      name: edge.data?.inputLabel || portMeta.label || portKey,
      value,
      source: '上游传入',
      sourceDetail: sourceLabel,
      sourceNodeId: edge.source,
      portKey,
      inputKey: edge.data?.inputKey || portKey,
      reference: `{{inputs.${edge.data?.inputKey || portKey}}}`,
    }
  })
}

function buildNodeOutput(node, detail) {
  const slot = slotForNode(detail?.document_slots, node.id, node.type)
  const eventOutput = eventOutputForNode(detail, node.id)
  if (eventOutput) return eventOutput
  if (slot?.content) return slot.content
  if (node.type === 'write' && detail?.final_output) return detail.final_output
  return ''
}

function deriveNodeStatus(nodeId, detail) {
  const events = (detail?.events || []).filter((e) => e.workflow_node === nodeId)
  if (!events.length) return 'pending'
  if (events.some((e) => e.type === 'error')) return 'error'
  if (events.some((e) => e.type === 'step_done')) return 'done'
  if (events.some((e) => e.type === 'progress' || e.type === 'delta')) return 'running'
  return 'pending'
}

/**
 * @param {object|null} detail - 运行详情（RunRecord）
 * @param {object|null} workflow - 当前工作流画布
 * @returns {Array<object>}
 */
export function buildRunNodeRows(detail, workflow) {
  const nodes = topologicalWorkflowNodes(workflow)
  return nodes.map((node, index) => {
    const config = {
      ...(nodeMeta(node.type)?.defaultConfig || {}),
      ...(node.config || {}),
    }
    const injectionParams = buildInjectionUserParams(node.type, config)
    const runtimeInput = llmInputForNode(detail, node.id)
    const promptInputs = buildPromptInputs(config, runtimeInput)
    const globalInputs = buildGlobalInputs(config, runtimeInput)
    const localInputs = buildLocalInputs(node, workflow, detail, runtimeInput)
    const promptParamKeys = new Set(['creative_prompt', 'prompt_preset_label', 'prompt_preset_id', ...promptInputs.map((p) => p.key)])
    const configParams = buildConfigUserParams(node.type, config)
      .filter((p) => !promptParamKeys.has(p.key))
    const userParams = [...configParams, ...injectionParams.filter((p) => !configParams.some((c) => c.key === p.key))]

    return {
      id: node.id,
      index: index + 1,
      label: nodeDisplayLabel(workflow, node),
      type: node.type,
      icon: nodeMeta(node.type)?.icon || '•',
      status: deriveNodeStatus(node.id, detail),
      globalInputs,
      localInputs,
      promptInputs,
      configInputs: userParams,
      userParams,
      upstreamInputs: localInputs,
      output: buildNodeOutput(node, detail),
    }
  })
}

export const RUN_NODE_STATUS_LABEL = {
  done: '成功',
  error: '失败',
  running: '运行中',
  pending: '未执行',
}
