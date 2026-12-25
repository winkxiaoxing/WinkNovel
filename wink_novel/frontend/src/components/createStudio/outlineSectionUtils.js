import {
  OUTLINE_BLOCKS,
  OUTLINE_BLOCK_PATCH_KEYS,
  OUTLINE_SECTION_BLOCK_MAP,
  getBlockById,
  normalizeBlockId,
  resolveMaintainBlockKey,
} from './outlineBlockRegistry'

export { OUTLINE_SECTION_BLOCK_MAP as OUTLINE_SECTION_STAGE_MAP }

const BLOCK_META = Object.fromEntries(
  OUTLINE_BLOCKS.map((b) => [b.id, { label: b.label, stage: b.id, icon: b.icon }]),
)

export const SECTION_META = {
  ...BLOCK_META,
  info: { label: '小说信息', stage: 'basic', icon: '⬡' },
  skeleton: { label: '叙事骨架', stage: 'basic', icon: '⬡' },
  story: { label: '全书故事', stage: 'basic', icon: '✦' },
  ending: { label: '完美结局画面', stage: 'basic', icon: '◎' },
  world: { label: '世界背景', stage: 'basic', icon: '◈' },
  romance: { label: '感情线', stage: 'characters', icon: '♥' },
}

/** 各块 / 字段 AI / 抽卡快捷预设 */
export const SECTION_AI_PRESETS = {
  basic: ['补全基本信息五件套', '优化叙事骨架与全书故事', '强化世界规则与结局画面'],
  info: ['补全书名类型主题', '估算合理总章节数', '明确题材与核心主题'],
  skeleton: ['选定结构模型', '强化读者欲望入口', '完善选型依据'],
  story: ['写清起点到终局', '强化阻碍与代价', '对齐完美结局画面'],
  ending: ['感官化终局画面', '与全书故事闭环', '突出情感落点'],
  world: ['完善世界运行规则', '明确核心矛盾来源', '写清硬限制与代价'],
  cheat: ['设计有代价的金手指', '强化使用限制', '与主角困境绑定'],
  power: ['设计 6-8 级体系', '写清跨级规则', '与卷级成长对齐'],
  characters: ['完善主角与配角', '设定感情线类型', '对齐等级与关系推进'],
  romance: ['明确感情线类型', '补全主要感情对象', '规划关系推进节奏'],
  volumes: ['规划至少 3 卷', '差异化主欲望层', '对齐总章节数'],
}

export const SECTION_DRAW_PRESETS = {
  basic: ['偏热血升级', '偏悬疑解谜', '偏群像权谋'],
  cheat: ['系统流', '血脉觉醒', '知识差开挂'],
  power: ['修真境界', '异能评级', '科技武装'],
  characters: ['孤狼+团队', '单线慢热', '多线修罗场'],
  volumes: ['三卷起势-爆点-终局', '五卷长线升级', '快节奏短卷'],
}

function deepClone(obj) {
  try { return JSON.parse(JSON.stringify(obj ?? {})) } catch { return {} }
}

/** 与后端 _deep_merge_outline_dict 一致：对象字段递归合并，其余直接覆盖 */
const OUTLINE_DICT_MERGE_TOP_KEYS = new Set([
  '小说信息', '叙事骨架', '世界背景', '金手指设置', '系统设置',
  '力量体系', '核心人物', '感情线', '卷结构',
])

export function shouldSkipPatchMergeValue(key, value, baseValue) {
  if (value === '' || value === null || value === undefined) return true
  if (key === '总章节数' && value === 0 && Number(baseValue) > 0) return true
  return false
}

const CHARACTER_PRUNE_HINT = /只保留主角|仅保留主角|只留下主角|删除(?:全部|所有)(?:核心)?配角|不要(?:任何)?配角|精简(?:为)?(?:仅)?主角|清除(?:全部)?配角/
const CHARACTER_PRUNE_MSG = /删除了核心配角(?:数组|内容)?|只保留主角|精简为.*仅.*主角|移除了(?:全部|所有).*配角/
const SUPPORT_FULL_REPLACE_HINT = /重写(?:全部)?配角|配角(?:只|仅)保留|只要这些配角|替换(?:全部|所有)配角|核心配角(?:改为|换成)/

function normalizeCharacterName(name) {
  return String(name || '').trim()
}

/** 从用户指令 / AI 说明中提取要删除的角色姓名（单个删除，非清空全部配角） */
export function extractDeleteCharacterNames(userHint = '', aiSummary = '') {
  const names = new Set()
  const texts = [String(userHint || ''), String(aiSummary || '')]
  texts.forEach((text) => {
    if (!text.trim()) return
    if (CHARACTER_PRUNE_HINT.test(text) || CHARACTER_PRUNE_MSG.test(text)) return
    const singleDeleteRe = /(?:删除|去掉|移除|踢掉|不要)(?:了)?(?:配角|角色|人物)?[「『"'"\s]*([\u4e00-\u9fa5A-Za-z0-9_·]{1,24})/g
    let m
    while ((m = singleDeleteRe.exec(text)) !== null) {
      const n = normalizeCharacterName(m[1])
      if (n && !/^(全部|所有|配角|角色|人物)$/.test(n)) names.add(n)
    }
    const removedRe = /(?:已删除|已移除|已去掉)[了「『"'"\s]*([\u4e00-\u9fa5A-Za-z0-9_·]{1,24})/g
    while ((m = removedRe.exec(text)) !== null) {
      const n = normalizeCharacterName(m[1])
      if (n) names.add(n)
    }
  })
  return names
}

function shouldFullReplaceSupports(opts = {}) {
  const hint = String(opts.userHint || '').trim()
  const summary = String(opts.aiSummary || '').trim()
  if (SUPPORT_FULL_REPLACE_HINT.test(hint) || SUPPORT_FULL_REPLACE_HINT.test(summary)) return true
  return CHARACTER_PRUNE_HINT.test(hint) || CHARACTER_PRUNE_MSG.test(summary)
}

/** 核心配角数组：默认按姓名 upsert 合并，保留未提及的既有角色 */
export function mergeSupportingCharactersPatch(baseList, patchList, opts = {}) {
  const base = Array.isArray(baseList) ? baseList.map((c) => deepClone(c)) : []
  if (!Array.isArray(patchList)) return undefined
  if (patchList.length === 0) return []

  if (shouldFullReplaceSupports(opts)) {
    return normalizeCoreCharacters({ 核心配角: patchList }).核心配角
  }

  const deleteNames = extractDeleteCharacterNames(opts.userHint, opts.aiSummary)
  const byName = new Map()
  base.forEach((c) => {
    const n = normalizeCharacterName(c?.姓名)
    if (n && !deleteNames.has(n)) byName.set(n, deepClone(c))
  })
  normalizeCoreCharacters({ 核心配角: patchList }).核心配角.forEach((c) => {
    const n = normalizeCharacterName(c?.姓名)
    if (!n) return
    const prev = byName.get(n) || {}
    byName.set(n, { ...prev, ...c, 姓名: c.姓名 || prev.姓名 })
  })
  return Array.from(byName.values())
}

/** 感情线对象数组：按姓名 upsert，保留未提及条目 */
export function mergeRomanceTargetsPatch(baseList, patchList, opts = {}) {
  const base = Array.isArray(baseList) ? baseList.map((c) => deepClone(c)) : []
  if (!Array.isArray(patchList)) return undefined
  if (patchList.length === 0) return []

  if (shouldFullReplaceSupports(opts)) {
    return normalizeRomanceData({ 主要感情对象: patchList }).主要感情对象 || []
  }

  const deleteNames = extractDeleteCharacterNames(opts.userHint, opts.aiSummary)
  const byName = new Map()
  base.forEach((c) => {
    const n = normalizeCharacterName(c?.姓名)
    if (n && !deleteNames.has(n)) byName.set(n, deepClone(c))
  })
  normalizeRomanceData({ 主要感情对象: patchList }).主要感情对象?.forEach((c) => {
    const n = normalizeCharacterName(c?.姓名)
    if (!n) return
    const prev = byName.get(n) || {}
    byName.set(n, { ...prev, ...c, 姓名: c.姓名 || prev.姓名 })
  })
  return Array.from(byName.values())
}

function expandCharacterListPatch(currentOutline, scopedPatch, sectionKey, opts = {}) {
  if (resolveMaintainBlockKey(sectionKey) !== 'characters') return scopedPatch
  const out = deepClone(scopedPatch)
  const currentChars = normalizeCoreCharacters(currentOutline?.核心人物 || {})
  const currentRomance = normalizeRomanceData(currentOutline?.感情线 || {})

  if (out.核心人物 && typeof out.核心人物 === 'object' && '核心配角' in out.核心人物) {
    const merged = mergeSupportingCharactersPatch(
      currentChars.核心配角,
      out.核心人物.核心配角,
      opts,
    )
    if (merged !== undefined) {
      out.核心人物 = { ...out.核心人物, 核心配角: merged }
    }
  }
  if (out.感情线 && typeof out.感情线 === 'object' && '主要感情对象' in out.感情线) {
    const merged = mergeRomanceTargetsPatch(
      currentRomance.主要感情对象,
      out.感情线.主要感情对象,
      opts,
    )
    if (merged !== undefined) {
      out.感情线 = { ...out.感情线, 主要感情对象: merged }
    }
  }
  return out
}

/** 将 AI 增量 patch 展开为可安全写回的 merge patch（配角按姓名合并） */
export function buildSectionMergePatch(currentOutline, scopedPatch, sectionKey, opts = {}) {
  if (!scopedPatch || typeof scopedPatch !== 'object') return null
  return expandCharacterListPatch(deepClone(currentOutline || {}), scopedPatch, sectionKey, opts)
}

/** 用户/AI 表达「只留主角」等删除意图时，补全 patch 中缺失的空数组字段 */
export function applyCharacterBlockPruneIntent(rawPatch, sectionKey, opts = {}) {
  if (!rawPatch || typeof rawPatch !== 'object') return rawPatch
  if (resolveMaintainBlockKey(sectionKey) !== 'characters') return rawPatch

  const hint = String(opts.userHint || '').trim()
  const summary = String(opts.aiSummary || '').trim()
  if (!CHARACTER_PRUNE_HINT.test(hint) && !CHARACTER_PRUNE_MSG.test(summary)) return rawPatch

  const out = { ...rawPatch }
  const chars = out.核心人物
  if (chars && typeof chars === 'object' && !Array.isArray(chars)) {
    const hasSupportKey = ['核心配角', '配角', '核心配角列表', '配角列表'].some((k) => k in chars)
    if (!hasSupportKey && chars.主角) {
      out.核心人物 = { ...chars, 核心配角: [] }
    }
  }
  if (out.感情线 && typeof out.感情线 === 'object') {
    const romance = out.感情线
    const typeNone = String(romance.类型 || romance.感情线类型 || '').trim() === '无'
    if (typeNone && !('主要感情对象' in romance)) {
      out.感情线 = { ...romance, 主要感情对象: [] }
    }
  }
  return out
}

function isMeaningfulPatchValue(key, value) {
  if (value === null || value === undefined) return false
  if (key === '总章节数') {
    const num = Number(value)
    return Number.isFinite(num) && num > 0
  }
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.keys(value).length > 0
  return String(value).trim() !== ''
}

/** 从原始 patch 中只提取 AI 实际给出且有意义的子字段 */
function pickPartialDict(raw, fieldDefs) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const src = { ...raw }
  const out = {}
  fieldDefs.forEach(({ keys, target, normalize }) => {
    if (!srcHasAny(src, keys)) return
    const value = normalize ? normalize(src) : src[keys.find((k) => k in src)]
    if (isMeaningfulPatchValue(target, value)) out[target] = value
  })
  return out
}

function deepMergeOutlineDict(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch
  const out = (base && typeof base === 'object' && !Array.isArray(base)) ? { ...base } : {}
  Object.entries(patch).forEach(([k, v]) => {
    if (shouldSkipPatchMergeValue(k, v, out[k])) return
    if (
      OUTLINE_DICT_MERGE_TOP_KEYS.has(k)
      && v && typeof v === 'object' && !Array.isArray(v)
      && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])
    ) {
      out[k] = deepMergeOutlineDict(out[k], v)
    } else {
      out[k] = v
    }
  })
  return out
}

/** 将 patch 合并进当前 outline，再提取本区块预览（写回前展示合并后效果） */
export function buildSectionPreviewFromPatch(currentOutline, patch, sectionKey, opts = {}) {
  const scoped = patchToSectionOutline(patch, sectionKey)
  if (!scoped) return null
  const mergePatch = buildSectionMergePatch(currentOutline, scoped, sectionKey, opts)
  if (!mergePatch) return null
  const merged = deepMergeOutlineDict(deepClone(currentOutline), mergePatch)
  return patchToSectionOutline(merged, sectionKey)
}

function coerceTagList(value) {
  if (Array.isArray(value)) return value.map((x) => String(x || '').trim()).filter(Boolean)
  if (typeof value === 'string' && value.trim()) {
    return value.split(/[、,，/|]/).map((x) => x.trim()).filter(Boolean)
  }
  return []
}

/** 将 AI 常见别名归一为 outline_agent.md 标准「核心人物」结构 */
export function normalizeCoreCharacters(raw) {
  if (!raw || typeof raw !== 'object') return { 主角: {}, 核心配角: [] }
  const src = { ...raw }
  let supports = src.核心配角 ?? src.配角 ?? src.核心配角列表 ?? src.配角列表
  if (supports && typeof supports === 'object' && !Array.isArray(supports)) {
    supports = Object.entries(supports).map(([name, val]) => {
      if (!val || typeof val !== 'object') {
        return { 姓名: String(name || '').trim(), 基础设定: String(val || '').trim() }
      }
      return { 姓名: String(val.姓名 || val.名字 || name || '').trim(), ...val }
    })
  }
  if (!Array.isArray(supports)) supports = []

  const protagonist = src.主角 && typeof src.主角 === 'object' ? { ...src.主角 } : {}
  return {
    主角: protagonist,
    核心配角: supports.map((item) => {
      if (!item || typeof item !== 'object') return item
      const c = { ...item }
      return {
        ...c,
        姓名: String(c.姓名 || c.名字 || c.name || '').trim(),
        功能标签: coerceTagList(c.功能标签 || c.定位 || c.角色定位 || c.标签),
        与主角关系: String(c.与主角关系 || c.关系 || c.作用 || '').trim(),
        基础设定: String(
          c.基础设定 || c.设定 || c.描述 || c.核心特质 || c.角色 || '',
        ).trim(),
      }
    }).filter((c) => c && (c.姓名 || c.与主角关系 || c.基础设定 || (c.功能标签 && c.功能标签.length))),
  }
}

export function normalizeRomanceData(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const out = { ...raw }
  out.类型 = String(out.类型 || out.感情线类型 || '无').trim() || '无'
  const targets = out.主要感情对象 ?? out.对象 ?? out.感情对象
  if (Array.isArray(targets)) {
    out.主要感情对象 = targets.map((item) => {
      if (!item || typeof item !== 'object') {
        return { 姓名: String(item || '').trim(), 与主角关系发展: '' }
      }
      return {
        姓名: String(item.姓名 || item.名字 || '').trim(),
        与主角关系发展: String(item.与主角关系发展 || item.关系发展 || item.关系 || '').trim(),
      }
    }).filter((x) => x.姓名 || x.与主角关系发展)
  }
  return out
}

/** 归一化「小说信息」字段，兼容 AI 常见别名 */
export function normalizeNovelInfo(raw) {
  if (!raw || typeof raw !== 'object') {
    return { 书名: '', 类型: '', 主题: '', 总章节数: 0 }
  }
  const src = { ...raw }
  const out = {
    书名: String(src.书名 || src.title || src.名称 || '').trim(),
    类型: String(src.类型 || src.genre || src.题材 || src.分类 || '').trim(),
    主题: String(src.主题 || src.theme || src.核心主题 || '').trim(),
    总章节数: 0,
  }
  let chapters = src.总章节数 ?? src.章节数 ?? src.chapters ?? src.总章数
  if (typeof chapters === 'string') {
    const digits = chapters.replace(/\D/g, '')
    chapters = digits ? parseInt(digits, 10) : 0
  }
  const num = Number(chapters)
  out.总章节数 = Number.isFinite(num) && num > 0 ? Math.round(num) : 0
  return out
}

function srcHasAny(src, keys) {
  return keys.some((k) => Object.prototype.hasOwnProperty.call(src, k))
}

/** patch 切片用：只保留 AI 实际给出且有意义的字段，避免空默认值覆盖已有内容 */
export function normalizeNovelInfoPartial(raw) {
  const full = normalizeNovelInfo(raw)
  return pickPartialDict(raw, [
    { keys: ['书名', 'title', '名称'], target: '书名', normalize: () => full.书名 },
    { keys: ['类型', 'genre', '题材', '分类'], target: '类型', normalize: () => full.类型 },
    { keys: ['主题', 'theme', '核心主题'], target: '主题', normalize: () => full.主题 },
    { keys: ['总章节数', '章节数', 'chapters', '总章数'], target: '总章节数', normalize: () => full.总章节数 },
  ])
}

export function normalizeSkeletonPartial(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const src = { ...raw }
  const out = {}
  if (srcHasAny(src, ['结构模型']) && isMeaningfulPatchValue('结构模型', src.结构模型)) {
    out.结构模型 = String(src.结构模型 || '').trim()
  }
  if (srcHasAny(src, ['读者欲望入口'])) {
    const entry = src.读者欲望入口
    const normalized = Array.isArray(entry)
      ? entry.map((x) => String(x || '').trim()).filter(Boolean)
      : String(entry || '').trim()
    if (isMeaningfulPatchValue('读者欲望入口', normalized)) out.读者欲望入口 = normalized
  }
  if (srcHasAny(src, ['选型依据']) && isMeaningfulPatchValue('选型依据', src.选型依据)) {
    out.选型依据 = String(src.选型依据 || '').trim()
  }
  return out
}

export function normalizeWorldBackgroundPartial(raw) {
  return pickPartialDict(raw, [
    { keys: ['世界运行规则'], target: '世界运行规则' },
    { keys: ['核心矛盾来源'], target: '核心矛盾来源' },
    { keys: ['硬限制与代价'], target: '硬限制与代价' },
    { keys: ['认知层级'], target: '认知层级' },
  ])
}

export function normalizeCheatPartial(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const src = { ...raw }
  const out = {}
  if (srcHasAny(src, ['名称', '类型', 'name'])) {
    const name = String(src.名称 || src.类型 || src.name || '').trim()
    if (name) out.名称 = name
  }
  if (srcHasAny(src, ['作用', '触发与交互', 'effect'])) {
    const action = String(src.作用 || src.触发与交互 || src.effect || '').trim()
    if (action) out.作用 = action
  }
  if (srcHasAny(src, ['使用限制', '硬限制', 'limit'])) {
    const limits = src.使用限制 ?? src.硬限制 ?? src.limit
    const limitsStr = Array.isArray(limits) ? limits.map((x) => String(x || '').trim()).filter(Boolean).join('；') : String(limits ?? '').trim()
    if (limitsStr) out.使用限制 = limitsStr
  }
  return out
}

function pickPartialProtagonist(raw) {
  if (!raw || typeof raw !== 'object') return null
  const out = {}
  Object.entries(raw).forEach(([k, v]) => {
    if (!shouldSkipPatchMergeValue(k, v)) out[k] = v
  })
  return Object.keys(out).length ? normalizeCoreCharacters({ 主角: out }).主角 : null
}

export function normalizeCoreCharactersPartial(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const src = { ...raw }
  const out = {}
  if ('主角' in src && src.主角 && typeof src.主角 === 'object') {
    const protagonist = pickPartialProtagonist(src.主角)
    if (protagonist) out.主角 = protagonist
  }
  const supportKey = ['核心配角', '配角', '核心配角列表', '配角列表'].find((k) => k in src)
  if (supportKey) {
    const rawSupports = src[supportKey]
    if (Array.isArray(rawSupports) && rawSupports.length === 0) {
      out.核心配角 = []
    } else {
      const supports = normalizeCoreCharacters({ [supportKey]: rawSupports }).核心配角
      if (Array.isArray(supports) && supports.length) out.核心配角 = supports
    }
  }
  return out
}

export function normalizeRomanceDataPartial(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const src = { ...raw }
  const out = {}
  if (srcHasAny(src, ['类型', '感情线类型'])) {
    const type = normalizeRomanceData(src).类型
    if (isMeaningfulPatchValue('类型', type)) out.类型 = type
  }
  if (srcHasAny(src, ['主要感情对象', '对象', '感情对象'])) {
    const rawTargets = src.主要感情对象 ?? src.对象 ?? src.感情对象
    if (Array.isArray(rawTargets) && rawTargets.length === 0) {
      out.主要感情对象 = []
    } else {
      const targets = normalizeRomanceData(src).主要感情对象
      if (Array.isArray(targets) && targets.length) out.主要感情对象 = targets
    }
  }
  return out
}

function normalizeVolumeItemPartial(raw) {
  return pickPartialDict(raw, [
    { keys: ['对应章节'], target: '对应章节' },
    { keys: ['主欲望层'], target: '主欲望层' },
    { keys: ['本卷故事'], target: '本卷故事' },
    { keys: ['主角等级变化'], target: '主角等级变化' },
    { keys: ['主角处境变化'], target: '主角处境变化' },
    { keys: ['卷末期待位'], target: '卷末期待位' },
  ])
}

export function normalizeVolumesPartial(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out = {}
  Object.entries(raw).forEach(([volKey, volVal]) => {
    if (!volVal || typeof volVal !== 'object' || Array.isArray(volVal)) return
    const partial = normalizeVolumeItemPartial(volVal)
    if (Object.keys(partial).length) out[volKey] = partial
  })
  return out
}

function normalizePowerLevelRow(item) {
  if (!item || typeof item !== 'object') {
    return { 等级名: '', 核心能力: '', 进阶条件: '', 跨级战斗: '' }
  }
  return {
    等级名: String(item.等级名 || item.名称 || item.境界 || item.等级 || '').trim(),
    核心能力: String(item.核心能力 || item.能力 || item.描述 || '').trim(),
    进阶条件: String(item.进阶条件 || item.进阶方式 || item.进阶 || '').trim(),
    跨级战斗: String(item.跨级战斗 || item.跨级 || '').trim(),
  }
}

function isFlatPowerLevelRow(item) {
  if (!item || typeof item !== 'object') return false
  if (Array.isArray(item.等级列表) && item.等级列表.length > 0) return false
  const markers = ['核心能力', '能力', '进阶条件', '进阶方式', '进阶', '跨级战斗', '跨级', '描述']
  return markers.some((k) => String(item[k] || '').trim())
}

function looksLikeFlatPowerLevelList(items) {
  if (!Array.isArray(items) || !items.length) return false
  const dictItems = items.filter((x) => x && typeof x === 'object')
  if (!dictItems.length) return false
  const flatRows = dictItems.filter(isFlatPowerLevelRow)
  return flatRows.length >= Math.max(1, dictItems.length)
}

/** 力量体系：扁平境界数组 → 标准 [{名称,来源,等级列表,通用限制}] */
export function normalizePowerSystems(raw) {
  if (!Array.isArray(raw)) return []
  if (!raw.length) return []

  if (looksLikeFlatPowerLevelList(raw)) {
    const levels = raw
      .filter((x) => x && typeof x === 'object')
      .map(normalizePowerLevelRow)
      .filter((row) => Object.values(row).some((v) => String(v || '').trim()))
    const first = raw[0] && typeof raw[0] === 'object' ? raw[0] : {}
    const systemName = raw.map((x) => String(x?.体系名称 || '').trim()).find(Boolean) || '修炼境界体系'
    return [{
      名称: systemName,
      来源: String(first.来源 || '').trim(),
      等级列表: levels,
      通用限制: String(first.通用限制 || first.限制 || first.特点 || '').trim(),
    }]
  }

  return raw.map((item) => {
    if (!item || typeof item !== 'object') return item
    if (isFlatPowerLevelRow(item)) {
      const row = normalizePowerLevelRow(item)
      return {
        名称: String(item.体系名称 || '').trim(),
        来源: String(item.来源 || '').trim(),
        等级列表: Object.values(row).some((v) => String(v || '').trim()) ? [row] : [],
        通用限制: String(item.通用限制 || item.限制 || item.特点 || '').trim(),
      }
    }
    const levels = Array.isArray(item.等级列表)
      ? item.等级列表.map((lv) => (typeof lv === 'string'
        ? { 等级名: lv.trim(), 核心能力: '', 进阶条件: '', 跨级战斗: '' }
        : normalizePowerLevelRow(lv)))
      : []
    return {
      名称: String(item.名称 || item.体系名称 || item.名字 || '').trim(),
      来源: String(item.来源 || '').trim(),
      等级列表: levels,
      通用限制: String(item.通用限制 || item.限制 || item.特点 || '').trim(),
    }
  })
}

/** 仅做顶层别名收拢，不填充缺失子字段默认值 */
export function coalesceOutlinePatchAliases(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch
  const out = { ...patch }
  const hasInfoSub = out.小说信息 && typeof out.小说信息 === 'object'
  const hasInfoTop = srcHasAny(out, ['书名', 'title', '名称', '类型', 'genre', '题材', '分类', '主题', 'theme', '核心主题', '总章节数', '章节数', 'chapters', '总章数'])
  if (!hasInfoSub && hasInfoTop) {
    const info = normalizeNovelInfoPartial(out)
    if (Object.keys(info).length) out.小说信息 = info
    ;['书名', 'title', '名称', '类型', 'genre', '题材', '分类', '主题', 'theme', '核心主题', '总章节数', '章节数', 'chapters', '总章数'].forEach((k) => {
      delete out[k]
    })
  }
  if (out.系统设置 && !out.金手指设置) {
    out.金手指设置 = out.系统设置
    delete out.系统设置
  }
  if (Array.isArray(out.力量体系) && out.力量体系.length) {
    out.力量体系 = normalizePowerSystems(out.力量体系)
  }
  return out
}

/** 将 AI patch 顶层漂移字段收拢为标准 outline 结构 */
export function normalizeOutlinePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch
  const out = { ...patch }
  const hasInfoSub = out.小说信息 && typeof out.小说信息 === 'object'
  const hasInfoTop = out.书名 || out.类型 || out.主题 || out.总章节数 || out.章节数
  if (!hasInfoSub && hasInfoTop) {
    out.小说信息 = normalizeNovelInfo({
      书名: out.书名,
      类型: out.类型,
      主题: out.主题,
      总章节数: out.总章节数 ?? out.章节数,
    })
    delete out.书名
    delete out.类型
    delete out.主题
    delete out.总章节数
    delete out.章节数
  } else if (hasInfoSub) {
    out.小说信息 = normalizeNovelInfo(out.小说信息)
  }
  if (out.核心人物) out.核心人物 = normalizeCoreCharacters(out.核心人物)
  if (out.感情线) out.感情线 = normalizeRomanceData(out.感情线)
  if (out.金手指设置 && typeof out.金手指设置 === 'object') {
    const c = out.金手指设置
    out.金手指设置 = {
      名称: String(c.名称 || c.类型 || c.name || '').trim(),
      作用: String(c.作用 || c.触发与交互 || c.effect || '').trim(),
      使用限制: c.使用限制 ?? c.硬限制 ?? c.limit ?? '',
    }
  }
  return out
}

export function isBlockKey(key) {
  return Boolean(getBlockById(key))
}

export function extractSectionContent(outline, sectionKey) {
  const o = outline || {}
  const blockId = normalizeBlockId(sectionKey)
  if (blockId === 'basic') {
    return {
      小说信息: normalizeNovelInfo(o.小说信息 || {}),
      叙事骨架: deepClone(o.叙事骨架 || {}),
      全书故事: String(o.全书故事 || ''),
      完美结局画面: String(o.完美结局画面 || ''),
      世界背景: deepClone(typeof o.世界背景 === 'object' ? o.世界背景 : { 描述: String(o.世界背景 || '') }),
    }
  }
  if (blockId === 'characters' && sectionKey === 'characters') {
    return {
      核心人物: normalizeCoreCharacters(o.核心人物 || {}),
      感情线: normalizeRomanceData(o.感情线 || {}),
    }
  }
  switch (sectionKey) {
    case 'info':
      return normalizeNovelInfo(o.小说信息 || {})
    case 'skeleton':
      return deepClone(o.叙事骨架 || {})
    case 'story':
      return { text: String(o.全书故事 || '') }
    case 'ending':
      return { text: String(o.完美结局画面 || '') }
    case 'world':
      return deepClone(typeof o.世界背景 === 'object' ? o.世界背景 : { 描述: String(o.世界背景 || '') })
    case 'cheat':
      return deepClone(o.金手指设置 || o.系统设置 || {})
    case 'power':
      return deepClone(o.力量体系 || [])
    case 'characters':
      return normalizeCoreCharacters(o.核心人物 || {})
    case 'romance':
      return normalizeRomanceData(o.感情线 || {})
    case 'volumes':
      return deepClone(o.卷结构 || {})
    default:
      return {}
  }
}

export const OUTLINE_SECTION_PATCH_KEYS = {
  ...OUTLINE_BLOCK_PATCH_KEYS,
  info: ['小说信息'],
  skeleton: ['叙事骨架'],
  story: ['全书故事'],
  ending: ['完美结局画面'],
  world: ['世界背景'],
  romance: ['感情线'],
}

/** @deprecated 请使用 OutlineSectionStructuredPreview */
export function formatSectionPreview(outline, sectionKey) {
  const data = extractSectionContent(outline, sectionKey)
  if (sectionKey === 'story' || sectionKey === 'ending') return data.text || '（尚未填写）'
  const keys = Object.keys(data || {})
  if (!keys.length) return '（尚未填写）'
  return keys.map((k) => `${k}：${Array.isArray(data[k]) ? data[k].join('、') : String(data[k] ?? '')}`).join('\n')
}

function tryParseJsonObject(text) {
  const raw = String(text || '').trim()
  if (!raw) return null
  const fenced = raw.match(/```json\s*([\s\S]*?)\s*```/i)
  const candidate = fenced ? fenced[1].trim() : raw
  try {
    return JSON.parse(candidate)
  } catch {
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try { return JSON.parse(candidate.slice(start, end + 1)) } catch { /* noop */ }
    }
  }
  return null
}

const PATCH_PARTIAL_NORMALIZERS = {
  小说信息: normalizeNovelInfoPartial,
  叙事骨架: normalizeSkeletonPartial,
  世界背景: normalizeWorldBackgroundPartial,
  金手指设置: normalizeCheatPartial,
  核心人物: normalizeCoreCharactersPartial,
  感情线: normalizeRomanceDataPartial,
  卷结构: normalizeVolumesPartial,
}

function slicePatchValue(key, value) {
  if (value === undefined) return undefined
  const normalizer = PATCH_PARTIAL_NORMALIZERS[key]
  if (normalizer) {
    const partial = normalizer(value)
    return Object.keys(partial).length ? partial : undefined
  }
  if (key === '全书故事' || key === '完美结局画面') {
    const text = String(value || '').trim()
    return text || undefined
  }
  if (key === '力量体系') {
    return Array.isArray(value) && value.length ? value : undefined
  }
  return value
}

/** 从 AI 流式输出中尝试提取 outline patch（全量规范化，用于导入等场景） */
export function tryExtractPatchFromStream(streamText) {
  const parsed = tryParseJsonObject(streamText)
  if (!parsed || typeof parsed !== 'object') return null
  const msg = parsed.message && typeof parsed.message === 'object' ? parsed.message : parsed
  const outline = msg?.outline || parsed.outline || parsed.patch
  return outline && typeof outline === 'object' ? normalizeOutlinePatch(outline) : null
}

/** 从 AI 流式输出提取可安全写回的增量 patch */
export function tryExtractMaintainPatchFromStream(streamText, sectionKey, opts = {}) {
  const parsed = tryParseJsonObject(streamText)
  if (!parsed || typeof parsed !== 'object') return null
  const msg = parsed.message && typeof parsed.message === 'object' ? parsed.message : parsed
  const outline = msg?.outline || parsed.outline || parsed.patch
  return outline && typeof outline === 'object' ? buildSectionMaintainPatch(outline, sectionKey, opts) : null
}

/** 将 patch 转为当前区块可预览 / 可写回的增量切片 */
export function patchToSectionOutline(patch, sectionKey) {
  const keys = OUTLINE_SECTION_PATCH_KEYS[sectionKey]
    || OUTLINE_BLOCK_PATCH_KEYS[normalizeBlockId(sectionKey)]
    || []
  if (!patch || typeof patch !== 'object' || !keys.length) return null
  const slice = {}
  keys.forEach((k) => {
    const sliced = slicePatchValue(k, patch[k])
    if (sliced !== undefined) slice[k] = sliced
  })
  return Object.keys(slice).length ? slice : null
}

/** 区块 AI 维护专用：别名收拢 + 增量切片，避免空默认值覆盖已有字段 */
export function buildSectionMaintainPatch(rawPatch, sectionKey, opts = {}) {
  if (!rawPatch || typeof rawPatch !== 'object') return null
  const expanded = applyCharacterBlockPruneIntent(rawPatch, sectionKey, opts)
  return patchToSectionOutline(coalesceOutlinePatchAliases(expanded), sectionKey)
}

export function extractSectionPatchFromStream(streamText, sectionKey, opts = {}) {
  return tryExtractMaintainPatchFromStream(streamText, sectionKey, opts)
}

/** 将完整 patch 收敛为当前区块允许写入的顶层键（增量安全） */
export function filterPatchForSection(patch, sectionKey) {
  if (!patch || typeof patch !== 'object') return null
  return buildSectionMaintainPatch(patch, sectionKey)
}

export function buildSectionPatch(sectionKey, form) {
  switch (sectionKey) {
    case 'info':
      return { 小说信息: form }
    case 'skeleton':
      return { 叙事骨架: form }
    case 'story':
      return { 全书故事: String(form?.text || '').trim() }
    case 'ending':
      return { 完美结局画面: String(form?.text || '').trim() }
    case 'world':
      return { 世界背景: form }
    case 'cheat':
      return { 金手指设置: form }
    case 'power':
      return { 力量体系: form }
    case 'characters':
      return { 核心人物: form }
    case 'romance':
      return { 感情线: form }
    case 'volumes':
      return { 卷结构: form }
    default:
      return {}
  }
}

export function buildSectionAiHint(sectionKey, userHint = '', preset = '') {
  const blockId = normalizeBlockId(sectionKey)
  const meta = SECTION_META[sectionKey] || SECTION_META[blockId] || { label: sectionKey }
  const fields = OUTLINE_SECTION_PATCH_KEYS[sectionKey]
    || OUTLINE_BLOCK_PATCH_KEYS[blockId]
    || []
  const schemaHints = []
  if (blockId === 'basic' || sectionKey === 'basic') {
    schemaHints.push(
      '小说信息 子字段：书名、类型、主题、总章节数（正整数）。',
      '叙事骨架 子字段：结构模型、读者欲望入口（字符串或数组）、选型依据。',
      '全书故事、完美结局画面：各为一段完整文字。',
      '世界背景 子字段：世界运行规则、核心矛盾来源、硬限制与代价、认知层级。',
    )
  }
  if (sectionKey === 'info') {
    schemaHints.push('小说信息 子字段：书名、类型、主题、总章节数（正整数）。')
  }
  if (sectionKey === 'skeleton') {
    schemaHints.push('叙事骨架 子字段：结构模型、读者欲望入口、选型依据。')
  }
  if (sectionKey === 'world') {
    schemaHints.push('世界背景 子字段：世界运行规则、核心矛盾来源、硬限制与代价、认知层级。')
  }
  if (sectionKey === 'cheat') {
    schemaHints.push('金手指设置 子字段：名称、作用、使用限制（含代价）。')
  }
  if (blockId === 'power' || sectionKey === 'power') {
    schemaHints.push(
      '力量体系 为数组，通常 1 个体系对象；每项顶层字段：名称（体系名）、来源、通用限制、等级列表。',
      '等级列表 为数组；每项字段必须是：等级名、核心能力、进阶条件、跨级战斗。',
      '禁止把每个境界拆成顶层数组项；禁止用 能力/进阶方式/跨级 代替 核心能力/进阶条件/跨级战斗。',
    )
  }
  if (blockId === 'characters' || sectionKey === 'characters' || sectionKey === 'romance') {
    schemaHints.push(
      '核心人物.主角 字段：姓名、功能标签（数组）、初始状态、设定终态、核心能力、动机、性格、等级路线。',
      '核心人物.核心配角 必须为数组（键名必须是「核心配角」，不要用「配角」）；每项含：姓名、功能标签（数组）、与主角关系、基础设定。',
      '感情线 字段：类型、主要感情对象（数组，含姓名、与主角关系发展）。',
    )
  }
  if (blockId === 'volumes' || sectionKey === 'volumes') {
    schemaHints.push(
      '卷结构 为对象；每卷键名如「卷一」「卷1」；每卷必须含：对应章节、主欲望层、本卷故事、主角等级变化、主角处境变化、卷末期待位。',
      '至少 3 卷；相邻卷主欲望层须不同；对应章节区间须与总章节数一致。',
      '对应章节 须写标准格式，如「第1-100章」或「第36章」；勿用裸数字「1-100」或「第1章-第10章」等非标准写法。',
    )
  }
  const parts = [
    `请只维护【${meta.label}】区块。`,
    fields.length ? `允许写入的顶层字段：${fields.join('、')}。` : '',
    ...schemaHints,
    '可阅读完整大纲草案理解上下文，但输出只能是上述字段的 patch。',
    preset ? `方向参考：${preset}` : '',
    userHint.trim() ? `用户要求：${userHint.trim()}` : '',
    '只输出用户要求修改的字段；未修改的子字段不要出现在 JSON 中。',
    '禁止输出空字符串、0、空数组作为占位（用户要求删除数组内容时除外，须显式输出 "核心配角": [] 或 "主要感情对象": []）。',
    '禁止输出其它顶层键。',
    '若用户要求「只保留主角/删除全部配角/精简人物」，必须输出 "核心配角": []，并将感情线设为 { "类型": "无", "主要感情对象": [] }。',
    '若用户要求「添加/新增/加一个」配角或反派，可只在 "核心配角" 中输出新增条目；系统会按姓名与既有配角合并，不会覆盖未提及角色。',
    '若用户要求删除某一个配角（如「删除雪瑶」），可只输出保留后的完整列表，或在说明中点名删除对象。',
    '若用户明确要求「补全/初始化/重写整块」，才输出该块全部子字段。',
    '若用户有修改意图但未给出具体目标值（如只说「改书名」），请结合大纲草案自行推断合理新值，直接 type:work 写回 patch，禁止 chating 追问。',
  ]
  return parts.filter(Boolean).join('\n')
}

export function getDefaultManualForm(sectionKey, outline) {
  const content = extractSectionContent(outline, sectionKey)
  if (sectionKey === 'info') {
    return {
      书名: content.书名 || '',
      类型: content.类型 || '',
      主题: content.主题 || '',
      总章节数: content.总章节数 || '',
    }
  }
  if (sectionKey === 'skeleton') {
    return {
      结构模型: content.结构模型 || '',
      读者欲望入口: Array.isArray(content.读者欲望入口) ? content.读者欲望入口.join('、') : String(content.读者欲望入口 || ''),
      选型依据: content.选型依据 || '',
    }
  }
  if (sectionKey === 'story' || sectionKey === 'ending') {
    return { text: content.text || '' }
  }
  if (sectionKey === 'world') {
    return {
      世界运行规则: content.世界运行规则 || '',
      核心矛盾来源: content.核心矛盾来源 || '',
      硬限制与代价: content.硬限制与代价 || '',
      认知层级: content.认知层级 || '',
    }
  }
  if (sectionKey === 'cheat') {
    return {
      名称: content.名称 || content.类型 || '',
      作用: content.作用 || content.触发与交互 || '',
      使用限制: Array.isArray(content.使用限制) ? content.使用限制.join('；') : String(content.使用限制 || content.硬限制 || ''),
    }
  }
  return content
}

export function manualFormToPatch(sectionKey, form) {
  if (sectionKey === 'info') {
    return buildSectionPatch('info', {
      书名: form.书名,
      类型: form.类型,
      主题: form.主题,
      总章节数: form.总章节数,
    })
  }
  if (sectionKey === 'skeleton') {
    const desire = String(form.读者欲望入口 || '').split(/[、,，]/).map((s) => s.trim()).filter(Boolean)
    return buildSectionPatch('skeleton', {
      结构模型: form.结构模型,
      读者欲望入口: desire.length <= 1 ? (desire[0] || form.读者欲望入口) : desire,
      选型依据: form.选型依据,
    })
  }
  if (sectionKey === 'story' || sectionKey === 'ending') {
    return buildSectionPatch(sectionKey, { text: form.text })
  }
  if (sectionKey === 'world') {
    return buildSectionPatch('world', {
      世界运行规则: form.世界运行规则,
      核心矛盾来源: form.核心矛盾来源,
      硬限制与代价: form.硬限制与代价,
      认知层级: form.认知层级,
    })
  }
  if (sectionKey === 'cheat') {
    return buildSectionPatch('cheat', {
      名称: form.名称,
      作用: form.作用,
      使用限制: form.使用限制,
    })
  }
  return {}
}
