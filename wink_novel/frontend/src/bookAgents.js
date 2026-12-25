/** 按书籍需单独配置的 Agent（与 AiConfig 一致） */
export const BOOK_AGENTS = [
  { key: 'VolumeOutlineAgent', label: '卷纲 Agent', group: 'plan', hint: '卷纲生成、卷级规划' },
  { key: 'BlockOutlineAgent', label: '块纲 / 剧情规划 Agent', group: 'plan', hint: '块纲、章节规划、规划 AI 对话' },
  { key: 'WriterAgent', label: '正文写作 Agent', group: 'write', hint: '章节正文生成、正文 AI 对话' },
  { key: 'LogicCheckAgent', label: '逻辑检查 Agent', group: 'post', hint: '章节逻辑检验' },
  { key: 'StateUpdateAgent', label: '状态更新 Agent', group: 'post', hint: '状态更新、状态追踪 AI、记忆 AI' },
  { key: 'RefineAgent', label: '润色 Agent', group: 'post', hint: '正文润色（须本书单独配置）' },
]

/** 工作台右侧 AI 对话按 tab 使用的 Agent */
export const WORKBENCH_SCOPE_AGENTS = {
  chapter: 'WriterAgent',
  plan: 'BlockOutlineAgent',
  state: 'StateUpdateAgent',
  memory: 'StateUpdateAgent',
}

export const AGENT_GROUPS = [
  { id: 'write', title: '正文创作', subtitle: '章节生成与正文 AI 助手' },
  { id: 'plan', title: '剧情规划', subtitle: '卷纲、块纲、章节规划与规划 AI 助手' },
  { id: 'post', title: '质检与维护', subtitle: '逻辑检查、状态更新、润色、状态/记忆 AI 助手' },
]

export function getWorkbenchScopeAgent(scope) {
  return WORKBENCH_SCOPE_AGENTS[scope] || 'WriterAgent'
}

export function getAgentReadiness(effectiveMap, agentKey, validModelIds = []) {
  const modelId = String(effectiveMap?.[agentKey] || '').trim()
  if (!modelId) return { ready: false, reason: 'missing' }
  const validSet = new Set((validModelIds || []).map((id) => String(id || '').trim()).filter(Boolean))
  if (validSet.size > 0 && !validSet.has(modelId)) return { ready: false, reason: 'invalid', modelId }
  return { ready: true, modelId }
}

/** 系统工作流 action → 候选 Agent（与后端 deepseek_router 回退一致） */
export const SYSTEM_ACTION_AGENT_CHAIN = {
  trace_review: ['TraceReviewAgent', 'StateUpdateAgent'],
  trace_patch_suggest: ['TracePatchSuggestAgent', 'TraceReviewAgent', 'StateUpdateAgent'],
  entity_enrich: ['EntityEnrichAgent', 'StateUpdateAgent'],
  state_update: ['StateUpdateAgent'],
}

const SYSTEM_ACTION_AGENT_LABEL = {
  TraceReviewAgent: '追踪审阅 Agent',
  TracePatchSuggestAgent: '追踪补录建议 Agent',
  EntityEnrichAgent: '实体补全分析 Agent',
  StateUpdateAgent: '状态更新 Agent',
}

export function getSystemActionAgentReadiness(action, effectiveMap, validModelIds = []) {
  const chain = SYSTEM_ACTION_AGENT_CHAIN[String(action || '')] || []
  for (const agentKey of chain) {
    const r = getAgentReadiness(effectiveMap, agentKey, validModelIds)
    if (r.ready) return { ...r, agentKey, action }
  }
  const primary = chain[0] || 'StateUpdateAgent'
  const fallback = getAgentReadiness(effectiveMap, primary, validModelIds)
  return { ...fallback, agentKey: primary, action }
}

export function formatSystemActionAgentError(readiness, _action) {
  const label = SYSTEM_ACTION_AGENT_LABEL[readiness?.agentKey] || readiness?.agentKey || '系统 Agent'
  if (readiness?.reason === 'invalid') {
    return `${label} 使用的全局 Agent 模型已失效，请在顶部「AI 配置」中重新选择有效模型。`
  }
  return `${label} 未配置可用模型。请在顶部「AI 配置」中填写 API Key，并为全局 Agent 选择模型。`
}

/** 与后端 llm_registry 别名补全一致 */
const AGENT_KEY_ALIASES = {
  writer: 'WriterAgent',
  block_outline: 'BlockOutlineAgent',
  volume_outline: 'VolumeOutlineAgent',
  quality_check: 'LogicCheckAgent',
  logic_check: 'LogicCheckAgent',
  state_update: 'StateUpdateAgent',
  refine: 'RefineAgent',
}

/** 仅保存在全局 generation_config.json 的 Agent key，不应写入单本书配置 */
const GLOBAL_ONLY_AGENT_KEYS = [
  'outline_draft_brainstorm',
  'outline_draft_deconstruct',
  'questionnaire_brainstorm',
  'OutlineAgent',
]

export function normalizeNovelAgentModels(raw = {}) {
  const amap = { ...(raw || {}) }
  Object.entries(AGENT_KEY_ALIASES).forEach(([legacyKey, canonicalKey]) => {
    const legacyValue = String(amap[legacyKey] || '').trim()
    const canonicalValue = String(amap[canonicalKey] || '').trim()
    if (canonicalValue) amap[canonicalKey] = canonicalValue
    else if (legacyValue) amap[canonicalKey] = legacyValue
    delete amap[legacyKey]
  })
  return amap
}

export function buildNovelAgentModelsForSave(state = {}) {
  const cleaned = normalizeNovelAgentModels(state)
  Object.keys(cleaned).forEach((k) => {
    if (!String(cleaned[k] || '').trim()) delete cleaned[k]
  })
  if (!cleaned.RefineAgent) {
    delete cleaned.RefineAgent
    delete cleaned.refine
  }
  GLOBAL_ONLY_AGENT_KEYS.forEach((k) => delete cleaned[k])
  return cleaned
}

export function getBookRefineModelId(novelMap = {}) {
  return String(normalizeNovelAgentModels(novelMap).RefineAgent || '').trim()
}

/** 续写项目：准备阶段 legacy key（读取时合并到 continue_prepare） */
const CONTINUE_PREP_LEGACY_KEYS = [
  'continue_outline_format',
  'continue_outline_deconstruct',
  'continue_plot_deconstruct',
  'continue_state_sync',
]

/** 旧版续写创作 key → 本书 Agent（读取时合并到 llm.agent_models） */
const CONTINUE_WRITE_LEGACY_TO_BOOK = {
  continue_writer: 'WriterAgent',
  continue_block_outline: 'BlockOutlineAgent',
  continue_volume_outline: 'VolumeOutlineAgent',
  continue_logic_check: 'LogicCheckAgent',
  continue_refine: 'RefineAgent',
}

export function normalizeContinueAgentModels(raw = {}) {
  const m = { ...(raw || {}) }
  let prep = String(m.continue_prepare || '').trim()
  if (!prep) {
    for (const k of CONTINUE_PREP_LEGACY_KEYS) {
      const v = String(m[k] || '').trim()
      if (v) {
        prep = v
        break
      }
    }
  }
  return prep ? { continue_prepare: prep } : {}
}

export function expandContinueAgentMap(raw = {}) {
  const prep = String(normalizeContinueAgentModels(raw).continue_prepare || '').trim()
  if (!prep) return {}
  const out = { continue_prepare: prep }
  CONTINUE_PREP_LEGACY_KEYS.forEach((k) => { out[k] = prep })
  out.ContinueOutlineFormat = prep
  out.ContinueOutlineDeconstruct = prep
  return out
}

export function migrateContinueWriteToNovel(continueMap = {}, novelMap = {}) {
  const out = normalizeNovelAgentModels(novelMap)
  Object.entries(CONTINUE_WRITE_LEGACY_TO_BOOK).forEach(([ck, bk]) => {
    if (!out[bk] && continueMap?.[ck]) out[bk] = continueMap[ck]
  })
  if (!out.StateUpdateAgent && continueMap?.continue_state_sync) {
    out.StateUpdateAgent = continueMap.continue_state_sync
  }
  return out
}

/** 合并全局 Agent 模型（+ 可选续写准备阶段映射），供工作台读取。Agent 模型只读全局配置。 */
export function buildEffectiveAgentMapFromStore(agentMaps = {}, options = {}) {
  const fromGlobal = buildEffectiveAgentMap({}, agentMaps?.global || {}, options)
  const prepExpanded = expandContinueAgentMap(agentMaps?.continue || {})
  // 全局有配置时以其为准；无全局时仅保留续写准备阶段旧映射（不再合并本书 agent_models）
  if (Object.keys(fromGlobal).length > 0) {
    return { ...prepExpanded, ...fromGlobal }
  }
  return { ...prepExpanded }
}

/** @deprecated 续写润色改读本书 RefineAgent */
export function getContinueRefineModelId(continueMap = {}, novelMap = {}) {
  return getBookRefineModelId(migrateContinueWriteToNovel(continueMap, novelMap))
}

/** 外书润色工作室：仅读全局 generation_config.json 中的 RefineAgent */
export function getGlobalRefineModelId(globalMap = {}) {
  return String(normalizeNovelAgentModels(globalMap).RefineAgent || '').trim()
}

/** 外书润色：统一使用全局 Agent 模型 */
export function getRefineProjectModelId(novelMap = {}, globalMap = {}) {
  void novelMap
  const effective = buildEffectiveAgentMap({}, globalMap)
  return String(effective.RefineAgent || effective['*'] || '').trim()
}

export function buildEffectiveAgentMap(novelMap = {}, globalMap = {}, { externalRefine = false } = {}) {
  const globalDefault = String(
    globalMap?.['*']
    || globalMap?.global_agent
    || globalMap?.WriterAgent
    || globalMap?.OutlineAgent
    || globalMap?.RefineAgent
    || '',
  ).trim()
  if (globalDefault) {
    return {
      '*': globalDefault,
      outline_draft_brainstorm: globalDefault,
      outline_draft_deconstruct: globalDefault,
      questionnaire_brainstorm: globalDefault,
      OutlineAgent: globalDefault,
      VolumeOutlineAgent: globalDefault,
      BlockOutlineAgent: globalDefault,
      WriterAgent: globalDefault,
      LogicCheckAgent: globalDefault,
      StateUpdateAgent: globalDefault,
      RefineAgent: globalDefault,
      TraceReviewAgent: globalDefault,
      TracePatchSuggestAgent: globalDefault,
      EntityEnrichAgent: globalDefault,
      WorkflowAgent: globalDefault,
      TransformAgent: globalDefault,
      JudgeAgent: globalDefault,
      EditorAgent: globalDefault,
      CharacterAgent: globalDefault,
      SceneContextAgent: globalDefault,
      chapter_plan_brainstorm: globalDefault,
      plot_plan_brainstorm: globalDefault,
      continue_prepare: globalDefault,
      ContinueOutlineFormat: globalDefault,
      ContinueOutlineDeconstruct: globalDefault,
    }
  }
  // 无全局模型时不再回退本书配置；novelMap 参数保留仅为调用兼容
  void novelMap
  void externalRefine
  return {}
}

/**
 * 检查全局 Agent 是否可用（只读 generation_config；novelMap 参数保留兼容）
 * @param {string[]} validModelIds 当前 llm 模型库中的 id 列表
 */
export function getBookAgentConfigSummary(novelMap = {}, globalMap = {}, validModelIds = []) {
  void novelMap
  const effective = buildEffectiveAgentMap({}, globalMap)
  const validSet = new Set((validModelIds || []).map((id) => String(id || '').trim()).filter(Boolean))
  const globalModelId = String(effective['*'] || '').trim()
  if (globalModelId) {
    const invalid = validSet.size > 0 && !validSet.has(globalModelId)
      ? [{ key: '*', label: '全局 Agent', modelId: globalModelId }]
      : []
    return {
      complete: invalid.length === 0,
      missing: [],
      invalid,
      valid: invalid.length ? 0 : 1,
      total: 1,
    }
  }
  return {
    complete: false,
    missing: [{ key: '*', label: '全局 Agent' }],
    invalid: [],
    valid: 0,
    total: 1,
  }
}

/** @deprecated 使用 getBookAgentConfigSummary */
export function getMissingBookAgents(novelMap = {}, globalMap = {}, validModelIds = []) {
  const s = getBookAgentConfigSummary(novelMap, globalMap, validModelIds)
  return [...s.missing, ...s.invalid.map((x) => ({ key: x.key, label: x.label }))]
}

export function formatBookAgentConfigMeta(summary, { loaded = true } = {}) {
  if (!loaded) return '点击加载配置'
  if (!summary) return '—'
  if (summary.complete) return `已就绪 ${summary.valid}/${summary.total}`
  if (summary.invalid.length > 0 && summary.missing.length === 0) {
    return `模型已失效 ${summary.invalid.length}/${summary.total}`
  }
  if (summary.invalid.length > 0) {
    return `未就绪 · 缺 ${summary.missing.length} · 失效 ${summary.invalid.length}`
  }
  return `未配全 ${summary.missing.length}/${summary.total}`
}
