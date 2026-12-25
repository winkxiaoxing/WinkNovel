export const MAX_RECENT_CHAPTERS_WINDOW = 3
export const DEFAULT_PAST_PLOT_SUMMARIES_WINDOW = 5
export const MAX_PAST_PLOT_SUMMARIES_WINDOW = 20

export const GLOBAL_VARIABLES = [
  {
    key: 'novel_profile',
    label: '小说资料',
    icon: '▣',
    desc: '小说名称、题材、简介、创建问卷与基础元信息。',
  },
  {
    key: 'generation_config',
    label: '生成配置',
    icon: '⚙',
    desc: '字数目标、记忆系统、逻辑检查、伏笔、快照等本书配置。',
  },
  {
    key: 'full_outline',
    label: '全书大纲',
    icon: '▥',
    desc: '作品信息、故事背景、世界观、核心设定、卷结构与整体规划。',
  },
  {
    key: 'world_background',
    label: '世界背景',
    icon: '◎',
    desc: '从全书大纲中提炼的故事背景、世界观、核心设定、题材和风格。',
  },
  {
    key: 'volume_outline',
    label: '当前卷纲',
    icon: '▧',
    desc: '当前章节所属卷的卷信息、卷剧情块与阶段目标。',
  },
  {
    key: 'block_outline',
    label: '当前剧情块',
    icon: '▨',
    desc: '当前章节对应的剧情块、块目标、承接关系和块内约束。',
  },
  {
    key: 'chapter_plan',
    label: '章节规划',
    icon: '▦',
    desc: '当前章节卡、剧情目标、必须完成的情节推进。',
  },
  {
    key: 'chapter_titles',
    label: '章节标题表',
    icon: '☰',
    desc: '已存在章节号与标题映射，用于命名风格和连续性参考。',
  },
  {
    key: 'chapter_refs',
    label: '章节引用',
    icon: '⌁',
    desc: '当前章节周边的前后章节、导入章节或参考章节信息。',
  },
  {
    key: 'past_plot_summaries',
    label: '过往剧情摘要',
    icon: '≡',
    desc: '读取“近章正文”窗口之前的状态追踪逐章剧情摘要。',
    hasCount: true,
    countKey: 'past_plot_summaries_window',
    countLabel: '章',
    defaultCount: DEFAULT_PAST_PLOT_SUMMARIES_WINDOW,
    min: 1,
    max: MAX_PAST_PLOT_SUMMARIES_WINDOW,
  },
  {
    key: 'recent_chapters',
    label: '近章正文',
    icon: '▤',
    desc: '读取前 N 章已定稿正文；合计最多注入 16000 字符，不是状态追踪摘要。',
    hasCount: true,
    countKey: 'recent_chapters_window',
    countLabel: '章',
    defaultCount: 3,
    min: 1,
    max: MAX_RECENT_CHAPTERS_WINDOW,
  },
  {
    key: 'world_state',
    label: '世界状态',
    icon: '◎',
    desc: '完整世界状态快照，包含大纲、状态追踪、实体、伏笔和系统维护数据。',
  },
  {
    key: 'entities',
    label: '实体索引',
    icon: '◉',
    desc: '角色、地点、物品、势力、秘闻等实体索引与生命周期摘要。',
  },
  {
    key: 'active_entities',
    label: '活跃实体',
    icon: '●',
    desc: '当前应完整注入的核心/活跃实体，适合写作和状态更新。',
  },
  {
    key: 'cooldown_entities',
    label: '冷却实体',
    icon: '◌',
    desc: '近期不活跃但仍可能影响剧情的实体摘要。',
  },
  {
    key: 'resolved_entities',
    label: '终结实体',
    icon: '⊘',
    desc: '已终结或禁止复活的实体，用于避免设定回退。',
  },
  {
    key: 'entity_timelines',
    label: '实体时间线',
    icon: '⇥',
    desc: '实体近期事件、状态变化、关系变化和章节轨迹。',
  },
  {
    key: 'relationships',
    label: '关系网络',
    icon: '⌘',
    desc: '人物、势力、地点、物品之间的当前关系与关系变化。',
  },
  {
    key: 'foreshadows',
    label: '伏笔线索',
    icon: '◇',
    desc: '未回收伏笔、悬念、隐藏信息和后续回收提示。',
  },
  {
    key: 'state_traces',
    label: '状态账本',
    icon: '≋',
    desc: '按章节积累的状态追踪记录、变化摘要和落地证据。',
  },
  {
    key: 'snapshots',
    label: '里程碑快照',
    icon: '◫',
    desc: '关键章节的状态快照，用于长线一致性和回滚参考。',
  },
  {
    key: 'logic_review',
    label: '逻辑检查记录',
    icon: '✓',
    desc: '当前或最近章节的逻辑检验结果、问题列表与修复状态。',
  },
  {
    key: 'current_draft',
    label: '当前草稿',
    icon: '✐',
    desc: '当前章节已有草稿内容，用于续写、重写、润色或对比。',
  },
  {
    key: 'current_final',
    label: '当前定稿',
    icon: '■',
    desc: '当前章节已有最终正文，用于检验、润色、状态更新或再处理。',
  },
  {
    key: 'workbench_notes',
    label: '工作台记录',
    icon: '☷',
    desc: '章节、规划、状态、记忆工作台中的对话和人工整理记录。',
  },
  {
    key: 'user_hint',
    label: '用户指令',
    icon: '✎',
    desc: '用户本次运行输入的创作要求、偏好和限制。',
  },
]

export const LEGACY_ALL_GLOBAL_VARIABLE_KEYS = GLOBAL_VARIABLES
  .filter((item) => item.key !== 'past_plot_summaries')
  .map((item) => item.key)

export const DEFAULT_GLOBAL_VARIABLE_KEYS = [
  'full_outline',
  'volume_outline',
  'block_outline',
  'chapter_plan',
  'past_plot_summaries',
  'recent_chapters',
  'active_entities',
  'cooldown_entities',
  'resolved_entities',
]

export const VISIBLE_GLOBAL_VARIABLE_KEYS = [
  'full_outline',
  'volume_outline',
  'block_outline',
  'chapter_plan',
  'past_plot_summaries',
  'recent_chapters',
  'active_entities',
  'cooldown_entities',
  'resolved_entities',
]

export function clampRecentChaptersWindow(value, maximum = MAX_RECENT_CHAPTERS_WINDOW) {
  const parsed = Number.parseInt(value, 10)
  const safeMaximum = Math.max(1, Math.min(MAX_RECENT_CHAPTERS_WINDOW, Number(maximum) || MAX_RECENT_CHAPTERS_WINDOW))
  if (!Number.isFinite(parsed)) return safeMaximum
  return Math.max(1, Math.min(safeMaximum, parsed))
}

export function clampPastPlotSummariesWindow(value, maximum = MAX_PAST_PLOT_SUMMARIES_WINDOW) {
  const parsed = Number.parseInt(value, 10)
  const safeMaximum = Math.max(
    1,
    Math.min(MAX_PAST_PLOT_SUMMARIES_WINDOW, Number(maximum) || MAX_PAST_PLOT_SUMMARIES_WINDOW),
  )
  if (!Number.isFinite(parsed)) return Math.min(DEFAULT_PAST_PLOT_SUMMARIES_WINDOW, safeMaximum)
  return Math.max(1, Math.min(safeMaximum, parsed))
}

export function isLegacyAllGlobalVariableSelection(keys) {
  if (!Array.isArray(keys)) return false
  const known = new Set(LEGACY_ALL_GLOBAL_VARIABLE_KEYS)
  const unique = keys.filter((key, index) => known.has(key) && keys.indexOf(key) === index)
  return unique.length === LEGACY_ALL_GLOBAL_VARIABLE_KEYS.length
}

export function normalizeGlobalVariableKeys(keys, fallback = DEFAULT_GLOBAL_VARIABLE_KEYS) {
  const source = Array.isArray(keys) ? keys : fallback
  const known = new Set(VISIBLE_GLOBAL_VARIABLE_KEYS)
  const unique = source.filter((key, index) => known.has(key) && source.indexOf(key) === index)
  const order = new Map(VISIBLE_GLOBAL_VARIABLE_KEYS.map((key, index) => [key, index]))
  return unique.sort((left, right) => order.get(left) - order.get(right))
}

export function getEnabledGlobalVariables(config) {
  const keys = normalizeGlobalVariableKeys(config?.context_fields)
  return GLOBAL_VARIABLES.filter(
    (item) => VISIBLE_GLOBAL_VARIABLE_KEYS.includes(item.key) && keys.includes(item.key),
  )
}

export function getGlobalVariableLabel(key) {
  return GLOBAL_VARIABLES.find((item) => item.key === key)?.label || key
}
