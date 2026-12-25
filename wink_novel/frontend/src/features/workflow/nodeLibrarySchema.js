/**
 * 创作组件库三级分类 — 对齐 workflow-vision.md 节点体系
 * start/end 不在库中展示（画布固定锚点）；上下文由 start 背包提供，无需独立输入节点
 */

import { NODE_LAYERS, NODE_TYPES } from './nodeRegistry'
import { inferAssetRootGroup } from './workflowAssetMeta'
import {
  LEGACY_HIDDEN_NODE_TYPES,
  PALETTE_BUILTIN_NODES,
} from './workflowBoundaryNodes'

export { PALETTE_BUILTIN_NODES, LEGACY_HIDDEN_NODE_TYPES, RETIRED_PALETTE_NODE_TYPES, isRetiredPaletteNodeType } from './workflowBoundaryNodes'

export const LIBRARY_TABS = [
  { id: 'all', label: '全部' },
  { id: 'agents', label: 'Agent节点' },
  { id: 'snippets', label: '片段节点' },
  { id: 'workflows', label: '工作流节点' },
]

/** 与 workflow-vision.md 对齐，并兼顾当前旧章节链路的主类别 */
export const LIBRARY_SECTIONS = [
  { id: 'input', label: '输入', description: '准备章节、世界、场景和用户指令等上下文', color: NODE_LAYERS.planning?.color || '#8b5cf6', icon: '◇' },
  { id: 'generation', label: '生成', description: '生产正文草稿、角色输出、场景素材和中间稿', color: NODE_LAYERS.creation?.color || '#6366f1', icon: '✍' },
  { id: 'check', label: '检查', description: '评审质量、判断分支、识别返工依据', color: NODE_LAYERS.inspection?.color || '#ef4444', icon: '◎' },
  { id: 'optimize', label: '优化', description: '润色、编辑、整合并形成最终交付内容', color: NODE_LAYERS.optimization?.color || '#14b8a6', icon: '◆' },
  { id: 'output', label: '输出', description: '收束结果、写回状态和创建快照', color: NODE_LAYERS.output?.color || '#10b981', icon: '▣' },
  { id: 'components', label: '组件', description: '复用完整工作流、流程片段和策略模板', color: 'var(--wf-accent)', icon: '📦' },
]

const NODE_SECTION = {
  text_input: 'input',
  style_samples: 'input',
  scene_context: 'input',
  chapter_plan: 'input',
  recent_chapters: 'input',
  world_state: 'input',
  user_hint: 'input',
  block_outline: 'input',
  transform_agent: 'generation',
  character_agent: 'generation',
  write: 'generation',
  judge_agent: 'check',
  logic_check: 'check',
  condition: 'check',
  loop: 'check',
  refine: 'optimize',
  editor_agent: 'optimize',
  gate: 'output',
  state_update: 'output',
  snapshot: 'output',
  end: 'output',
  snippet: 'components',
}

const NODE_SUBGROUP = {
  text_input: { id: 'direct_input', label: '直接输入', description: '输入待改编、待分析或待处理的长文本' },
  style_samples: { id: 'direct_input', label: '直接输入', description: '输入用于提取写作机制的风格样本' },
  scene_context: { id: 'scene', label: '场景上下文', description: '为多角色和推理链准备共享场景' },
  chapter_plan: { id: 'novel_context', label: '小说上下文', description: '旧章节链路可直接读取的小说输入' },
  recent_chapters: { id: 'novel_context', label: '小说上下文', description: '旧章节链路可直接读取的小说输入' },
  world_state: { id: 'novel_context', label: '小说上下文', description: '旧章节链路可直接读取的小说输入' },
  user_hint: { id: 'novel_context', label: '小说上下文', description: '旧章节链路可直接读取的小说输入' },
  transform_agent: { id: 'material', label: '素材生成', description: '通用文本转换、草稿、改写和推理展开' },
  character_agent: { id: 'character', label: '角色协作', description: '从实体库角色视角生成行动、对白和反应' },
  judge_agent: { id: 'judge', label: '质量判断', description: '输出 verdict 和返工依据' },
  editor_agent: { id: 'editor', label: '最终编辑', description: '汇总文档槽并形成交付文本' },
  condition: { id: 'branch', label: '分支控制', description: '根据判断结果改变执行路径' },
  loop: { id: 'branch', label: '分支控制', description: '根据判断结果改变执行路径' },
  gate: { id: 'human', label: '人工介入', description: '暂停流程等待用户确认或编辑' },
  snippet: { id: 'snippet', label: '流程片段', description: '复用一组已编排节点' },
  block_outline: { id: 'chapter_input', label: '章节输入', description: '章节规划和上下文准备' },
  write: { id: 'chapter_generation', label: '章节生成', description: '正文写作和草稿生成' },
  refine: { id: 'polish', label: '润色优化', description: '文风润色和内容打磨' },
  logic_check: { id: 'quality_check', label: '质量检查', description: '逻辑、设定和完成度检查' },
  state_update: { id: 'state_output', label: '状态写回', description: '世界状态、实体和时间线写回' },
  snapshot: { id: 'state_output', label: '状态写回', description: '世界状态、实体和时间线写回' },
}

/** 用户资产根分组 → 库内位置（与 ASSET_ROOT_GROUPS 一致） */
const ASSET_SECTION = {
  input: { sectionId: 'input', subgroupId: 'asset_input', subgroupLabel: '输入预设', subgroupDescription: '风格样本、改编原文和专项分析材料' },
  transform: { sectionId: 'generation', subgroupId: 'asset_transform', subgroupLabel: '生成预设', subgroupDescription: 'prompt 化的写作、改写、推理和摘要' },
  editor: { sectionId: 'optimize', subgroupId: 'asset_editor', subgroupLabel: '编辑预设', subgroupDescription: '小说正文、剧本、对白等成型格式' },
  judge: { sectionId: 'check', subgroupId: 'asset_judge', subgroupLabel: '评审预设', subgroupDescription: '逻辑、风格、人物动机和完成度判断' },
  character: { sectionId: 'generation', subgroupId: 'asset_character', subgroupLabel: '角色预设', subgroupDescription: '角色立场、语气和协作模板' },
  write: { sectionId: 'generation', subgroupId: 'asset_transform', subgroupLabel: '生成预设', subgroupDescription: 'prompt 化的写作、改写、推理和摘要' },
  plan: { sectionId: 'input', subgroupId: 'asset_context', subgroupLabel: '输入预设', subgroupDescription: '章节规划、上下文和场景准备' },
  refine: { sectionId: 'optimize', subgroupId: 'asset_editor', subgroupLabel: '编辑预设', subgroupDescription: '小说正文、剧本、对白等成型格式' },
  state: { sectionId: 'output', subgroupId: 'asset_state', subgroupLabel: '状态预设', subgroupDescription: '状态写回、摘要和记忆更新' },
  state_summary: { sectionId: 'output', subgroupId: 'asset_state', subgroupLabel: '状态预设', subgroupDescription: '状态写回、摘要和记忆更新' },
  logic: { sectionId: 'check', subgroupId: 'asset_judge', subgroupLabel: '评审预设', subgroupDescription: '逻辑、风格、人物动机和完成度判断' },
}

export function isNodeVisibleForContentType(nodeType, contentType = 'custom') {
  const meta = NODE_TYPES[nodeType]
  if (!meta) return false
  const ct = contentType || 'custom'
  const supported = meta.supported_types || meta.supportedTypes || ['novel_chapter']
  if (Array.isArray(supported) && supported.length === 0) return true
  return supported.includes(ct)
}

export function getNodeSectionId(nodeType) {
  return NODE_SECTION[nodeType] || 'generation'
}

export function getNodeSubgroup(nodeType) {
  return NODE_SUBGROUP[nodeType] || { id: 'misc', label: '其他' }
}

export function getAssetPlacement(asset) {
  const root = inferAssetRootGroup(asset)
  const mapped = ASSET_SECTION[root.id]
  if (mapped) return mapped
  return { sectionId: 'generation', subgroupId: 'asset_misc', subgroupLabel: 'Agent 预设' }
}

function builtinPaletteItem(nodeType) {
  const meta = NODE_TYPES[nodeType]
  if (!meta) return null
  const layer = NODE_LAYERS[meta.layer] || {}
  const subgroup = getNodeSubgroup(nodeType)
  return {
    id: nodeType,
    kind: 'builtin',
    nodeType,
    label: meta.label,
    description: meta.description,
    icon: meta.icon || '•',
    agent: meta.agent || '',
    layerColor: layer.color || '#64748b',
    layerLabel: layer.label || '',
    sectionId: getNodeSectionId(nodeType),
    subgroupId: subgroup.id,
    subgroupLabel: subgroup.label,
    subgroupDescription: subgroup.description || '',
    isFavorite: false,
    isOfficial: false,
    isRecent: false,
  }
}

function assetPaletteItem(asset) {
  const root = inferAssetRootGroup(asset)
  const meta = NODE_TYPES[asset.nodeType] || {}
  const placement = getAssetPlacement(asset)
  return {
    id: asset.id,
    kind: 'asset',
    nodeType: asset.nodeType,
    asset,
    label: asset.name,
    description: asset.description || meta.description || root.description,
    icon: root.icon || meta.icon || '★',
    agent: meta.agent || root.agentKey || '',
    layerColor: root.color || '#64748b',
    layerLabel: root.label || '',
    sectionId: placement.sectionId,
    subgroupId: placement.subgroupId,
    subgroupLabel: placement.subgroupLabel,
    subgroupDescription: placement.subgroupDescription || '',
    isFavorite: !!asset.favorite,
    isOfficial: !!asset.isOfficial,
    isRecent: !!asset.isRecent,
  }
}

function snippetPaletteItem(snippet) {
  const nodeTypes = (snippet.nodes || []).map((node) => node?.type).filter(Boolean)
  const sectionId = pickDominantSection(nodeTypes) || 'generation'
  return {
    id: snippet.id,
    kind: 'snippet',
    snippet,
    label: snippet.name,
    description: snippet.description || '可复用的多 Agent 流程块',
    icon: '📦',
    layerColor: 'var(--wf-accent)',
    sectionId,
    subgroupId: 'snippets',
    subgroupLabel: '流程片段',
    subgroupDescription: '拖入一组已编排的节点组合',
    isFavorite: !!snippet.favorite,
    isOfficial: false,
    isRecent: false,
  }
}

function templatePaletteItem(template, isOfficial = false) {
  return {
    id: template.id,
    kind: 'template',
    template,
    label: template.name || template.id,
    description: template.description || '',
    icon: isOfficial ? '📋' : '📝',
    layerColor: isOfficial ? 'var(--wf-accent)' : '#22c55e',
    sectionId: 'components',
    subgroupId: isOfficial ? 'official_workflows' : 'custom_workflows',
    subgroupLabel: isOfficial ? '工作流模板' : '我的工作流',
    subgroupDescription: isOfficial ? '官方预置的完整流程模板' : '你保存的完整流程',
    isOfficial,
    isFavorite: false,
    isRecent: false,
  }
}

function pickDominantSection(nodeTypes = []) {
  if (!nodeTypes.length) return null
  const counts = {}
  for (const type of nodeTypes) {
    const sectionId = getNodeSectionId(type)
    counts[sectionId] = (counts[sectionId] || 0) + 1
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || null
}

function matchesQuery(item, q) {
  if (!q) return true
  const hay = [
    item.label,
    item.description,
    item.id,
    item.nodeType,
    item.agent,
    item.subgroupLabel,
  ].filter(Boolean).join(' ').toLowerCase()
  return hay.includes(q)
}

export function buildLibraryTree({
  contentType = 'custom',
  tab = 'all',
  query = '',
  assets = [],
  snippets = [],
  customWorkflows = [],
  recentAssetIds = [],
  recentSnippetIds = [],
  includeAgents = true,
  includeSnippets = true,
  includeWorkflows = true,
  /** 已取消投放裸「流程节点」；默认 false。开始/结束仍为画布锚点。 */
  includeBuiltins = false,
  hiddenNodeTypes = null,
} = {}) {
  const q = String(query || '').trim().toLowerCase()
  const recentAssetSet = new Set(recentAssetIds)
  const recentSnippetSet = new Set(recentSnippetIds)
  const items = []

  const normalizedTab = tab === 'nodes' ? 'agents' : tab
  const showAgents = includeAgents && (
    normalizedTab === 'all' || normalizedTab === 'agents' || normalizedTab === 'recent' || normalizedTab === 'favorites'
  )
  const showSnippets = includeSnippets && (
    normalizedTab === 'all' || normalizedTab === 'snippets' || normalizedTab === 'recent' || normalizedTab === 'favorites'
  )
  const showWorkflows = includeWorkflows && (
    normalizedTab === 'all' || normalizedTab === 'workflows' || normalizedTab === 'recent' || normalizedTab === 'favorites'
  )

  if (showAgents) {
    if (includeBuiltins) {
      for (const nodeType of PALETTE_BUILTIN_NODES) {
        if (hiddenNodeTypes?.has?.(nodeType)) continue
        if (!isNodeVisibleForContentType(nodeType, contentType)) continue
        const item = builtinPaletteItem(nodeType)
        if (item) items.push(item)
      }
    }

    for (const asset of assets) {
      const nt = asset.nodeType
      if (!isNodeVisibleForContentType(nt, contentType)) continue
      if (LEGACY_HIDDEN_NODE_TYPES.has(nt) && !PALETTE_BUILTIN_NODES.includes(nt)) {
        // 旧 nodeType 资产仍展示（映射到新分组）
      }
      const enriched = { ...asset, isRecent: recentAssetSet.has(asset.id) }
      if (tab === 'recent' && !enriched.isRecent) continue
      if (tab === 'favorites' && !asset.favorite) continue
      items.push(assetPaletteItem(enriched))
    }
  }

  if (showSnippets) {
    for (const snippet of snippets) {
      const enriched = { ...snippet, isRecent: recentSnippetSet.has(snippet.id) }
      if (normalizedTab === 'recent' && !enriched.isRecent) continue
      if (normalizedTab === 'favorites' && !snippet.favorite) continue
      items.push(snippetPaletteItem(enriched))
    }
  }

  if (showWorkflows) {
    for (const t of customWorkflows) {
      if (normalizedTab === 'recent' || normalizedTab === 'favorites') continue
      items.push(templatePaletteItem(t, false))
    }
  }

  if (normalizedTab === 'recent') {
    const filtered = items.filter((i) => i.isRecent || (i.kind === 'snippet' && recentSnippetSet.has(i.id)))
    items.length = 0
    items.push(...filtered)
  } else if (normalizedTab === 'favorites') {
    const filtered = items.filter((i) => i.isFavorite)
    items.length = 0
    items.push(...filtered)
  }

  const filteredItems = q ? items.filter((i) => matchesQuery(i, q)) : items
  const sectionMap = {}
  for (const sec of LIBRARY_SECTIONS) {
    sectionMap[sec.id] = { section: sec, subgroups: {}, count: 0 }
  }

  for (const item of filteredItems) {
    const secId = item.sectionId || 'generation'
    if (!sectionMap[secId]) {
      sectionMap[secId] = {
        section: { id: secId, label: secId, color: '#64748b' },
        subgroups: {},
        count: 0,
      }
    }
    const sgId = item.subgroupId || 'misc'
    const sgLabel = item.subgroupLabel || '其他'
    if (!sectionMap[secId].subgroups[sgId]) {
      sectionMap[secId].subgroups[sgId] = {
        subgroup: { id: sgId, label: sgLabel, description: item.subgroupDescription || '' },
        items: [],
      }
    }
    sectionMap[secId].subgroups[sgId].items.push(item)
    sectionMap[secId].count += 1
  }

  return LIBRARY_SECTIONS.map((s) => s.id)
    .map((id) => {
      const entry = sectionMap[id]
      if (!entry || entry.count === 0) return null
      const subgroups = Object.values(entry.subgroups)
        .map((sg) => ({
          ...sg,
          items: sg.items.sort((a, b) => Number(b.isFavorite) - Number(a.isFavorite)),
        }))
        .filter((sg) => sg.items.length)
      return { ...entry, subgroups }
    })
    .filter(Boolean)
}

export function listSectionFilterChips() {
  return LIBRARY_SECTIONS.filter((s) => s.id !== 'components')
}
