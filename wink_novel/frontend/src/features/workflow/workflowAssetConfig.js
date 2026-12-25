import { inferAssetRootGroup, getAssetRootGroup } from './workflowAssetRootGroups'
import { NODE_TYPES } from './nodeRegistry'

export const PROMPT_SECTION_KEYS = {
  input: 'prompt_input_desc',
  exec: 'prompt_exec_strategy',
  output: 'prompt_output_desc',
}

export const PROMPT_SECTION_META = [
  {
    key: PROMPT_SECTION_KEYS.input,
    field: 'input',
    label: '输入说明 · system',
    header: '# 输入说明',
    legacyHeaders: ['【输入说明】'],
    placeholder: '作为第二条 system 消息；点击下方变量，将真实入线内容注入指定位置',
  },
  {
    key: PROMPT_SECTION_KEYS.exec,
    field: 'exec',
    label: '执行逻辑 · user',
    header: '# 执行逻辑',
    legacyHeaders: ['【执行策略】', '【执行逻辑】', '# 执行策略'],
    placeholder: '与输出说明合并为 user 消息；填写任务步骤、判断规则、风格与节奏要求',
  },
  {
    key: PROMPT_SECTION_KEYS.output,
    field: 'output',
    label: '输出说明 · user',
    header: '# 输出说明',
    legacyHeaders: ['【输出说明】'],
    placeholder: '与执行逻辑合并为 user 消息；明确产物格式、必含字段、长度与禁止项',
  },
]

const EMPTY_SECTIONS = { input: '', exec: '', output: '' }

function readLegacyCreativePrompt(cfg) {
  const direct = String(cfg.creative_prompt || '')
  if (direct) return direct
  const sp = String(cfg.system_prompt || '')
  const up = String(cfg.user_prompt || '')
  return [sp, up].filter(Boolean).join('\n\n')
}

function normalizeSectionBody(text) {
  return String(text || '').replace(/^\n+/, '').replace(/\n+$/, '')
}

function headerVariants(item) {
  const variants = new Set([item.header, ...(item.legacyHeaders || [])])
  return [...variants]
}

function findSectionMarkers(raw) {
  const found = []
  for (const item of PROMPT_SECTION_META) {
    for (const header of headerVariants(item)) {
      let from = 0
      while (from < raw.length) {
        const idx = raw.indexOf(header, from)
        if (idx < 0) break
        const atLineStart = idx === 0 || raw[idx - 1] === '\n'
        if (atLineStart) {
          found.push({
            field: item.field,
            header,
            index: idx,
            length: header.length,
          })
          break
        }
        from = idx + header.length
      }
    }
  }

  const earliestByField = {}
  found
    .sort((a, b) => a.index - b.index)
    .forEach((marker) => {
      if (!earliestByField[marker.field]) earliestByField[marker.field] = marker
    })

  return PROMPT_SECTION_META
    .map((item) => earliestByField[item.field])
    .filter(Boolean)
}

/** 从 prompt 文本拆分为三段（兼容 # 与 【】标题） */
export function splitCreativePromptText(text) {
  const raw = String(text || '')
  if (!raw.trim()) return { ...EMPTY_SECTIONS }

  const markers = findSectionMarkers(raw)
  if (!markers.length) {
    return { input: '', exec: raw, output: '' }
  }

  const sections = { ...EMPTY_SECTIONS }
  markers.forEach((marker, idx) => {
    const start = marker.index + marker.length
    const end = idx + 1 < markers.length ? markers[idx + 1].index : raw.length
    sections[marker.field] = normalizeSectionBody(raw.slice(start, end))
  })
  return sections
}

export function hasStructuredPromptSections(config) {
  const cfg = config && typeof config === 'object' ? config : {}
  return PROMPT_SECTION_META.some(({ key }) => Object.prototype.hasOwnProperty.call(cfg, key))
}

/** 读取三段式 prompt 编辑区 */
export function readPromptSections(config) {
  const cfg = config && typeof config === 'object' ? config : {}
  if (hasStructuredPromptSections(cfg)) {
    return {
      input: String(cfg[PROMPT_SECTION_KEYS.input] || ''),
      exec: String(cfg[PROMPT_SECTION_KEYS.exec] || ''),
      output: String(cfg[PROMPT_SECTION_KEYS.output] || ''),
    }
  }
  return splitCreativePromptText(readLegacyCreativePrompt(cfg))
}

/** 放大编辑：固定三段标题的整篇文档（标题不可删） */
export function composeExpandedPromptDocument(sections) {
  return PROMPT_SECTION_META
    .map((item) => {
      const body = String(sections?.[item.field] || '')
      return body ? `${item.header}\n${body}` : `${item.header}\n`
    })
    .join('\n\n')
}

/** 解析放大编辑文档 → 三段正文 */
export function parseExpandedPromptDocument(text) {
  return splitCreativePromptText(text)
}

/** 编辑过程中强制保留三段固定标题 */
export function sanitizeExpandedPromptDocument(text) {
  return composeExpandedPromptDocument(parseExpandedPromptDocument(text))
}

/** 将三段合成为后端读取的 creative_prompt */
export function composeCreativePrompt(sections) {
  const parts = PROMPT_SECTION_META
    .map((item) => {
      const body = normalizeSectionBody(sections?.[item.field] || '')
      return body ? `${item.header}\n${body}` : ''
    })
    .filter(Boolean)
  return parts.join('\n\n')
}

/** 用户编辑任一段后，生成应写入节点 config 的完整补丁 */
export function buildPromptConfigPatch(sections) {
  const normalized = {
    input: String(sections?.input || ''),
    exec: String(sections?.exec || ''),
    output: String(sections?.output || ''),
  }
  return {
    [PROMPT_SECTION_KEYS.input]: normalized.input,
    [PROMPT_SECTION_KEYS.exec]: normalized.exec,
    [PROMPT_SECTION_KEYS.output]: normalized.output,
    creative_prompt: composeCreativePrompt(normalized),
    system_prompt: '',
    user_prompt: '',
  }
}

/** 从 config 读取用于保存、搜索与兼容预览的三段合并文本 */
export function readCreativePrompt(config) {
  const cfg = config && typeof config === 'object' ? config : {}
  if (hasStructuredPromptSections(cfg)) {
    return composeCreativePrompt(readPromptSections(cfg))
  }
  return readLegacyCreativePrompt(cfg).trim()
}

/** 规范化节点/资产配置：同步三段与 creative_prompt */
export function normalizeAssetConfig(config, rootGroup) {
  const cfg = { ...(config && typeof config === 'object' ? config : {}) }
  const sections = readPromptSections(cfg)
  const composed = composeCreativePrompt(sections)
  if (composed || hasStructuredPromptSections(cfg)) {
    cfg[PROMPT_SECTION_KEYS.input] = sections.input
    cfg[PROMPT_SECTION_KEYS.exec] = sections.exec
    cfg[PROMPT_SECTION_KEYS.output] = sections.output
    cfg.creative_prompt = composed
  } else {
    const legacy = readLegacyCreativePrompt(cfg).trim()
    if (legacy) cfg.creative_prompt = legacy
  }
  delete cfg.system_prompt
  delete cfg.user_prompt
  const group = getAssetRootGroup(rootGroup)
  // 旧 state_summary 根分组已映射到 transform；保留 config.variant 标记。
  if (group?.variant === 'summary' || rootGroup === 'state_summary') {
    cfg.variant = 'summary'
  }
  return cfg
}

/** 规范化完整资产对象（读取 API / 本地后） */
export function normalizeWorkflowAsset(raw) {
  if (!raw || typeof raw !== 'object') return null
  const rootGroup = inferAssetRootGroup(raw).id
  const group = getAssetRootGroup(rootGroup)
  const nodeType = String(raw.nodeType || group?.nodeType || 'transform_agent').trim()
  return {
    ...raw,
    rootGroup,
    nodeType,
    genre: String(raw.genre || 'general'),
    folderId: String(raw.folderId || ''),
    config: normalizeAssetConfig(raw.config, rootGroup),
  }
}

/** 构建保存 payload */
export function buildAssetSavePayload(asset) {
  const normalized = normalizeWorkflowAsset(asset)
  if (!normalized) throw new Error('无效资产')
  const meta = NODE_TYPES[normalized.nodeType] || {}
  return {
    id: normalized.id,
    name: String(normalized.name || '').trim() || `${meta.label || '资产'} 预设`,
    nodeType: normalized.nodeType,
    rootGroup: normalized.rootGroup,
    description: String(normalized.description || ''),
    genre: normalized.genre || 'general',
    folderId: normalized.folderId || '',
    config: {
      ...(meta.defaultConfig || {}),
      ...normalized.config,
    },
    favorite: !!normalized.favorite,
    revision: Number(normalized.revision || 0) || null,
    base_revision: normalized.id ? (Number(normalized.revision || 0) || null) : null,
  }
}

/** 将资产配置应用到工作流节点 config */
export function assetConfigToNodeConfig(asset) {
  const normalized = normalizeWorkflowAsset(asset)
  if (!normalized) return {}
  return { ...normalized.config }
}

/** 从节点 config 提取可保存为资产的字段 */
export function nodeConfigToAssetDraft(nodeType, config, rootGroup) {
  const group = getAssetRootGroup(rootGroup) || inferAssetRootGroup({ nodeType, config })
  return normalizeAssetConfig(config, group.id)
}
