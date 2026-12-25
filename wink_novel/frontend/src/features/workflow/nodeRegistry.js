import {
  DEFAULT_GLOBAL_VARIABLE_KEYS,
  DEFAULT_PAST_PLOT_SUMMARIES_WINDOW,
  MAX_RECENT_CHAPTERS_WINDOW,
} from './workflowGlobalVariables.js'

/** 已退役、不再出现在可添加调色板中的类型（与 workflowBoundaryNodes.RETIRED_PALETTE_NODE_TYPES 对齐） */
const RETIRED_FROM_PALETTE = new Set([
  'block_outline',
  'write',
  'transform_agent',
  'character_agent',
  'judge_agent',
  'editor_agent',
  'logic_check',
  'refine',
  'state_update',
  'scene_context',
  'gate',
  'condition',
  'loop',
  'snippet',
  'chapter_plan',
  'recent_chapters',
  'world_state',
  'user_hint',
  'style_samples',
  'text_input',
  'snapshot',
])

/** 节点分层（对齐 UI 设计稿节点库） */

export const NODE_LAYERS = {
  creative: { id: 'creative', label: '创意层', color: '#f59e0b', icon: '✦' },
  planning: { id: 'planning', label: '策划层', color: '#8b5cf6', icon: '◇' },
  creation: { id: 'creation', label: '创作层', color: '#6366f1', icon: '✍' },
  optimization: { id: 'optimization', label: '优化层', color: '#14b8a6', icon: '◆' },
  inspection: { id: 'inspection', label: '检查层', color: '#ef4444', icon: '◎' },
  control: { id: 'control', label: '控制层', color: '#f97316', icon: '⑂' },
  output: { id: 'output', label: '输出层', color: '#10b981', icon: '▣' },
}

export const NODE_CATEGORIES = {
  input: { label: '输入', color: '#3b82f6' },
  agent: { label: '处理', color: '#8b5cf6' },
  control: { label: '控制', color: '#f59e0b' },
  output: { label: '输出', color: '#10b981' },
}

export const NODE_TYPES = {
  chapter_plan: {
    label: '章节规划卡',
    category: 'input',
    layer: 'planning',
    icon: '📋',
    description: '读取当前章剧情规划卡，作为写作上下文',
    step: 'chapter_plan',
    outputs: ['plan'],
    inputs: [],
    outputLabels: { plan: 'chapter_plan' },
  },
  recent_chapters: {
    label: '近章正文',
    category: 'input',
    layer: 'creative',
    icon: '📚',
    description: '读取前 N 章已定稿正文（合计最多 16000 字符）',
    step: 'recent_chapters',
    outputs: ['context'],
    inputs: [],
    defaultConfig: { window: 3 },
    outputLabels: { context: 'recent_context' },
  },
  world_state: {
    label: '世界状态',
    category: 'input',
    layer: 'creative',
    icon: '🌍',
    description: '读取世界状态与伏笔信息',
    step: 'world_state',
    outputs: ['state'],
    inputs: [],
    outputLabels: { state: 'world_info' },
  },
  user_hint: {
    label: '用户指令',
    category: 'input',
    layer: 'creative',
    icon: '💬',
    description: '用户本次写作的补充指令',
    step: 'user_hint',
    outputs: ['hint'],
    inputs: [],
    outputLabels: { hint: 'user_hint' },
  },
  style_samples: {
    label: '风格样本输入',
    category: 'input',
    layer: 'creative',
    icon: '📖',
    description: '粘贴用于提取写作特征的小说片段；仅沿局部连线传递，不会污染全局变量',
    step: 'style_samples',
    outputs: ['samples'],
    inputs: [],
    supported_types: ['novel_chapter', 'dialogue', 'screenplay', 'mystery', 'custom'],
    defaultConfig: {
      sample_text: '',
      max_chars: 30000,
    },
    outputLabels: { samples: 'style_samples' },
  },
  text_input: {
    label: '长文本输入',
    category: 'input',
    layer: 'creative',
    icon: '📥',
    description: '粘贴待改编、待分析或待处理的长文本；仅沿局部连线传递，不污染全局变量',
    step: 'text_input',
    outputs: ['text'],
    inputs: [],
    supported_types: ['novel_chapter', 'dialogue', 'screenplay', 'mystery', 'custom'],
    defaultConfig: {
      input_text: '',
      max_chars: 50000,
      input_label: '长文本输入',
    },
    outputLabels: { text: 'source_text' },
  },
  start: {
    label: '开始',
    category: 'input',
    layer: 'creative',
    icon: '▶',
    description: '从小说系统读取当前状态，组装本次运行可共享的全局变量',
    step: 'start',
    outputs: ['context'],
    inputs: [],
    supported_types: ['novel_chapter', 'dialogue', 'screenplay', 'mystery', 'custom'],
    defaultConfig: {
      context_fields: DEFAULT_GLOBAL_VARIABLE_KEYS,
      recent_chapters_window: MAX_RECENT_CHAPTERS_WINDOW,
      past_plot_summaries_window: DEFAULT_PAST_PLOT_SUMMARIES_WINDOW,
    },
    outputLabels: { context: 'global_variables' },
  },
  scene_context: {
    label: '场景上下文',
    category: 'agent',
    layer: 'planning',
    icon: '▤',
    description: '根据上下文生成场景、氛围、约束或分镜提示',
    step: 'scene_context',
    agent: 'SceneContextAgent',
    outputs: ['scene'],
    inputs: ['context'],
    supported_types: ['novel_chapter', 'dialogue', 'screenplay', 'mystery', 'custom'],
    defaultConfig: {
      prompt_override: '你是场景上下文编辑。请基于系统上下文与上游材料，产出可供后续写作直接使用的场景说明。必须覆盖：地点与空间关系、在场人物与彼此张力、当下冲突、氛围感官、必须遵守的设定约束。用清晰条目或短段落输出，不要写完整章节正文，不要输出元评论。',
      context_fields: DEFAULT_GLOBAL_VARIABLE_KEYS,
      output_slot: 'scene',
    },
    outputLabels: { scene: 'scene_context' },
  },
  transform_agent: {
    label: '执行 Agent',
    category: 'agent',
    layer: 'creation',
    icon: '⇄',
    description: '将输入上下文转换为目标内容草稿或结构化中间稿；默认按用户/模板 prompt 约束输出形态',
    step: 'transform_agent',
    agent: 'TransformAgent',
    outputs: ['draft'],
    inputs: ['context'],
    supported_types: ['novel_chapter', 'dialogue', 'screenplay', 'mystery', 'custom'],
    defaultConfig: {
      prompt_override: '你是内容转换执行者。请根据系统上下文、上游节点输出与用户指令，生成一版可被下游继续处理的内容。默认输出完整可用正文或明确结构化中间稿；信息完整、结构清楚；禁止客套开场、禁止输出「以下是草稿」类元叙述；除非用户要求报告，否则不要输出分析清单。',
      context_fields: DEFAULT_GLOBAL_VARIABLE_KEYS,
      output_slot: 'draft',
    },
    outputLabels: { draft: 'draft' },
  },
  judge_agent: {
    label: '评审 Agent',
    category: 'agent',
    layer: 'inspection',
    icon: '✓',
    description: '评估上游输出质量并给出通过、修改或重写建议（不直接改写正文）',
    step: 'judge_agent',
    agent: 'JudgeAgent',
    outputs: ['verdict'],
    inputs: ['draft'],
    supported_types: ['novel_chapter', 'dialogue', 'screenplay', 'mystery', 'custom'],
    defaultConfig: {
      prompt_override: '你是质量评审编辑。请评估上游内容是否达到当前目标。必须输出：1) verdict，只能是 pass / revise / regenerate 之一；2) 简要理由；3) 具体问题清单（位置+问题+改法）。判断要可执行，避免空泛夸奖。不要改写正文本身。',
      context_fields: DEFAULT_GLOBAL_VARIABLE_KEYS,
      output_slot: 'verdict',
    },
    outputLabels: { verdict: 'judge_result' },
  },
  character_agent: {
    label: '角色 Agent',
    category: 'agent',
    layer: 'creation',
    icon: '◉',
    description: '以指定角色视角生成发言、行动、心理或冲突贡献',
    step: 'character_agent',
    agent: 'CharacterAgent',
    outputs: ['character_output'],
    inputs: ['context', 'scene'],
    supported_types: ['novel_chapter', 'dialogue', 'screenplay', 'mystery', 'custom'],
    defaultConfig: {
      role_profile: '',
      entity_id: '',
      prompt_override: '你是指定角色扮演者。请严格以该角色的身份、口吻、认知边界发言或行动。输出对该场景有推进作用的行动、台词、心理或冲突反应；不得全知剧透；不得跳出角色写作者旁白。若未指定角色，先根据上下文选定最相关角色再输出。',
      context_fields: DEFAULT_GLOBAL_VARIABLE_KEYS,
      output_slot: 'character_output',
    },
    outputLabels: { character_output: 'character_output' },
  },
  editor_agent: {
    label: '编辑 Agent',
    category: 'agent',
    layer: 'optimization',
    icon: '✎',
    description: '读取上游材料，汇总、改写并形成可交付的最终正文',
    step: 'editor_agent',
    agent: 'EditorAgent',
    outputs: ['final_output'],
    inputs: ['draft'],
    supported_types: ['novel_chapter', 'dialogue', 'screenplay', 'mystery', 'custom'],
    defaultConfig: {
      prompt_override: '你是终稿编辑。请整合全部上游材料，输出完整、连贯、可直接交付的最终正文。只输出正文；保持剧情事实与角色意图一致；删掉重复、空话和元叙述；不要输出修改说明或清单。',
      context_fields: DEFAULT_GLOBAL_VARIABLE_KEYS,
      slot_ids: 'all',
      output_slot: 'final_output',
    },
    outputLabels: { final_output: 'final_output' },
  },
  end: {
    label: '结束',
    category: 'output',
    layer: 'output',
    icon: '■',
    description: '接收直接上游输出，并覆盖写入当前章节正文',
    step: 'end',
    outputs: ['final_output'],
    inputs: ['final_output'],
    supported_types: ['novel_chapter', 'dialogue', 'screenplay', 'mystery', 'custom'],
    defaultConfig: { write_back: 'auto' },
    outputLabels: { final_output: 'final_output' },
  },
  block_outline: {
    label: '块纲补全',
    category: 'agent',
    layer: 'planning',
    icon: '🗂',
    description: '若本章尚无规划卡，自动生成块纲与章卡',
    step: 'block_outline',
    agent: 'BlockOutlineAgent',
    outputs: ['plan'],
    inputs: ['plan'],
    outputLabels: { plan: 'block_plan' },
  },
  write: {
    label: '正文写作',
    category: 'agent',
    layer: 'creation',
    icon: '✍',
    description: '根据章节规划与上下文撰写正文',
    step: 'write',
    agent: 'WriterAgent',
    outputs: ['body'],
    inputs: ['plan', 'context', 'state', 'hint'],
    outputLabels: { body: 'chapter_text' },
  },
  refine: {
    label: '润色',
    category: 'agent',
    layer: 'optimization',
    icon: '✨',
    description: '对正文进行文笔润色与去 AI 味',
    step: 'refine',
    agent: 'RefineAgent',
    outputs: ['body'],
    inputs: ['body'],
    outputLabels: { body: 'refined_text' },
  },
  logic_check: {
    label: '逻辑检验',
    category: 'agent',
    layer: 'inspection',
    icon: '🔍',
    description: '检验正文逻辑与设定一致性',
    step: 'quality_check',
    agent: 'LogicCheckAgent',
    outputs: ['verdict'],
    inputs: ['body'],
    outputLabels: { verdict: 'check_result' },
  },
  state_update: {
    label: '状态更新',
    category: 'agent',
    layer: 'output',
    icon: '🔄',
    description: '更新世界状态、实体与时间线',
    step: 'state_update',
    agent: 'StateUpdateAgent',
    outputs: ['state'],
    inputs: ['body'],
    outputLabels: { state: 'world_state_patch' },
  },
  snapshot: {
    label: '里程碑快照',
    category: 'output',
    layer: 'output',
    icon: '📸',
    description: '按间隔创建里程碑快照',
    step: 'snapshot',
    outputs: [],
    inputs: ['body'],
  },
  condition: {
    label: '条件分支',
    category: 'control',
    layer: 'control',
    icon: '⑂',
    description: '根据逻辑检验结果选择分支',
    step: 'condition',
    outputs: ['pass', 'fail'],
    inputs: ['verdict'],
    defaultConfig: { field: 'verdict', pass_value: 'pass' },
  },
  loop: {
    label: '重写循环',
    category: 'control',
    layer: 'control',
    icon: '🔁',
    description: '未通过检验时回到写作节点重写',
    step: 'loop',
    outputs: ['continue', 'retry'],
    inputs: ['verdict'],
    defaultConfig: { max_attempts: 2 },
  },
  gate: {
    label: '人工确认',
    category: 'control',
    layer: 'control',
    icon: '⏸',
    description: '暂停工作流，等待用户手动处理',
    step: 'gate',
    outputs: [],
    inputs: ['body'],
    defaultConfig: { message: '正文已写入，请编辑后手动检验与更新状态' },
  },
  snippet: {
    label: '流程片段',
    category: 'control',
    layer: 'planning',
    icon: '📦',
    description: '可复用的多 Agent 流程块，插入后折叠显示',
    step: 'snippet',
    agent: 'SnippetBlock',
    outputs: ['out'],
    inputs: ['in'],
    outputLabels: { out: 'snippet_output' },
    defaultConfig: {},
  },
}

/**
 * 合并节点默认配置与用户/模板配置。
 * 若模板只写了 creative_prompt，去掉默认 prompt_override 阴影，避免画布侧「所见」与运行时不一致。
 */
export function mergeNodeConfig(nodeType, userConfig = {}) {
  const defaults = { ...(NODE_TYPES[nodeType]?.defaultConfig || {}) }
  const user = userConfig && typeof userConfig === 'object' ? { ...userConfig } : {}
  const merged = { ...defaults, ...user }
  const creative = String(user.creative_prompt || merged.creative_prompt || '').trim()
  const userOverride = String(user.prompt_override || '').trim()
  const defaultOverride = String(defaults.prompt_override || '').trim()
  if (creative && !userOverride && String(merged.prompt_override || '').trim() === defaultOverride) {
    merged.prompt_override = creative
    merged.creative_prompt = creative
  }
  return merged
}

export const PRESET_IDS = [
  'preset_standard',
  'preset_human_final',
  'preset_deai_rate',
  'preset_style_transfer',
  'preset_screenplay_adaptation',
  'preset_audio_drama_adaptation',
  'preset_ensemble_conflict',
]

export function listPaletteNodes() {
  // 不再提供可添加的裸「流程节点」；中间能力请用 Agent 预设 / 片段 / 模板
  return Object.entries(NODE_TYPES)
    .filter(([id]) => id !== 'start' && id !== 'end' && !RETIRED_FROM_PALETTE.has(id))
    .map(([id, meta]) => ({
      id,
      label: meta.label,
      category: meta.category,
      layer: meta.layer || 'creation',
      description: meta.description,
      icon: meta.icon || '•',
      color: NODE_LAYERS[meta.layer]?.color || NODE_CATEGORIES[meta.category]?.color || '#64748b',
    }))
}

export function listNodesByLayer() {
  const groups = {}
  for (const layer of Object.values(NODE_LAYERS)) {
    groups[layer.id] = { ...layer, nodes: [] }
  }
  for (const item of listPaletteNodes()) {
    const layerId = item.layer || 'creation'
    if (!groups[layerId]) {
      groups[layerId] = { id: layerId, label: layerId, nodes: [] }
    }
    groups[layerId].nodes.push(item)
  }
  return Object.values(groups).filter((g) => g.nodes.length > 0)
}

export function nodeMeta(typeId) {
  return NODE_TYPES[typeId] || null
}

function normalizeSnippetHandle(handle, direction) {
  if (direction === 'in' && handle === 'snippet-in') return 'in'
  if (direction === 'out' && handle === 'snippet-out') return 'out'
  return handle || null
}

const FLOW_NODE_W = 260
const FLOW_NODE_H = 183

export { FLOW_NODE_W, FLOW_NODE_H }
const SNIPPET_FLOW_W = 560
const SNIPPET_FLOW_H = 360
const SNIPPET_PORT_IN_ID = '__snippet_port_in__'
const SNIPPET_PORT_OUT_ID = '__snippet_port_out__'
const SNIPPET_GROUP_PREFIX = '__snippet_group__:'
const SNIPPET_CHILD_PREFIX = '__snippet_child__:'
export const SNIPPET_GROUP_PAD = 150
export const SNIPPET_GROUP_HEADER_H = 88
export const SNIPPET_GROUP_FOOTER_H = 72
const SNIPPET_GROUP_PAD_X = SNIPPET_GROUP_PAD
const SNIPPET_GROUP_CONTENT_TOP = SNIPPET_GROUP_HEADER_H + SNIPPET_GROUP_PAD
const SNIPPET_GROUP_PAD_BOTTOM = SNIPPET_GROUP_FOOTER_H + SNIPPET_GROUP_PAD
const SNIPPET_GROUP_MIN_W = 320
const SNIPPET_GROUP_MIN_H = 240

export function makeSnippetGroupFlowId(snippetId) {
  return `${SNIPPET_GROUP_PREFIX}${snippetId}`
}

export function makeSnippetChildFlowId(snippetId, innerId) {
  return `${SNIPPET_CHILD_PREFIX}${snippetId}:${innerId}`
}

export function parseSnippetGroupFlowId(flowId) {
  const raw = String(flowId || '')
  if (!raw.startsWith(SNIPPET_GROUP_PREFIX)) return null
  return raw.slice(SNIPPET_GROUP_PREFIX.length) || null
}

export function parseSnippetChildFlowId(flowId) {
  const raw = String(flowId || '')
  if (!raw.startsWith(SNIPPET_CHILD_PREFIX)) return null
  const rest = raw.slice(SNIPPET_CHILD_PREFIX.length)
  const sep = rest.indexOf(':')
  if (sep <= 0) return null
  return {
    parentId: rest.slice(0, sep),
    innerId: rest.slice(sep + 1),
  }
}

function makeSnippetFlowEdgeId(snippetId, kind, edgeId) {
  return `${snippetId}::${kind}::${edgeId}`
}

function stripSnippetFlowEdgeId(snippetId, edgeId) {
  const raw = String(edgeId || '')
  const prefix = `${snippetId}::`
  if (!raw.startsWith(prefix)) return raw
  const rest = raw.slice(prefix.length)
  const sep = rest.indexOf('::')
  return sep >= 0 ? rest.slice(sep + 2) : raw
}

export function isSnippetGroupFlowNode(node) {
  return !!node?.data?._snippetGroup
}

export function isSnippetChildFlowNode(node) {
  return !!node?.data?._snippetParentId && !node?.data?._snippetGroup
}

function getFlowNodeSize(nodeType, config = {}) {
  if (nodeType === 'snippet') {
    return {
      width: Math.round(config.display_width || SNIPPET_FLOW_W),
      height: Math.round(config.display_height || SNIPPET_FLOW_H),
    }
  }
  return { width: FLOW_NODE_W, height: FLOW_NODE_H }
}

function pickSnippetEntryNode(nodes, edges) {
  const ids = new Set(nodes.map((n) => n.id))
  const hasIncoming = new Set(
    (edges || [])
      .filter((e) => ids.has(e.target) && e.source !== SNIPPET_PORT_IN_ID)
      .map((e) => e.target),
  )
  const entries = nodes.filter((n) => !hasIncoming.has(n.id))
  const pool = entries.length ? entries : nodes
  return [...pool].sort((a, b) => (a.position?.x || 0) - (b.position?.x || 0))[0]
}

function pickSnippetExitNode(nodes, edges) {
  const ids = new Set(nodes.map((n) => n.id))
  const hasOutgoing = new Set(
    (edges || [])
      .filter((e) => ids.has(e.source) && e.target !== SNIPPET_PORT_OUT_ID)
      .map((e) => e.source),
  )
  const exits = nodes.filter((n) => !hasOutgoing.has(n.id))
  const pool = exits.length ? exits : nodes
  return [...pool].sort((a, b) => (b.position?.x || 0) - (a.position?.x || 0))[0]
}

function ensureSnippetIoEdges(nodes, edges = []) {
  if (!nodes?.length) return [...(edges || [])]
  const ids = new Set(nodes.map((n) => n.id))
  const result = [...(edges || [])]
  const hasInEdge = result.some((e) => e.source === SNIPPET_PORT_IN_ID && ids.has(e.target))
  const hasOutEdge = result.some((e) => e.target === SNIPPET_PORT_OUT_ID && ids.has(e.source))

  if (!hasInEdge) {
    const first = pickSnippetEntryNode(nodes, result)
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
    const last = pickSnippetExitNode(nodes, result)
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

function deriveSnippetIoBindings(snippetNodes, snippetEdges) {
  const edges = ensureSnippetIoEdges(snippetNodes, snippetEdges)
  return {
    inputs: edges
      .filter((e) => e.source === SNIPPET_PORT_IN_ID)
      .map((e) => ({ nodeId: e.target, port: e.targetHandle || 'in' })),
    outputs: edges
      .filter((e) => e.target === SNIPPET_PORT_OUT_ID)
      .map((e) => ({ nodeId: e.source, port: e.sourceHandle || 'out' })),
    edges,
  }
}

/** 仅保留需要持久化的连线样式字段，剔除运行态标记（active/running/edgeScope/suppressMotion 等） */
function pickPersistentEdgeData(edge = {}) {
  const data = edge.data || {}
  // 以 data.animated 为准；edge.animated 可能被预览/运行态临时关掉，不能反过来污染保存结果
  const animated = data.animated !== false
  const out = {
    lineStyle: data.lineStyle || 'bezier',
    animated,
  }
  if (data.strokeColor) out.strokeColor = data.strokeColor
  if (Number(data.strokeWidth) > 0) out.strokeWidth = Number(data.strokeWidth)
  if (data.dashStyle && data.dashStyle !== 'solid') out.dashStyle = data.dashStyle
  if (Number(data.strokeOpacity) > 0) out.strokeOpacity = Number(data.strokeOpacity)
  if (data.smoothStepRadius != null) out.smoothStepRadius = Number(data.smoothStepRadius)
  if (data.showArrow === false) out.showArrow = false
  if (data.animSpeed && data.animSpeed !== 'normal') out.animSpeed = data.animSpeed
  if (data.label) out.label = String(data.label)
  if (data.inputKey) out.inputKey = String(data.inputKey)
  if (data.inputLabel) out.inputLabel = String(data.inputLabel)
  return out
}

function buildBaseFlowEdge(id, source, target, sourceHandle, targetHandle, data = {}) {
  return {
    id,
    source,
    target,
    sourceHandle: sourceHandle || undefined,
    targetHandle: targetHandle || undefined,
    type: 'workflowEdge',
    animated: data?.animated !== false,
    data: {
      ...data,
      lineStyle: data?.lineStyle || 'bezier',
      animated: data?.animated !== false,
    },
    style: { stroke: 'var(--wf-edge, #a78bfa)', strokeWidth: 2 },
  }
}

function decorateSnippetFlowEdge(sourceHandle, targetHandle, data = {}) {
  const isIo = sourceHandle === 'snippet-port-out' || targetHandle === 'snippet-port-in'
  const isInternal = data._snippetScope === 'internal' && !isIo
  if (!isIo && !isInternal) {
    const next = { ...data }
    delete next.edgeScope
    delete next.ioDirection
    return next
  }
  const next = {
    ...data,
    edgeScope: isIo ? 'snippet-io' : 'snippet-internal',
    ioDirection: sourceHandle === 'snippet-port-out'
      ? 'in'
      : targetHandle === 'snippet-port-in'
        ? 'out'
        : data.ioDirection,
  }
  if (next.lineStyle == null) next.lineStyle = 'smoothstep'
  if (next.smoothStepRadius == null) next.smoothStepRadius = isIo ? 8 : 6
  if (next.animated == null) next.animated = isIo
  return next
}

export function decorateSnippetFlowEdgeData(sourceHandle, targetHandle, data = {}) {
  return decorateSnippetFlowEdge(sourceHandle, targetHandle, data)
}

function buildExpandedSnippetNodes(snippetNode) {
  const snippetId = snippetNode.id
  const groupId = makeSnippetGroupFlowId(snippetId)
  const innerNodes = Array.isArray(snippetNode.snippet?.nodes) ? snippetNode.snippet.nodes : []
  const xs = innerNodes.map((n) => n.position?.x ?? 0)
  const ys = innerNodes.map((n) => n.position?.y ?? 0)
  const minX = xs.length ? Math.min(...xs) : 0
  const minY = ys.length ? Math.min(...ys) : 0

  const childNodes = innerNodes.map((n) => {
    const size = getFlowNodeSize(n.type, n.config || {})
    return {
      id: makeSnippetChildFlowId(snippetId, n.id),
      type: 'workflowNode',
      parentId: groupId,
      position: {
        x: (n.position?.x ?? 0) - minX + SNIPPET_GROUP_PAD_X,
        y: (n.position?.y ?? 0) - minY + SNIPPET_GROUP_CONTENT_TOP,
      },
      width: size.width,
      height: size.height,
      data: {
        nodeType: n.type,
        label: n.data?.label || NODE_TYPES[n.type]?.label || n.type,
        config: mergeNodeConfig(n.type, n.config || {}),
        ...(n.type === 'snippet' && n.snippet ? { snippet: JSON.parse(JSON.stringify(n.snippet)) } : {}),
        _snippetParentId: snippetId,
        _snippetInnerId: n.id,
        _snippetGroupId: groupId,
      },
      zIndex: 2,
    }
  })

  const width = childNodes.length
    ? Math.max(
      SNIPPET_GROUP_MIN_W,
      Math.max(...childNodes.map((n) => (n.position?.x || 0) + (n.width || FLOW_NODE_W))) + SNIPPET_GROUP_PAD_X,
    )
    : Math.max(SNIPPET_GROUP_MIN_W, snippetNode.config?.display_width || SNIPPET_FLOW_W)
  const height = childNodes.length
    ? Math.max(
      SNIPPET_GROUP_MIN_H,
      Math.max(...childNodes.map((n) => (n.position?.y || 0) + (n.height || FLOW_NODE_H))) + SNIPPET_GROUP_PAD_BOTTOM,
    )
    : Math.max(SNIPPET_GROUP_MIN_H, snippetNode.config?.display_height || SNIPPET_FLOW_H)

  const groupNode = {
    id: groupId,
    type: 'snippetGroup',
    className: 'wf-snippet-group-node',
    position: snippetNode.position || { x: 0, y: 0 },
    width,
    height,
    style: {
      borderRadius: 18,
      border: 'none',
      background: 'transparent',
      boxShadow: 'none',
      overflow: 'visible',
    },
    draggable: true,
    selectable: true,
    connectable: true,
    dragHandle: '.wf-snippet-group__header',
    data: {
      nodeType: 'snippetGroup',
      label: snippetNode.data?.label || NODE_TYPES.snippet?.label || '流程片段',
      config: {
        ...(snippetNode.config || {}),
        display_width: Math.round(width),
        display_height: Math.round(height),
      },
      _baseClassName: 'wf-snippet-group-node',
      _snippetGroup: true,
      _snippetParentId: snippetId,
      _snippetChildCount: childNodes.length,
      snippet: {
        nodes: JSON.parse(JSON.stringify(innerNodes)),
        edges: JSON.parse(JSON.stringify(snippetNode.snippet?.edges || [])),
      },
    },
    zIndex: 0,
  }

  return { groupNode, childNodes }
}

export function normalizeExpandedSnippetFlowNodes(nodes = []) {
  const groups = nodes.filter((n) => isSnippetGroupFlowNode(n))
  if (!groups.length) return nodes
  let changed = false
  const byGroup = new Map(groups.map((g) => [g.id, []]))
  for (const node of nodes) {
    if (!node?.parentId || !byGroup.has(node.parentId) || isSnippetGroupFlowNode(node)) continue
    byGroup.get(node.parentId).push(node)
  }
  const next = nodes.map((node) => {
    if (!isSnippetGroupFlowNode(node) && !node.parentId) return node
    return { ...node }
  })
  const nextById = new Map(next.map((n) => [n.id, n]))

  for (const group of groups) {
    const cloneGroup = nextById.get(group.id)
    const children = byGroup.get(group.id) || []
    if (!children.length) continue
    const absolute = children.map((child) => {
      const cloneChild = nextById.get(child.id) || child
      const size = getFlowNodeSize(cloneChild.data?.nodeType || cloneChild.type, cloneChild.data?.config || {})
      return {
        child: cloneChild,
        width: cloneChild.width || size.width,
        height: cloneChild.height || size.height,
        absX: (group.position?.x || 0) + (cloneChild.position?.x || 0),
        absY: (group.position?.y || 0) + (cloneChild.position?.y || 0),
      }
    })
    const minAbsX = Math.min(...absolute.map((item) => item.absX))
    const minAbsY = Math.min(...absolute.map((item) => item.absY))
    const maxAbsRight = Math.max(...absolute.map((item) => item.absX + item.width))
    const maxAbsBottom = Math.max(...absolute.map((item) => item.absY + item.height))
    const nextGroupPos = {
      x: Math.round(minAbsX - SNIPPET_GROUP_PAD_X),
      y: Math.round(minAbsY - SNIPPET_GROUP_CONTENT_TOP),
    }
    const nextGroupWidth = Math.max(
      SNIPPET_GROUP_MIN_W,
      Math.round(maxAbsRight - nextGroupPos.x + SNIPPET_GROUP_PAD_X),
    )
    const nextGroupHeight = Math.max(
      SNIPPET_GROUP_MIN_H,
      Math.round(maxAbsBottom - nextGroupPos.y + SNIPPET_GROUP_PAD_BOTTOM),
    )

    if (
      Math.round(cloneGroup.position?.x || 0) !== nextGroupPos.x
      || Math.round(cloneGroup.position?.y || 0) !== nextGroupPos.y
      || Math.round(cloneGroup.width || 0) !== nextGroupWidth
      || Math.round(cloneGroup.height || 0) !== nextGroupHeight
    ) {
      changed = true
      cloneGroup.position = nextGroupPos
      cloneGroup.width = nextGroupWidth
      cloneGroup.height = nextGroupHeight
      cloneGroup.data = {
        ...(cloneGroup.data || {}),
        config: {
          ...(cloneGroup.data?.config || {}),
          display_width: nextGroupWidth,
          display_height: nextGroupHeight,
        },
        _snippetChildCount: absolute.length,
      }
    }

    for (const item of absolute) {
      const nextPos = {
        x: Math.round(item.absX - nextGroupPos.x),
        y: Math.round(item.absY - nextGroupPos.y),
      }
      if (
        Math.round(item.child.position?.x || 0) !== nextPos.x
        || Math.round(item.child.position?.y || 0) !== nextPos.y
      ) {
        changed = true
        item.child.position = nextPos
      }
      if (!item.child.parentId) {
        changed = true
        item.child.parentId = group.id
      }
    }
  }

  return changed ? next : nodes
}

export function workflowToFlow(workflow) {
  const persistedNodes = workflow?.nodes || []
  const nodeTypeById = new Map(persistedNodes.map((n) => [n.id, n.type]))
  const nodes = []
  const edges = []

  for (const n of persistedNodes) {
    if (n.type === 'snippet') {
      const { groupNode, childNodes } = buildExpandedSnippetNodes(n)
      const groupId = makeSnippetGroupFlowId(n.id)
      nodes.push(groupNode, ...childNodes)

      const bindings = deriveSnippetIoBindings(
        Array.isArray(n.snippet?.nodes) ? n.snippet.nodes : [],
        Array.isArray(n.snippet?.edges) ? n.snippet.edges : [],
      )

      for (const edge of bindings.edges) {
        if (edge.source === SNIPPET_PORT_IN_ID) {
          const edgeData = decorateSnippetFlowEdge(
            'snippet-port-out',
            edge.targetHandle || null,
            { ...(edge.data || {}), _snippetScope: 'internal', _snippetParentId: n.id },
          )
          edges.push(buildBaseFlowEdge(
            makeSnippetFlowEdgeId(n.id, 'port-in', edge.id),
            groupId,
            makeSnippetChildFlowId(n.id, edge.target),
            'snippet-port-out',
            edge.targetHandle || null,
            edgeData,
          ))
          continue
        }
        if (edge.target === SNIPPET_PORT_OUT_ID) {
          const edgeData = decorateSnippetFlowEdge(
            edge.sourceHandle || null,
            'snippet-port-in',
            { ...(edge.data || {}), _snippetScope: 'internal', _snippetParentId: n.id },
          )
          edges.push(buildBaseFlowEdge(
            makeSnippetFlowEdgeId(n.id, 'port-out', edge.id),
            makeSnippetChildFlowId(n.id, edge.source),
            groupId,
            edge.sourceHandle || null,
            'snippet-port-in',
            edgeData,
          ))
          continue
        }
        const edgeData = decorateSnippetFlowEdge(
          edge.sourceHandle || null,
          edge.targetHandle || null,
          { ...(edge.data || {}), _snippetScope: 'internal', _snippetParentId: n.id },
        )
        edges.push(buildBaseFlowEdge(
          makeSnippetFlowEdgeId(n.id, 'edge', edge.id),
          makeSnippetChildFlowId(n.id, edge.source),
          makeSnippetChildFlowId(n.id, edge.target),
          edge.sourceHandle || null,
          edge.targetHandle || null,
          edgeData,
        ))
      }
      continue
    }

    const size = getFlowNodeSize(n.type, n.config || {})
    nodes.push({
      id: n.id,
      type: 'workflowNode',
      position: n.position || { x: 0, y: 0 },
      width: size.width,
      height: size.height,
      data: {
        nodeType: n.type,
        label: n.data?.label || NODE_TYPES[n.type]?.label || n.type,
        config: mergeNodeConfig(n.type, n.config || {}),
      },
    })
  }

  for (const e of workflow?.edges || []) {
    const sourceType = nodeTypeById.get(e.source)
    const targetType = nodeTypeById.get(e.target)
    edges.push(buildBaseFlowEdge(
      e.id,
      sourceType === 'snippet' ? makeSnippetGroupFlowId(e.source) : e.source,
      targetType === 'snippet' ? makeSnippetGroupFlowId(e.target) : e.target,
      sourceType === 'snippet' ? 'snippet-out' : normalizeSnippetHandle(e.sourceHandle, '') || null,
      targetType === 'snippet' ? 'snippet-in' : normalizeSnippetHandle(e.targetHandle, '') || null,
      { ...(e.data || {}), _snippetScope: 'external' },
    ))
  }

  return {
    nodes: normalizeExpandedSnippetFlowNodes(nodes),
    edges,
  }
}

export function flowToWorkflow(flowNodes, flowEdges, meta = {}) {
  const snippetGroups = new Map()
  const snippetChildren = new Map()
  const topLevelFlowNodes = []
  const flowNodeById = new Map((flowNodes || []).map((node) => [node.id, node]))

  for (const node of flowNodes || []) {
    if (isSnippetGroupFlowNode(node)) {
      snippetGroups.set(node.data?._snippetParentId || parseSnippetGroupFlowId(node.id), node)
      continue
    }
    if (isSnippetChildFlowNode(node)) {
      const parentId = node.data?._snippetParentId || parseSnippetChildFlowId(node.id)?.parentId
      if (!parentId) continue
      const list = snippetChildren.get(parentId) || []
      list.push(node)
      snippetChildren.set(parentId, list)
      continue
    }
    topLevelFlowNodes.push(node)
  }

  const nodes = topLevelFlowNodes.map((n) => {
    const nodeType = n.data?.nodeType || n.type
    const base = {
      id: n.id,
      type: nodeType,
      position: n.position,
      config: n.data?.config || {},
      data: n.data?.label ? { label: n.data.label } : undefined,
    }
    if (nodeType === 'snippet') {
      base.snippet = JSON.parse(JSON.stringify(n.data?.snippet || { nodes: [], edges: [] }))
    }
    return base
  })

  const snippetEdgeBuckets = new Map()
  const snippetEdgeDedup = new Map()
  const topLevelEdges = new Map()

  const ensureSnippetBucket = (snippetId) => {
    if (!snippetEdgeBuckets.has(snippetId)) snippetEdgeBuckets.set(snippetId, [])
    if (!snippetEdgeDedup.has(snippetId)) snippetEdgeDedup.set(snippetId, new Set())
    return snippetEdgeBuckets.get(snippetId)
  }

  const addSnippetEdge = (snippetId, edge) => {
    const bucket = ensureSnippetBucket(snippetId)
    const dedupe = snippetEdgeDedup.get(snippetId)
    const key = `${edge.source}:${edge.target}:${edge.sourceHandle || ''}:${edge.targetHandle || ''}`
    if (dedupe.has(key)) return
    dedupe.add(key)
    bucket.push(edge)
  }

  for (const edge of flowEdges || []) {
    const sourceNode = flowNodeById.get(edge.source)
    const targetNode = flowNodeById.get(edge.target)
    const sourceChild = sourceNode && isSnippetChildFlowNode(sourceNode) ? sourceNode : null
    const targetChild = targetNode && isSnippetChildFlowNode(targetNode) ? targetNode : null
    const sourceGroup = sourceNode && isSnippetGroupFlowNode(sourceNode)
      ? (sourceNode.data?._snippetParentId || parseSnippetGroupFlowId(sourceNode.id))
      : null
    const targetGroup = targetNode && isSnippetGroupFlowNode(targetNode)
      ? (targetNode.data?._snippetParentId || parseSnippetGroupFlowId(targetNode.id))
      : null
    const sourceParentId = sourceChild?.data?._snippetParentId || null
    const targetParentId = targetChild?.data?._snippetParentId || null

    if (sourceGroup && targetParentId && sourceGroup === targetParentId && edge.sourceHandle === 'snippet-port-out') {
      addSnippetEdge(sourceGroup, {
        id: stripSnippetFlowEdgeId(sourceGroup, edge.id),
        source: SNIPPET_PORT_IN_ID,
        target: targetChild.data?._snippetInnerId || parseSnippetChildFlowId(targetChild.id)?.innerId || targetChild.id,
        sourceHandle: 'out',
        targetHandle: edge.targetHandle || null,
        data: pickPersistentEdgeData(edge),
      })
      continue
    }

    if (sourceParentId && targetGroup && sourceParentId === targetGroup && edge.targetHandle === 'snippet-port-in') {
      addSnippetEdge(sourceParentId, {
        id: stripSnippetFlowEdgeId(sourceParentId, edge.id),
        source: sourceChild.data?._snippetInnerId || parseSnippetChildFlowId(sourceChild.id)?.innerId || sourceChild.id,
        target: SNIPPET_PORT_OUT_ID,
        sourceHandle: edge.sourceHandle || null,
        targetHandle: 'in',
        data: pickPersistentEdgeData(edge),
      })
      continue
    }

    if (sourceParentId && targetParentId && sourceParentId === targetParentId) {
      addSnippetEdge(sourceParentId, {
        id: stripSnippetFlowEdgeId(sourceParentId, edge.id),
        source: sourceChild.data?._snippetInnerId || parseSnippetChildFlowId(sourceChild.id)?.innerId || sourceChild.id,
        target: targetChild.data?._snippetInnerId || parseSnippetChildFlowId(targetChild.id)?.innerId || targetChild.id,
        sourceHandle: edge.sourceHandle || null,
        targetHandle: edge.targetHandle || null,
        data: pickPersistentEdgeData(edge),
      })
      continue
    }

    const logicalSource = sourceGroup || edge.source
    const logicalTarget = targetGroup || edge.target
    topLevelEdges.set(edge.id, {
      id: edge.id,
      source: logicalSource,
      target: logicalTarget,
      sourceHandle: sourceGroup ? 'out' : normalizeSnippetHandle(edge.sourceHandle, ''),
      targetHandle: targetGroup ? 'in' : normalizeSnippetHandle(edge.targetHandle, ''),
      data: pickPersistentEdgeData(edge),
    })
  }

  for (const [snippetId, groupNode] of snippetGroups.entries()) {
    const children = snippetChildren.get(snippetId) || []
    const innerNodes = children.map((child) => {
      const innerId = child.data?._snippetInnerId || parseSnippetChildFlowId(child.id)?.innerId || child.id
      const nodeType = child.data?.nodeType || child.type
      const base = {
        id: innerId,
        type: nodeType,
        position: {
          x: Math.round((child.position?.x || 0) - SNIPPET_GROUP_PAD_X),
          y: Math.round((child.position?.y || 0) - SNIPPET_GROUP_CONTENT_TOP),
        },
        config: child.data?.config || {},
        data: child.data?.label ? { label: child.data.label } : undefined,
      }
      if (nodeType === 'snippet' && child.data?.snippet) {
        base.snippet = JSON.parse(JSON.stringify(child.data.snippet))
      }
      return base
    })
    nodes.push({
      id: snippetId,
      type: 'snippet',
      position: groupNode.position || { x: 0, y: 0 },
      config: {
        ...(groupNode.data?.config || {}),
        display_width: Math.round(groupNode.width || groupNode.data?.config?.display_width || SNIPPET_FLOW_W),
        display_height: Math.round(groupNode.height || groupNode.data?.config?.display_height || SNIPPET_FLOW_H),
      },
      data: groupNode.data?.label ? { label: groupNode.data.label } : undefined,
      snippet: {
        nodes: innerNodes,
        edges: snippetEdgeBuckets.get(snippetId) || [],
      },
    })
  }

  const nodeTypeById = new Map(nodes.map((n) => [n.id, n.type]))
  return {
    id: meta.id || 'custom_workflow',
    name: meta.name || '自定义工作流',
    description: meta.description || '',
    scope: 'chapter',
    version: 1,
    revision: meta.revision || 0,
    status: meta.status || 'draft',
    published_revision: meta.published_revision || meta.publishedRevision || 0,
    updated_at: meta.updated_at || meta.updatedAt || '',
    created_at: meta.created_at || meta.createdAt || '',
    content_type: meta.content_type || meta.contentType || 'novel_chapter',
    multi_agent_mode: meta.multi_agent_mode || meta.multiAgentMode || 'parallel',
    preset: false,
    variables: meta.variables || [],
    nodes,
    edges: [...topLevelEdges.values()].map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: normalizeSnippetHandle(
        e.sourceHandle,
        nodeTypeById.get(e.source) === 'snippet' ? 'out' : '',
      ),
      targetHandle: normalizeSnippetHandle(
        e.targetHandle,
        nodeTypeById.get(e.target) === 'snippet' ? 'in' : '',
      ),
      // e.data 已由 pickPersistentEdgeData 处理；不可再收窄，否则颜色/线宽等样式无法进入保存载荷
      data: e.data || { lineStyle: 'bezier', animated: true },
    })),
  }
}

/** 从工作流图推导变量面板数据 */
export function deriveWorkflowVariables(workflow) {
  const nodes = workflow?.nodes || []
  const edges = workflow?.edges || []
  const items = []
  for (const n of nodes) {
    const meta = NODE_TYPES[n.type]
    if (!meta?.outputs?.length) continue
    for (const out of meta.outputs) {
      const varName = meta.outputLabels?.[out] || `${n.id}_${out}`
      const usedBy = edges.filter((e) => e.source === n.id).length
      items.push({
        id: `${n.id}:${out}`,
        name: varName,
        nodeId: n.id,
        nodeLabel: n.data?.label || meta.label,
        nodeType: n.type,
        port: out,
        usedBy,
      })
    }
  }
  for (const v of workflow?.variables || []) {
    if (!v?.name) continue
    items.push({
      id: `custom:${v.name}`,
      name: v.name,
      nodeId: '',
      nodeLabel: v.description || '自定义变量',
      nodeType: 'custom',
      port: v.type || 'string',
      usedBy: 0,
      custom: true,
    })
  }
  return items
}

/** 从 API 合并节点类型元数据（label/description 等） */
export async function syncNodeRegistryFromApi(fetchNodeTypes) {
  try {
    const res = await fetchNodeTypes()
    const raw = res?.data?.node_types || res?.data?.types || res?.data || {}
    const entries = Array.isArray(raw)
      ? raw.map((item) => [item.id, item]).filter(([id]) => id)
      : Object.entries(raw)
    if (!entries.length) return false
    for (const [id, rawMeta] of entries) {
      const meta = {
        ...rawMeta,
        defaultConfig: rawMeta.defaultConfig || rawMeta.default_config || {},
        functionDefinition: rawMeta.functionDefinition || rawMeta.function_definition || {},
      }
      if (!NODE_TYPES[id]) {
        NODE_TYPES[id] = { ...meta, layer: meta.layer || 'creation' }
      } else {
        NODE_TYPES[id] = {
          ...NODE_TYPES[id],
          ...meta,
          layer: meta.layer || NODE_TYPES[id].layer,
        }
      }
    }
    return true
  } catch {
    return false
  }
}
