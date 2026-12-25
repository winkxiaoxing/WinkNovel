/** 创作模板双层分类元数据（题材 × 功能属性） */

export const TEMPLATE_GENRES = [
  { id: 'all', label: '全部题材' },
  { id: 'general', label: '通用' },
  { id: 'xuanhuan', label: '玄幻' },
  { id: 'urban', label: '都市' },
  { id: 'suspense', label: '悬疑' },
]

export const TEMPLATE_FUNCTIONS = [
  { id: 'all', label: '全部功能' },
  { id: 'plan', label: '剧情规划' },
  { id: 'write', label: '正文写作' },
  { id: 'refine', label: '润色打磨' },
  { id: 'logic', label: '逻辑检验' },
  { id: 'state', label: '状态更新' },
  { id: 'control', label: '流程控制' },
  { id: 'manual', label: '人工确认' },
]

export const TEMPLATE_META = {
  preset_standard: { genre: 'general', functions: ['logic', 'refine', 'write'] },
  preset_human_final: { genre: 'general', functions: ['refine', 'write'] },
  preset_deai_rate: { genre: 'general', functions: ['refine', 'write'] },
  preset_style_transfer: { genre: 'general', functions: ['write', 'refine'] },
  preset_screenplay_adaptation: { genre: 'general', functions: ['write', 'refine'] },
  preset_audio_drama_adaptation: { genre: 'general', functions: ['write', 'refine'] },
  preset_ensemble_conflict: { genre: 'general', functions: ['plan', 'write', 'logic', 'refine'] },
}

export function getTemplateMeta(templateId) {
  return TEMPLATE_META[templateId] || { genre: 'general', functions: ['write'] }
}

export function filterTemplatesByMeta(templates, genre, fn) {
  return (templates || []).filter((t) => {
    const meta = getTemplateMeta(t.id)
    if (genre !== 'all' && meta.genre !== genre) return false
    if (fn !== 'all' && !(meta.functions || []).includes(fn)) return false
    return true
  })
}
