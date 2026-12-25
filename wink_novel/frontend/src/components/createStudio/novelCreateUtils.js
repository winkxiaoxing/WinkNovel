import { confirmAndCreate, formatApiErrorMessage } from '../../api'
import { normalizePowerSystems } from './outlineSectionUtils'

export { formatApiErrorMessage }

export const EMPTY_OUTLINE = {
  小说信息: { 书名: '', 类型: '', 主题: '', 总章节数: 0 },
  叙事骨架: { 结构模型: '', 读者欲望入口: [], 选型依据: '' },
  全书故事: '',
  完美结局画面: '',
  世界背景: {
    世界运行规则: '',
    核心矛盾来源: '',
    硬限制与代价: '',
    认知层级: '',
  },
  金手指设置: { 名称: '', 作用: '', 使用限制: '' },
  力量体系: [],
  核心人物: { 主角: {}, 核心配角: [] },
  感情线: { 类型: '无', 主要感情对象: [] },
  卷结构: {},
}

function cloneOutlineTemplate() {
  try {
    return JSON.parse(JSON.stringify(EMPTY_OUTLINE))
  } catch {
    return { ...EMPTY_OUTLINE }
  }
}

/** 将后端/草稿中的大纲规范为可展示、可编辑的结构化对象 */
export function normalizeNovelOutline(raw, { novelName = '' } = {}) {
  let src = raw
  if (typeof src === 'string') {
    const trimmed = src.trim()
    if (!trimmed) src = null
    else {
      try {
        src = JSON.parse(trimmed)
      } catch {
        src = null
      }
    }
  }
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    src = {}
  }

  const merged = cloneOutlineTemplate()
  Object.assign(merged, src)

  if (src.小说信息 && typeof src.小说信息 === 'object' && !Array.isArray(src.小说信息)) {
    merged.小说信息 = { ...merged.小说信息, ...src.小说信息 }
  }
  if (src.叙事骨架 && typeof src.叙事骨架 === 'object' && !Array.isArray(src.叙事骨架)) {
    merged.叙事骨架 = { ...merged.叙事骨架, ...src.叙事骨架 }
  }
  if (src.世界背景 && typeof src.世界背景 === 'object' && !Array.isArray(src.世界背景)) {
    merged.世界背景 = { ...merged.世界背景, ...src.世界背景 }
  }
  const cheat = src.金手指设置 || src.系统设置
  if (cheat && typeof cheat === 'object' && !Array.isArray(cheat)) {
    merged.金手指设置 = { ...merged.金手指设置, ...cheat }
  }
  if (src.感情线 && typeof src.感情线 === 'object' && !Array.isArray(src.感情线)) {
    merged.感情线 = { ...merged.感情线, ...src.感情线 }
  }

  merged.力量体系 = Array.isArray(src.力量体系) ? normalizePowerSystems(src.力量体系) : []
  if (src.核心人物 && typeof src.核心人物 === 'object' && !Array.isArray(src.核心人物)) {
    const chars = src.核心人物
    merged.核心人物 = {
      主角: (chars.主角 && typeof chars.主角 === 'object' && !Array.isArray(chars.主角)) ? chars.主角 : {},
      核心配角: Array.isArray(chars.核心配角) ? chars.核心配角 : [],
    }
  } else {
    merged.核心人物 = { 主角: {}, 核心配角: [] }
  }
  merged.卷结构 = (src.卷结构 && typeof src.卷结构 === 'object' && !Array.isArray(src.卷结构))
    ? src.卷结构
    : {}

  const bookTitle = sanitizeNovelName(novelName)
  if (bookTitle && !String(merged.小说信息?.书名 || '').trim()) {
    merged.小说信息 = { ...merged.小说信息, 书名: bookTitle }
  }

  return merged
}

/** 递归判断大纲字段是否已有实质内容（空模板占位不算完成） */
export function hasMeaningfulOutlineValue(value) {
  if (value === null || value === undefined) return false
  if (typeof value === 'string') return value.trim() !== ''
  if (typeof value === 'number') return value !== 0
  if (Array.isArray(value)) {
    return value.length > 0 && value.some((item) => hasMeaningfulOutlineValue(item))
  }
  if (typeof value === 'object') {
    return Object.values(value).some((item) => hasMeaningfulOutlineValue(item))
  }
  return Boolean(value)
}

export function hasRomanceOutlineContent(romance) {
  if (!romance || typeof romance !== 'object') return false
  const targets = Array.isArray(romance.主要感情对象) ? romance.主要感情对象 : []
  if (targets.some((t) => hasMeaningfulOutlineValue(t))) return true
  const type = String(romance.类型 || '').trim()
  return type !== '' && type !== '无'
}

export function sanitizeNovelName(name, fallback = '') {
  const cleaned = String(name || fallback || '')
    .replace(/[《》]/g, '')
    .trim()
  return cleaned
}

export function resolveNovelName(outline, fallback = '') {
  const fromOutline = outline?.小说信息?.书名 || outline?.书名 || ''
  return sanitizeNovelName(fromOutline, fallback) || ''
}

export function computeOutlineCompleteness(outline) {
  const o = outline || EMPTY_OUTLINE
  const sk = o?.叙事骨架 || {}
  const desire = sk.读者欲望入口
  const hasDesire = Array.isArray(desire)
    ? desire.some((x) => String(x || '').trim())
    : String(desire || '').trim() !== ''
  const volumes = o?.卷结构 && typeof o.卷结构 === 'object' ? o.卷结构 : {}
  const checks = [
    { key: '书名', ok: hasMeaningfulOutlineValue(o?.小说信息?.书名) },
    { key: '全书故事', ok: hasMeaningfulOutlineValue(o?.全书故事) },
    { key: '叙事骨架', ok: hasMeaningfulOutlineValue(sk?.结构模型) && hasDesire },
    { key: '世界背景', ok: hasMeaningfulOutlineValue(o?.世界背景) },
    { key: '核心人物', ok: hasMeaningfulOutlineValue(o?.核心人物) },
    {
      key: '卷结构',
      ok: Object.keys(volumes).length >= 1
        && Object.values(volumes).some((vol) => hasMeaningfulOutlineValue(vol)),
    },
  ]
  const done = checks.filter((c) => c.ok).length
  const ratio = checks.length ? Math.round((done / checks.length) * 100) : 0
  const missing = checks.filter((c) => !c.ok).map((c) => c.key)
  return {
    ratio,
    done,
    total: checks.length,
    missing,
    meta: missing.length
      ? `还可补：${missing.slice(0, 3).join('、')}${missing.length > 3 ? '…' : ''}`
      : '大纲核心块已齐，可正式开写',
  }
}

export function isOutlineWritingReady(outline) {
  const { ratio, missing } = computeOutlineCompleteness(outline)
  if (ratio < 50) return false
  const blockers = new Set(['全书故事', '卷结构', '叙事骨架'])
  return !missing.some((m) => blockers.has(m))
}

export async function createNovelWorkspace({
  novelName,
  outline,
  answers = {},
  conversations = {},
  tmpDir = '',
  mode = 'auto',
}) {
  const name = sanitizeNovelName(novelName)
  if (!name) {
    throw new Error('请先填写书名（必填）')
  }
  const payload = {
    novel_name: name,
    outline: normalizeNovelOutline(outline, { novelName: name }),
    answers: answers || {},
    conversations: conversations || {},
    tmp_dir: tmpDir || '',
  }
  if (mode === 'draft') payload.initial_status = 'created'
  else if (mode === 'ready') payload.initial_status = 'outline_done'
  await confirmAndCreate(payload)
  return name
}
