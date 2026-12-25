/**
 * 官方目录分层（不过滤展示，仅用于分组标签与文档）
 * 模板以 config/workflow_templates/manifest.json 为准；
 * 组件以 config/workflow_assets/manifest.json 为准。
 */

/** 基础连载 / 题材向 */
export const FOUNDATION_TEMPLATE_IDS = [
  'preset_standard',
  'preset_human_final',
  'preset_deai_rate',
]

/** 创意增强流：分镜 / 角色 / 爽点 / 悬念钩子 */
export const CREATIVE_TEMPLATE_IDS = [
  'preset_style_transfer',
  'preset_screenplay_adaptation',
  'preset_audio_drama_adaptation',
  'preset_ensemble_conflict',
]

export const OFFICIAL_TEMPLATE_IDS = [
  ...FOUNDATION_TEMPLATE_IDS,
  ...CREATIVE_TEMPLATE_IDS,
]

export function getTemplateTier(id) {
  const tid = String(id || '').trim()
  if (CREATIVE_TEMPLATE_IDS.includes(tid)) return 'creative'
  if (FOUNDATION_TEMPLATE_IDS.includes(tid)) return 'foundation'
  return 'other'
}

export function isCreativeTemplate(id) {
  return getTemplateTier(id) === 'creative'
}
