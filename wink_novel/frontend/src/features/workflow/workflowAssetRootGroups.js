/**
 * 创作资产根分组 — 与创作组件库分区对齐
 * 界面分区：生成 / 检查 / 优化（内部仍映射到 Agent 契约）
 */

export const ASSET_ROOT_GROUPS = [
  {
    id: 'input',
    label: '输入',
    icon: '📥',
    color: '#8b5cf6',
    agentKey: '',
    nodeType: 'text_input',
    sectionId: 'input',
    description: '保存可复用的长文本输入节点，用于风格样本、改编原文和专项分析材料',
  },
  {
    id: 'transform',
    label: '生成',
    icon: '✍',
    color: '#6366f1',
    agentKey: 'TransformAgent',
    nodeType: 'transform_agent',
    sectionId: 'generation',
    description: '生产正文草稿、改写、推理与中间稿（执行 Agent）',
  },
  {
    id: 'judge',
    label: '检查',
    icon: '◎',
    color: '#ef4444',
    agentKey: 'JudgeAgent',
    nodeType: 'judge_agent',
    sectionId: 'check',
    description: '评审质量、判断分支、识别返工依据（评审 Agent）',
  },
  {
    id: 'editor',
    label: '优化',
    icon: '◆',
    color: '#14b8a6',
    agentKey: 'EditorAgent',
    nodeType: 'editor_agent',
    sectionId: 'optimize',
    description: '润色、编辑、整合并形成最终交付内容（编辑 Agent）',
  },
  {
    id: 'character',
    label: '生成',
    icon: '◉',
    color: '#f43f5e',
    agentKey: 'CharacterAgent',
    nodeType: 'character_agent',
    sectionId: 'generation',
    description: '以实体库角色视角生成行动、对白与反应（角色 Agent）',
  },
]

/** 新建资产可选根分组 — 与界面分区「生成 / 检查 / 优化」一一对应 */
export const ASSET_CREATE_ROOT_OPTIONS = ASSET_ROOT_GROUPS.filter((g) => (
  g.id === 'input' || g.id === 'transform' || g.id === 'judge' || g.id === 'editor'
))

/** 创作组件库分区 → 默认根分组 */
export const SECTION_TO_ASSET_ROOT = {
  input: 'input',
  generation: 'transform',
  check: 'judge',
  optimize: 'editor',
}

export function assetRootFromLibrarySection(sectionId) {
  return SECTION_TO_ASSET_ROOT[sectionId] || 'transform'
}

/** 旧根分组 id → 新根分组（用户资产迁移） */
const LEGACY_ROOT_TO_NEW = {
  write: 'transform',
  plan: 'transform',
  refine: 'transform',
  state: 'transform',
  state_summary: 'transform',
  logic: 'judge',
}

/** nodeType → 默认根分组 */
const NODE_TYPE_TO_ROOT = {
  text_input: 'input',
  style_samples: 'input',
  transform_agent: 'transform',
  editor_agent: 'editor',
  judge_agent: 'judge',
  character_agent: 'character',
  scene_context: 'transform',
  write: 'transform',
  block_outline: 'transform',
  chapter_plan: 'transform',
  refine: 'transform',
  state_update: 'transform',
  logic_check: 'judge',
  start: 'transform',
  end: 'editor',
}

const ROOT_BY_ID = Object.fromEntries(ASSET_ROOT_GROUPS.map((g) => [g.id, g]))

export function getAssetRootGroup(id) {
  const key = LEGACY_ROOT_TO_NEW[id] || id
  return ROOT_BY_ID[key] || null
}

export function getAssetRootGroupForNodeType(nodeType) {
  const rootId = NODE_TYPE_TO_ROOT[nodeType]
  return rootId ? ROOT_BY_ID[rootId] : null
}

/** 从资产推断根分组（兼容旧 rootGroup / nodeType） */
export function inferAssetRootGroup(asset) {
  const explicit = String(asset?.rootGroup || '').trim()
  if (explicit) {
    const mapped = LEGACY_ROOT_TO_NEW[explicit] || explicit
    if (ROOT_BY_ID[mapped]) return ROOT_BY_ID[mapped]
  }
  const nt = String(asset?.nodeType || '').trim()
  const fromNode = getAssetRootGroupForNodeType(nt)
  if (fromNode) return fromNode
  return ROOT_BY_ID.transform
}

/** 顶部分类 Tab：全部 + 生成 / 检查 / 优化（与创作组件库分区一致） */
export const ASSET_CATEGORY_TABS = [
  { id: 'all', label: '全部分类', icon: '✦', color: 'var(--accent)' },
  ...ASSET_CREATE_ROOT_OPTIONS.map((g) => ({
    id: g.sectionId || g.id,
    label: g.label,
    icon: g.icon,
    color: g.color,
  })),
]

export function isAgentRootGroup(rootGroupId) {
  const g = getAssetRootGroup(rootGroupId)
  return !!(g?.agentKey)
}

/** 保存资产时规范化 rootGroup + nodeType */
export function normalizeAssetRootGroup(asset) {
  const root = inferAssetRootGroup(asset)
  return {
    rootGroup: root.id,
    nodeType: asset?.nodeType || root.nodeType,
  }
}
