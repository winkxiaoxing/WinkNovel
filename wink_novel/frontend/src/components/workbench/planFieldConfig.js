export const PLAN_FIELDS = [
  { key: '章节名称', label: '章节名称', hint: '本章标题（与正文细纲一致，用于左侧导航展示）', rows: 1, placeholder: '例：火球背后的数字', step: 0 },
  { key: '本章剧情', label: '本章剧情', hint: '300–500 字因果句：起点 → 推动 → 阻碍 → 章末变化', rows: 6, placeholder: '例：李想回到宿舍，发现阿方索已等在门外……', required: true, step: 1 },
  { key: '本章目标', label: '本章目标', hint: '主角本章想达成什么？', rows: 2, placeholder: '例：在不暴露底牌的前提下拖延时间', step: 2 },
  { key: '主角修为变化', label: '主角修为变化', hint: '本章末主角等级/修为变化', rows: 2, placeholder: '例：算术学徒5级 → 算术学徒7级', step: 3 },
  { key: '关键事件', label: '关键事件', hint: '2–4 个关键节拍', rows: 3, placeholder: '1. …\n2. …', step: 4 },
  { key: '场景设定', label: '场景 / 人物', hint: '地点与出场角色', rows: 2, placeholder: '例：李想宿舍；李想、阿方索', step: 5 },
  { key: '冲突', label: '冲突 / 阻碍', hint: '本章核心矛盾', rows: 2, placeholder: '例：实力差距下的正面对峙', step: 6 },
  { key: '伏笔', label: '伏笔 / 悬念', hint: '埋下或回收的伏笔', rows: 2, placeholder: '例：埋下逆向追踪公式', step: 7 },
  { key: '章末钩子', label: '章末钩子', hint: '结尾悬念', rows: 2, placeholder: '例：门外传来副院长紧急通报——', step: 8 },
]

export const CHAPTER_PLAN_PERSIST_KEYS = PLAN_FIELDS.map((f) => f.key)

export const EMPTY_PLAN_DRAFT = PLAN_FIELDS.reduce((acc, f) => ({ ...acc, [f.key]: '' }), {})

export function draftFromCard(card) {
  const next = { ...EMPTY_PLAN_DRAFT }
  if (!card || typeof card !== 'object') return next
  PLAN_FIELDS.forEach((f) => {
    next[f.key] = String(card[f.key] || '').trim()
  })
  return next
}

export function draftFromDrawOption(opt) {
  const fields = opt?.fields && typeof opt.fields === 'object' ? opt.fields : {}
  const next = { ...EMPTY_PLAN_DRAFT }
  PLAN_FIELDS.forEach((f) => {
    const fromFields = String(fields[f.key] || '').trim()
    const fromPlot = f.key === '本章剧情' ? String(opt?.plot || '').trim() : ''
    const fromSummary = f.key === '本章目标' ? String(opt?.summary || '').trim() : ''
    const fromTitle = f.key === '章节名称' ? String(opt?.title || '').trim() : ''
    next[f.key] = fromFields || fromPlot || fromSummary || fromTitle
  })
  return next
}

/** 将 AI/抽卡结果与已有规划合并，避免空字段覆盖原章节名称等 */
export function mergePlanDraftWithExisting(nextDraft, existingDraft) {
  const next = { ...EMPTY_PLAN_DRAFT }
  PLAN_FIELDS.forEach((f) => {
    const incoming = String(nextDraft?.[f.key] || '').trim()
    const existing = String(existingDraft?.[f.key] || '').trim()
    next[f.key] = incoming || existing
  })
  return next
}

export function countFilledFields(draft) {
  return PLAN_FIELDS.filter((f) => String(draft?.[f.key] || '').trim()).length
}

export function truncateText(text, max = 72) {
  const s = String(text || '').trim()
  if (s.length <= max) return s
  return `${s.slice(0, max)}…`
}
