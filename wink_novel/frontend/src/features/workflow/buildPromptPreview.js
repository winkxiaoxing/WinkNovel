/** 只读 Prompt 预览 — 展示 Agent 节点生效的 system / user 组装结构 */

import { getInjectionSchemaForNodeType } from './agentInjectionSchema'
import { nodeMeta } from './nodeRegistry'
import { readCreativePrompt, readPromptSections, splitCreativePromptText } from './workflowAssetConfig'
import { INPUT_PORT_META, resolvePromptContent } from './workflowPromptCatalog'
import { getGlobalVariableLabel } from './workflowGlobalVariables'

const FIXED_SYSTEM_NOTE = 'system1 由节点选择的全局变量动态组装；system2 会把真实连线内容注入下方输入 Prompt。'

function presetItemFromConfig(config) {
  if (!config?.prompt_preset_id) return null
  return {
    id: config.prompt_preset_id,
    kind: config.prompt_preset_kind || 'writer',
    label: config.prompt_preset_label || config.prompt_preset_id,
    projectId: config.prompt_preset_project_id,
    fileKey: config.prompt_preset_file_key,
    assetId: config.prompt_preset_asset_id,
    isOfficial: String(config.prompt_preset_id).startsWith('official:'),
  }
}

function buildInjectionSummary(nodeType, config) {
  const contextFields = Array.isArray(config?.context_fields) ? config.context_fields : []
  if (contextFields.length) {
    return contextFields
      .filter(Boolean)
      .map((key) => `· ${getGlobalVariableLabel(String(key))}`)
      .join('\n')
  }
  const schema = getInjectionSchemaForNodeType(nodeType)
  if (!schema?.fields?.length) return ''
  const lines = schema.fields
    .filter((f) => config[`inj_enabled_${f.key}`] !== false)
    .map((f) => {
      const count = config[`inj_${f.key}`] ?? f.defaultCount
      const suffix = f.hasCount && count != null ? ` × ${count}${f.countLabel || ''}` : ''
      return `· ${f.label}${suffix}`
    })
  return lines.length ? lines.join('\n') : '（未启用注入字段）'
}

function buildInputSummary(meta) {
  if (!meta.inputs?.length) return ''
  return meta.inputs
    .map((inp) => `· ${INPUT_PORT_META[inp]?.label || inp}`)
    .join('\n')
}

/**
 * @param {string} nodeType
 * @param {object} config
 * @returns {Promise<{ system: string, user: string, sources: string[], loading?: boolean }>}
 */
export async function buildPromptPreview(nodeType, config = {}) {
  const meta = nodeMeta(nodeType) || {}
  const sources = []
  let creative = readCreativePrompt(config)
  let sections = readPromptSections(config)

  const presetItem = presetItemFromConfig(config)
  if (presetItem && !creative) {
    try {
      const resolved = await resolvePromptContent(presetItem)
      creative = resolved?.creative || ''
      sections = splitCreativePromptText(creative)
      if (creative) sources.push(config.prompt_preset_label || '模板库')
    } catch {
      sources.push('模板加载失败')
    }
  } else if (creative) {
    sources.push(config.prompt_preset_label ? `模板 · ${config.prompt_preset_label}` : '自定义创作指令')
  }

  const systemParts = [FIXED_SYSTEM_NOTE, '', '--- system1 · 小说全局上下文 ---']
  const injection = buildInjectionSummary(nodeType, config)
  systemParts.push(injection || '（运行时按 context_fields 注入）')
  if (sections.input) {
    systemParts.push('', '--- system2 · 输入 Prompt（运行时替换 {{inputs.*}}）---', `# 输入说明\n${sections.input}`)
  } else {
    systemParts.push('', '--- system2 · 输入 Prompt ---', '（未填写输入说明；运行时仍会补入真实连线内容）')
  }

  const userParts = ['--- user · 执行逻辑 + 输出说明 ---']
  if (sections.exec) userParts.push('', `# 执行逻辑\n${sections.exec}`)
  if (sections.output) userParts.push('', `# 输出说明\n${sections.output}`)
  if (!sections.exec && !sections.output) userParts.push('', '（未配置；运行时使用安全兜底任务与输出要求）')
  userParts.push('', '真实入线只注入 system2，不会复制到 user。')
  const inputs = buildInputSummary(meta)
  if (inputs) {
    systemParts.push('', '可连接输入端口：', inputs)
  }

  return {
    system: systemParts.join('\n'),
    user: userParts.join('\n'),
    sources,
  }
}
