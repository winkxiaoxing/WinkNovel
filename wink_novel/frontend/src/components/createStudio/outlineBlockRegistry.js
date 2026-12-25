/**
 * 大纲 5 大块注册表 — 前后端块定义的唯一来源（前端侧）
 * 块 = 用户心智 / 分步工作流 / 块级 AI
 * 字段 = outline.json 顶层键 / 双击编辑
 */

export const OUTLINE_BLOCKS = [
  {
    id: 'basic',
    label: '基本信息',
    icon: '⬡',
    desc: '小说信息 / 叙事骨架 / 全书故事 / 完美结局 / 世界背景',
    fields: ['小说信息', '叙事骨架', '全书故事', '完美结局画面', '世界背景'],
    skill: 'outline_stage_block1.md',
    legacyStageIds: ['block1'],
    subSections: ['info', 'skeleton', 'story', 'ending', 'world'],
  },
  {
    id: 'cheat',
    label: '金手指设置',
    icon: '⚙',
    desc: '金手指或系统设置',
    fields: ['金手指设置'],
    skill: 'outline_stage_cheat.md',
    legacyStageIds: [],
    subSections: ['cheat'],
  },
  {
    id: 'power',
    label: '力量体系',
    icon: '⚡',
    desc: '等级与能力体系',
    fields: ['力量体系'],
    skill: 'outline_stage_power.md',
    legacyStageIds: [],
    subSections: ['power'],
  },
  {
    id: 'characters',
    label: '人物规划',
    icon: '◇',
    desc: '核心人物 / 感情线',
    fields: ['核心人物', '感情线'],
    skill: 'outline_stage_characters.md',
    legacyStageIds: ['romance'],
    subSections: ['characters', 'romance'],
  },
  {
    id: 'volumes',
    label: '卷结构',
    icon: '▤',
    desc: '分卷规划（≥3卷）',
    fields: ['卷结构'],
    skill: 'outline_stage_volumes.md',
    legacyStageIds: [],
    subSections: ['volumes'],
  },
]

/** 分步生成用（与 OUTLINE_BLOCKS 一致） */
export const OUTLINE_GENERATION_STAGES = OUTLINE_BLOCKS.map((b) => ({
  id: b.id,
  title: b.label,
  desc: b.desc,
  icon: b.icon,
}))

export const OUTLINE_STAGE_FIELD_MAP = Object.fromEntries(
  OUTLINE_BLOCKS.map((b) => [b.id, b.fields]),
)

export const OUTLINE_STAGE_SKILL_FILES = Object.fromEntries(
  OUTLINE_BLOCKS.map((b) => [b.id, b.skill]),
)

/** 兼容旧 stage id */
const LEGACY_STAGE_TO_BLOCK = {}
OUTLINE_BLOCKS.forEach((b) => {
  LEGACY_STAGE_TO_BLOCK[b.id] = b.id
  ;(b.legacyStageIds || []).forEach((legacy) => {
    LEGACY_STAGE_TO_BLOCK[legacy] = b.id
  })
})

export function normalizeBlockId(id) {
  const key = String(id || '').trim()
  return LEGACY_STAGE_TO_BLOCK[key] || key
}

export function getBlockById(id) {
  const norm = normalizeBlockId(id)
  return OUTLINE_BLOCKS.find((b) => b.id === norm) || null
}

export function getBlockFields(id) {
  return getBlockById(id)?.fields || []
}

/** 将任意 section / 子字段 id 归一为 5 大块之一（AI 维护粒度） */
export function resolveMaintainBlockKey(sectionKey) {
  const key = String(sectionKey || '').trim()
  if (getBlockById(key)) return normalizeBlockId(key)
  return OUTLINE_SECTION_BLOCK_MAP[key] || normalizeBlockId(key)
}

/** 字段级 section → 所属块 */
export const OUTLINE_SECTION_BLOCK_MAP = {}
OUTLINE_BLOCKS.forEach((b) => {
  (b.subSections || []).forEach((sec) => {
    OUTLINE_SECTION_BLOCK_MAP[sec] = b.id
  })
})

export const OUTLINE_BLOCK_PATCH_KEYS = Object.fromEntries(
  OUTLINE_BLOCKS.map((b) => [b.id, b.fields]),
)
