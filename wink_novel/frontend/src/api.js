import axios from 'axios'
import { traceStart, traceSuccess, traceError } from './traceStore'
import { planSessionApiParams } from './workbenchPlanSession.jsx'
import { normalizeApiError } from './features/workflow/workflowApiError'
import { fetchSSE } from './sseClient'

// 开发：直连后端 8000；打包后前端由同一服务托管，用相对路径避免 localhost/127.0.0.1 不一致
const BASE = import.meta.env.DEV ? 'http://localhost:8000/api' : '/api'
const DEFAULT_TIMEOUT_MS = 15000
const AI_TASK_TIMEOUT_MS = 300000

const api = axios.create({
  baseURL: BASE,
  timeout: DEFAULT_TIMEOUT_MS,
})

export { normalizeApiError, formatApiErrorMessage, copyErrorDiagnostics } from './features/workflow/workflowApiError'

function shouldRetryGet(config, error) {
  if (!config || String(config.method || 'get').toLowerCase() !== 'get') return false
  if (config.__retryAttempt >= 1) return false
  if (config.skipRetry === true) return false
  const n = normalizeApiError(error)
  return n.retryable && (n.code === 'network' || n.code === 'timeout' || (n.httpStatus != null && n.httpStatus >= 500))
}

function delay(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

api.interceptors.request.use((config) => {
  if (config.skipTrace === true) return config
  const traceData = (() => {
    const redactKeys = Array.isArray(config.traceRedactKeys) ? config.traceRedactKeys : []
    if (!redactKeys.length || !config.data || typeof config.data !== 'object' || Array.isArray(config.data)) {
      return config.data
    }
    const copy = { ...config.data }
    redactKeys.forEach((key) => {
      if (Object.prototype.hasOwnProperty.call(copy, key)) copy[key] = '[REDACTED]'
    })
    return copy
  })()
  const id = traceStart({
    kind: 'axios',
    method: config.method,
    url: config.url,
    baseURL: config.baseURL,
    params: config.params,
    data: traceData,
  })
  config.__traceId = id
  config.__traceStart = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()
  return config
})

api.interceptors.response.use(
  (resp) => {
    const cfg = resp?.config || {}
    const id = cfg.__traceId
    if (id) {
      const end = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()
      const start = cfg.__traceStart || end
      const durationMs = Math.max(0, end - start)
      traceSuccess(id, {
        httpStatus: resp.status,
        durationMs,
        response: resp.data,
      })
    }
    return resp
  },
  (err) => {
    const cfg = err?.config || {}
    const id = cfg.__traceId
    if (id) {
      const end = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()
      const start = cfg.__traceStart || end
      const durationMs = Math.max(0, end - start)
      traceError(id, {
        httpStatus: err?.response?.status ?? null,
        durationMs,
        response: err?.response?.data ?? null,
        error: err?.message || 'Request failed',
      })
    }
    if (shouldRetryGet(cfg, err)) {
      cfg.__retryAttempt = (cfg.__retryAttempt || 0) + 1
      return delay(400 * cfg.__retryAttempt).then(() => api.request(cfg))
    }
    err.normalized = normalizeApiError(err)
    err.message = err.normalized.message || err.message
    return Promise.reject(err)
  }
)

export const getQuestionnaire = () => api.get('/questionnaire')
export const brainstormQuestionnaire = (data) => api.post('/questionnaire/brainstorm', data)
export const loadBrainstormSession = (sessionId) =>
  api.get(`/questionnaire/brainstorm/session/${encodeURIComponent(sessionId)}`)
export const saveBrainstormSession = (data) =>
  api.post('/questionnaire/brainstorm/session/save', data)
export const deleteBrainstormSession = (sessionId) =>
  api.delete(`/questionnaire/brainstorm/session/${encodeURIComponent(sessionId)}`)
export function sseBrainstormQuestionnaire(body, onMessage, onError) {
  return fetchSSE(`${BASE}/questionnaire/brainstorm/stream`, body, onMessage, onError)
}
export const listNovels = () => api.get('/novels')

// 外书润色项目（work_space/novels/，不出现在书架）
export const listRefineProjects = () => api.get('/refine-projects')
export const createRefineProject = (name, writing_style = '默认') =>
  api.post('/refine-projects', { name, writing_style })
export const getRefineProject = (name) =>
  api.get(`/refine-projects/${encodeURIComponent(name)}`)
export const deleteRefineProject = (name) =>
  api.delete(`/refine-projects/${encodeURIComponent(name)}`)
export const patchRefineProjectConfig = (name, writing_style) =>
  api.patch(`/refine-projects/${encodeURIComponent(name)}/config`, { writing_style })
export const listRefineProjectChapters = (name) =>
  api.get(`/refine-projects/${encodeURIComponent(name)}/chapters`)
export const createRefineProjectChapter = (name, chapter_number, title) =>
  api.post(`/refine-projects/${encodeURIComponent(name)}/chapters`, { chapter_number, title })
export const updateRefineProjectChapterTitle = (name, chapter_number, title) =>
  api.patch(
    `/refine-projects/${encodeURIComponent(name)}/chapters/${chapter_number}`,
    { title },
  )
export const deleteRefineProjectChapter = (name, chapter_number) =>
  api.delete(`/refine-projects/${encodeURIComponent(name)}/chapters/${chapter_number}`)

// 拆书续写项目
export const listContinueProjects = () => api.get('/continue-projects')
export const createContinueProject = (name, writing_style = '默认') =>
  api.post('/continue-projects', { name, writing_style })
export const getContinueProject = (name) =>
  api.get(`/continue-projects/${encodeURIComponent(name)}`)
export const deleteContinueProject = (name) =>
  api.delete(`/continue-projects/${encodeURIComponent(name)}`)
export const getContinueReadiness = (name) =>
  api.get(`/continue-projects/${encodeURIComponent(name)}/readiness`)
export const getContinueProcessLog = (name) =>
  api.get(`/continue-projects/${encodeURIComponent(name)}/process-log`)
export const getContinuePrepareTask = (name) =>
  api.get(`/continue-projects/${encodeURIComponent(name)}/prepare-task`)
export const cancelContinuePrepareTask = (name) =>
  api.post(`/continue-projects/${encodeURIComponent(name)}/prepare-task/cancel`)
export const getContinueOutlineChat = (name) =>
  api.get(`/continue-projects/${encodeURIComponent(name)}/outline/chat`)
export const saveContinueOutlineChat = (name, messages) =>
  api.put(`/continue-projects/${encodeURIComponent(name)}/outline/chat`, { messages })
export const parseContinueImportText = (name, text, filename = '') =>
  api.post(`/continue-projects/${encodeURIComponent(name)}/import/parse`, { text, filename })
export const parseContinueImportBatch = (name, files) =>
  api.post(`/continue-projects/${encodeURIComponent(name)}/import/parse/batch`, { files })
export const importContinueChapters = (name, { text = '', chapters = [], replace = false, filename = '' } = {}) =>
  api.post(`/continue-projects/${encodeURIComponent(name)}/import/chapters`, { text, chapters, replace, filename })
export const createContinuePrepChapter = (name, chapterNumber = null, title = '') =>
  api.post(`/continue-projects/${encodeURIComponent(name)}/import/blank-chapter`, {
    chapter_number: chapterNumber ?? undefined,
    title: title || '',
  })
export const getContinueAgentModels = (name) =>
  api.get(`/continue-projects/${encodeURIComponent(name)}/continue_agent_models`)
export const saveContinueAgentModels = (name, agent_models) =>
  api.put(`/continue-projects/${encodeURIComponent(name)}/continue_agent_models`, { agent_models })
export const mergeContinueOutline = (name, patch) =>
  api.put(`/continue-projects/${encodeURIComponent(name)}/outline`, { patch })

export function sseContinueOutlineFormat(name, body, onMessage, onError) {
  return fetchSSE(
    `${BASE}/continue-projects/${encodeURIComponent(name)}/outline/format/stream`,
    body,
    onMessage,
    onError,
  )
}
export function sseContinueOutlineDeconstruct(name, body, onMessage, onError) {
  return fetchSSE(
    `${BASE}/continue-projects/${encodeURIComponent(name)}/outline/deconstruct/stream`,
    body,
    onMessage,
    onError,
  )
}
export function sseContinueOutlineBrainstorm(name, body, onMessage, onError) {
  return fetchSSE(
    `${BASE}/continue-projects/${encodeURIComponent(name)}/outline/brainstorm/stream`,
    body,
    onMessage,
    onError,
  )
}
export function sseContinueSyncState(name, body = {}, onMessage, onError) {
  return fetchSSE(
    `${BASE}/continue-projects/${encodeURIComponent(name)}/sync/state`,
    body,
    onMessage,
    onError,
  )
}
export function sseContinuePlotDeconstruct(name, body = {}, onMessage, onError) {
  return fetchSSE(
    `${BASE}/continue-projects/${encodeURIComponent(name)}/plot/deconstruct/stream`,
    body,
    onMessage,
    onError,
  )
}

export const getNovel = (name) => api.get(`/novels/${encodeURIComponent(name)}`)
export const deleteNovel = (name) => api.delete(`/novels/${encodeURIComponent(name)}`)
export const confirmAndCreate = (data) => api.post('/novels', data)
export const getWorldState = (name) => api.get(`/novels/${encodeURIComponent(name)}/state`)
export const getStatus = (name) => api.get(`/novels/${encodeURIComponent(name)}/status`)
export const listChapters = (name) => api.get(`/novels/${encodeURIComponent(name)}/chapters`)
export const exportChapters = (name, body) =>
  api.post(`/novels/${encodeURIComponent(name)}/export/chapters`, body, {
    responseType: 'blob',
  })
export const createBlankChapter = (name, chapterNumber = null, title = '') =>
  api.post(`/novels/${encodeURIComponent(name)}/chapters`, {
    chapter_number: chapterNumber ?? undefined,
    title: title || '',
  })
export const getChapter = (name, num) =>
  api.get(`/novels/${encodeURIComponent(name)}/chapters/${num}`)
export const getChapterRefine = (name, num) =>
  api.get(`/novels/${encodeURIComponent(name)}/chapters/${num}/refine`)
export const deleteChapterRefine = (name, num) =>
  api.delete(`/novels/${encodeURIComponent(name)}/chapters/${num}/refine`)
export const saveChapter = (name, num, content) =>
  api.put(`/novels/${encodeURIComponent(name)}/chapters/${num}`, { content })
export const getChapterLogicReview = (name, num) =>
  api.get(`/novels/${encodeURIComponent(name)}/chapters/${num}/logic-review`)
export const patchChapterLogicIssue = (name, num, issueIndex, status) =>
  api.patch(
    `/novels/${encodeURIComponent(name)}/chapters/${num}/logic-review/issues/${issueIndex}`,
    { status }
  )
export const deleteChapter = (name, num) =>
  api.delete(`/novels/${encodeURIComponent(name)}/chapters/${num}`)
export const getNovelLogs = (name, { sinceLine = 0, tail = 500 } = {}) =>
  api.get(`/novels/${encodeURIComponent(name)}/logs`, {
    params: { since_line: sinceLine, tail },
  })

// 记忆系统
export const getEntities = (name, type, { refreshLifecycle = false } = {}) =>
  api.get(`/novels/${encodeURIComponent(name)}/memory/entities`, {
    params: {
      ...(type ? { entity_type: type } : {}),
      refresh_lifecycle: refreshLifecycle,
    },
  })
export const getEntityCard = (name, entityId) =>
  api.get(`/novels/${encodeURIComponent(name)}/memory/entities/${encodeURIComponent(entityId)}`)
export const setEntityImportance = (name, entityId, importance) =>
  api.put(`/novels/${encodeURIComponent(name)}/memory/entities/${encodeURIComponent(entityId)}/importance`, { importance })
export const patchEntityFields = (name, entityId, patch) =>
  api.patch(`/novels/${encodeURIComponent(name)}/memory/entities/${encodeURIComponent(entityId)}`, patch)
/** body: { lifecycle_status, cooling_since_chapter? } | { lifecycle_status:'resolved', resolved_chapter?, resolved_note? } | { auto:true } */
export const setEntityLifecycle = (name, entityId, body) =>
  api.put(`/novels/${encodeURIComponent(name)}/memory/entities/${encodeURIComponent(entityId)}/lifecycle`, body)
export const migrateImportance = (name) =>
  api.post(`/novels/${encodeURIComponent(name)}/memory/migrate_importance`)
export const getSnapshots = (name) =>
  api.get(`/novels/${encodeURIComponent(name)}/memory/snapshots`)
export const getForeshadows = (name) =>
  api.get(`/novels/${encodeURIComponent(name)}/memory/foreshadows`)
export const getStateTraces = (name) =>
  api.get(`/novels/${encodeURIComponent(name)}/memory/state_traces`)
export const getContextPreview = (name, { refreshLifecycle = false } = {}) =>
  api.get(`/novels/${encodeURIComponent(name)}/context_preview`, {
    params: { refresh_lifecycle: refreshLifecycle },
  })

/** 世界知识图谱：节点 + 边 + 章节范围；chapter 可选为时间轴切片 */
export const getWorldGraph = (name, chapter = null) => {
  const q = chapter != null && chapter > 0 ? `?chapter=${chapter}` : ''
  return api.get(`/novels/${encodeURIComponent(name)}/world-graph${q}`)
}

// 配置
export const getDefaultConfig = () => api.get('/config/defaults')
export const getNovelConfig = (name) => api.get(`/novels/${encodeURIComponent(name)}/config`)
export const updateNovelConfig = (name, data) => api.put(`/novels/${encodeURIComponent(name)}/config`, data)

// LLM gateway (global API Key + built-in catalog)
export const getGatewayInfo = () => api.get('/llm/gateway-info')
export const getCustomModels = () => api.get('/llm/custom-models')
export const addCustomModel = (payload = {}) =>
  api.post('/llm/custom-models', payload, { traceRedactKeys: ['api_key'] })
export const updateCustomModel = (optionId, payload = {}) =>
  api.put(`/llm/custom-models/${encodeURIComponent(optionId)}`, payload, { traceRedactKeys: ['api_key'] })
export const testCustomModel = (optionId) =>
  api.post(`/llm/custom-models/${encodeURIComponent(optionId)}/test`, null, { timeout: 90000 })
export const removeCustomModel = (optionId) =>
  api.delete(`/llm/custom-models/${encodeURIComponent(optionId)}`)

// 兼容旧路径：实际读写全局 generation_config.json 的 llm.agent_models
export const getNovelAgentModels = (name) => api.get(`/novels/${encodeURIComponent(name)}/llm/agent_models`)
export const updateNovelAgentModels = (name, agent_models) =>
  api.put(`/novels/${encodeURIComponent(name)}/llm/agent_models`, { agent_models })

// Global agent->model mapping（权威来源：config/generation_config.json）
export const getGlobalAgentModels = () => api.get('/llm/agent_models')
export const updateGlobalAgentModels = (agent_models) =>
  api.put('/llm/agent_models', { agent_models })

// 卷纲
export const getVolumeOutlines = (name) =>
  api.get(`/novels/${encodeURIComponent(name)}/volume_outlines`)
export const updateVolumeOutline = (name, volKey, data) =>
  api.put(`/novels/${encodeURIComponent(name)}/volume_outlines/${encodeURIComponent(volKey)}`, data)

export const patchOutlineField = (name, body) =>
  api.post(`/novels/${encodeURIComponent(name)}/outline/patch`, body)

export const mergeNovelOutline = (name, body) =>
  api.post(`/novels/${encodeURIComponent(name)}/outline/merge`, body)

export const getBlockOutlines = (name) =>
  api.get(`/novels/${encodeURIComponent(name)}/block_outlines`)

export const getChapterPlanChat = (name, volKey, blockIndex) =>
  api.get(`/novels/${encodeURIComponent(name)}/chapter-plan/chat`, {
    params: { vol_key: volKey, block_index: blockIndex },
  })

export const approveChapterPlan = (name, body) =>
  api.post(`/novels/${encodeURIComponent(name)}/chapter-plan/approve`, body)

export const clearChapterPlan = (name, body) =>
  api.post(`/novels/${encodeURIComponent(name)}/chapter-plan/clear`, body)

export const deletePlanStructure = (name, body) =>
  api.post(`/novels/${encodeURIComponent(name)}/chapter-plan/delete`, body)

export const clearChapterPlanChat = (name, volKey, blockIndex) =>
  api.delete(`/novels/${encodeURIComponent(name)}/chapter-plan/chat`, {
    params: { vol_key: volKey, block_index: blockIndex },
  })

export const patchChapterPlanField = (name, body) =>
  api.post(`/novels/${encodeURIComponent(name)}/chapter-plan/patch`, body)

export function sseChapterPlanChat(name, body, onMessage, onError) {
  return fetchSSE(
    `${BASE}/novels/${encodeURIComponent(name)}/chapter-plan/chat/stream`,
    body,
    onMessage,
    onError,
  )
}

export const generateSingleChapterPlan = (name, body) =>
  api.post(`/novels/${encodeURIComponent(name)}/chapter-plan/generate-single`, body)

export function sseGenerateSingleChapterPlan(name, body, onMessage, onError) {
  return fetchSSE(
    `${BASE}/novels/${encodeURIComponent(name)}/chapter-plan/generate-single/stream`,
    body,
    onMessage,
    onError,
  )
}

export const drawChapterPlanCards = (name, body) =>
  api.post(`/novels/${encodeURIComponent(name)}/chapter-plan/draw-cards`, body)

export function sseDrawChapterPlanCards(name, body, onMessage, onError) {
  return fetchSSE(
    `${BASE}/novels/${encodeURIComponent(name)}/chapter-plan/draw-cards/stream`,
    body,
    onMessage,
    onError,
  )
}

/** 按需加载焦点章前后邻章的规划卡与状态追踪 */
export const loadPlanContext = (name, body) =>
  api.post(`/novels/${encodeURIComponent(name)}/workbench/load-plan-context`, body)

/**
 * 工作台通用对话流（按 scope: chapter / plan / state / memory 提供差异化上下文）
 * body: { scope, message, history, chapter_num?, vol_key?, block_index?, entity_id?, entity_type?, extra? }
 */
export function sseWorkbenchChat(name, body, onMessage, onError) {
  return fetchSSE(
    `${BASE}/novels/${encodeURIComponent(name)}/workbench/chat/stream`,
    body,
    onMessage,
    onError,
  )
}

export const listWorkbenchChapterChats = (name, params = {}) =>
  api.get(`/novels/${encodeURIComponent(name)}/workbench/chapter-chats`, { params })

export const getWorkbenchChapterChat = (name, chapterNum, scope = 'chapter') =>
  api.get(`/novels/${encodeURIComponent(name)}/workbench/chapter-chat`, {
    params: { chapter_num: chapterNum, scope },
  })

export const saveWorkbenchChapterChat = (name, body) =>
  api.put(`/novels/${encodeURIComponent(name)}/workbench/chapter-chat`, body)

export const clearWorkbenchChapterChat = (name, chapterNum, scope = 'chapter') =>
  api.delete(`/novels/${encodeURIComponent(name)}/workbench/chapter-chat`, {
    params: { chapter_num: chapterNum, scope },
  })

export const getWorkbenchPlanChat = (name, sessionTarget) =>
  api.get(`/novels/${encodeURIComponent(name)}/workbench/plan-chat`, {
    params: planSessionApiParams(sessionTarget),
  })

export const saveWorkbenchPlanChat = (name, body) =>
  api.put(`/novels/${encodeURIComponent(name)}/workbench/plan-chat`, body)

export const clearWorkbenchPlanChat = (name, sessionTarget) =>
  api.delete(`/novels/${encodeURIComponent(name)}/workbench/plan-chat`, {
    params: planSessionApiParams(sessionTarget),
  })

export const getWorkbenchStateChat = (name, sessionTarget) =>
  api.get(`/novels/${encodeURIComponent(name)}/workbench/state-chat`, {
    params: stateSessionApiParams(sessionTarget),
  })

export const saveWorkbenchStateChat = (name, body) =>
  api.put(`/novels/${encodeURIComponent(name)}/workbench/state-chat`, body)

export const clearWorkbenchStateChat = (name, sessionTarget) =>
  api.delete(`/novels/${encodeURIComponent(name)}/workbench/state-chat`, {
    params: stateSessionApiParams(sessionTarget),
  })

export const applyTracePatch = (name, body) =>
  api.post(`/novels/${encodeURIComponent(name)}/workbench/trace-patch`, body)

export const applyEntityPatch = (name, body) =>
  api.post(`/novels/${encodeURIComponent(name)}/workbench/entity-patch`, body)

export const getWorkbenchMemoryChat = (name) =>
  api.get(`/novels/${encodeURIComponent(name)}/workbench/memory-chat`)

export const saveWorkbenchMemoryChat = (name, body) =>
  api.put(`/novels/${encodeURIComponent(name)}/workbench/memory-chat`, body)

export const clearWorkbenchMemoryChat = (name) =>
  api.delete(`/novels/${encodeURIComponent(name)}/workbench/memory-chat`)

function stateSessionApiParams(target) {
  if (!target?.volKey) return {}
  return { vol_key: target.volKey }
}

// 提示词（Prompt）
export const getWriterL1Prompt = () => api.get('/prompts/writer/l1')
export const updateWriterL1Prompt = (content) => api.put('/prompts/writer/l1', { content })

// Writer 备用提示词（列表 / 新增 / 编辑 / 启用）
export const listWriterPromptPresets = (novelName) =>
  api.get('/prompts/writer/presets', {
    params: novelName ? { novel_name: novelName } : {},
  })
export const createWriterPromptPreset = (name, content = '', group_id = '') =>
  api.post('/prompts/writer/presets', { name, content, group_id })
export const getWriterPromptPreset = (filename) =>
  api.get(`/prompts/writer/presets/${encodeURIComponent(filename)}`)
export const updateWriterPromptPreset = (filename, content) =>
  api.put(`/prompts/writer/presets/${encodeURIComponent(filename)}`, { content })
export const activateWriterPromptPreset = (filename) =>
  api.post(`/prompts/writer/presets/${encodeURIComponent(filename)}/activate`)
export const activateNovelWriterPromptPreset = (novelName, filename, enabled) =>
  api.post(`/novels/${encodeURIComponent(novelName)}/writer_prompt_preset/activate`, {
    filename,
    ...(enabled === undefined ? {} : { enabled }),
  })
export const clearNovelWriterPromptPreset = (novelName) =>
  api.post(`/novels/${encodeURIComponent(novelName)}/writer_prompt_preset/clear`)
export const getNovelWriterPromptPreset = (novelName) =>
  api.get(`/novels/${encodeURIComponent(novelName)}/writer_prompt_preset`)
export const deleteWriterPromptPreset = (filename) =>
  api.delete(`/prompts/writer/presets/${encodeURIComponent(filename)}`)
export const renameWriterPromptPreset = (filename, new_name) =>
  api.post(`/prompts/writer/presets/${encodeURIComponent(filename)}/rename`, { new_name })

export const createWriterPromptGroup = (name) =>
  api.post('/prompts/writer/presets/groups', { name })
export const updateWriterPromptGroup = (groupId, body) =>
  api.put(`/prompts/writer/presets/groups/${encodeURIComponent(groupId)}`, body)
export const deleteWriterPromptGroup = (groupId) =>
  api.delete(`/prompts/writer/presets/groups/${encodeURIComponent(groupId)}`)
export const assignWriterPromptPresetGroup = (filename, group_id) =>
  api.put(`/prompts/writer/presets/${encodeURIComponent(filename)}/group`, { group_id })

// Refine 备用提示词（列表 / 启用）
export const listRefinePromptPresets = (novelName) =>
  api.get('/prompts/refine/presets', {
    params: novelName ? { novel_name: novelName } : {},
  })
export const createRefinePromptPreset = (name, content = '') =>
  api.post('/prompts/refine/presets', { name, content })
export const getRefinePromptPreset = (filename) =>
  api.get(`/prompts/refine/presets/${encodeURIComponent(filename)}`)
export const updateRefinePromptPreset = (filename, content) =>
  api.put(`/prompts/refine/presets/${encodeURIComponent(filename)}`, { content })
export const activateRefinePromptPreset = (filename) =>
  api.post(`/prompts/refine/presets/${encodeURIComponent(filename)}/activate`)
export const activateNovelRefinePromptPreset = (novelName, filename) =>
  api.post(`/novels/${encodeURIComponent(novelName)}/refine_prompt_preset/activate`, { filename })
export const clearNovelRefinePromptPreset = (novelName) =>
  api.post(`/novels/${encodeURIComponent(novelName)}/refine_prompt_preset/clear`)
export const getNovelRefinePromptPreset = (novelName) =>
  api.get(`/novels/${encodeURIComponent(novelName)}/refine_prompt_preset`)
export const deleteRefinePromptPreset = (filename) =>
  api.delete(`/prompts/refine/presets/${encodeURIComponent(filename)}`)
export const renameRefinePromptPreset = (filename, new_name) =>
  api.post(`/prompts/refine/presets/${encodeURIComponent(filename)}/rename`, { new_name })

// 提示词工程（Prompt Projects）
export const listPromptProjects = () => api.get('/prompts/projects')
export const createPromptProject = (body) => api.post('/prompts/projects', body)
export const getPromptProject = (projectId) => api.get(`/prompts/projects/${encodeURIComponent(projectId)}`)
export const updatePromptProjectMeta = (projectId, body) =>
  api.put(`/prompts/projects/${encodeURIComponent(projectId)}/meta`, body)
export const listPromptProjectFiles = (projectId) =>
  api.get(`/prompts/projects/${encodeURIComponent(projectId)}/files`)
export const getPromptProjectFile = (projectId, fileKey) =>
  api.get(`/prompts/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileKey)}`)
export const updatePromptProjectFile = (projectId, fileKey, content) =>
  api.put(`/prompts/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileKey)}`, { content })

export const getPromptAgentMapping = () => api.get('/prompts/agent_mapping')
export const updatePromptAgentMapping = (mapping) => api.put('/prompts/agent_mapping', { mapping })

// 实时大纲 draft session
export const createOutlineDraftSession = () => api.post('/outline_draft/session/create')
export const getOutlineDraftSession = (draftId) =>
  api.get(`/outline_draft/session/${encodeURIComponent(draftId)}`)
export const deleteOutlineDraftSession = (draftId) =>
  api.delete(`/outline_draft/session/${encodeURIComponent(draftId)}`)
export const mergeOutlineDraftPatch = (draftId, body) =>
  api.post(`/outline_draft/session/${encodeURIComponent(draftId)}/merge`, body)

// outline draft chat persistence (local file via backend)
export const getOutlineDraftChat = (draftId) =>
  api.get(`/outline_draft/session/${encodeURIComponent(draftId)}/chat`)
export const saveOutlineDraftChat = (draftId, body) =>
  api.post(`/outline_draft/session/${encodeURIComponent(draftId)}/chat/save`, body)
export const getOutlineDraftReasoning = (draftId) =>
  api.get(`/outline_draft/session/${encodeURIComponent(draftId)}/reasoning`)

// outline draft outline persistence (local file via backend)
export const getOutlineDraftOutlineLatest = (draftId) =>
  api.get(`/outline_draft/session/${encodeURIComponent(draftId)}/outline_latest`)

export const listOutlineDraftSessions = () => api.get('/outline_draft/sessions')

export function sseOutlineDraftBrainstorm(body, onMessage, onError, signal) {
  return fetchSSE(`${BASE}/outline_draft/brainstorm/stream`, body, onMessage, onError, signal)
}

export function sseOutlineDraftExecute(body, onMessage, onError, signal) {
  return fetchSSE(`${BASE}/outline_draft/execute/stream`, body, onMessage, onError, signal)
}

export function sseOutlineDraftAgentChat(body, onMessage, onError, signal) {
  return fetchSSE(`${BASE}/outline_draft/agent/chat/stream`, body, onMessage, onError, signal)
}

export function sseOutlineDraftDraw(body, onMessage, onError, signal) {
  return fetchSSE(`${BASE}/outline_draft/draw/stream`, body, onMessage, onError, signal)
}

export const startOutlineDraftBrainstorm = (body) =>
  api.post('/outline_draft/brainstorm/start', body)

export const getOutlineDraftBrainstormStatus = (draftId, fromSeq = 0) =>
  api.get(`/outline_draft/brainstorm/status/${encodeURIComponent(draftId)}?from_seq=${encodeURIComponent(String(fromSeq || 0))}`)

export function sseOutlineDraftDeconstruct(body, onMessage, onError) {
  return fetchSSE(`${BASE}/outline_draft/deconstruct/stream`, body, onMessage, onError)
}

export function sseGenerateOutline(answers, onMessage, onError) {
  return fetchSSE(`${BASE}/outline/generate`, { answers }, onMessage, onError)
}

export function sseGenerateChapter(novelName, chapterNumber, onMessage, onError, { workflowId = '' } = {}) {
  return fetchSSE(
    `${BASE}/novels/${encodeURIComponent(novelName)}/generate/chapter/${chapterNumber}`,
    { workflow_id: String(workflowId || '') },
    onMessage,
    onError
  )
}

// ── 章节写作工作流 ────────────────────────────────────────────────────────────

export const listWorkflowNodeTypes = (contentType = '') => api.get(
  '/workflow/node-types',
  { params: contentType ? { content_type: contentType } : {} },
)
export const listWorkflowRuns = (params = {}) => api.get('/workflow-runs', { params })
export const getWorkflowRun = (runId) => api.get(`/workflow-runs/${encodeURIComponent(runId)}`)
export const deleteWorkflowRun = (runId) => api.delete(`/workflow-runs/${encodeURIComponent(runId)}`)
export const sseResumeWorkflowRun = (runId, onMessage, onError) =>
  fetchSSE(`${BASE}/workflow-runs/${encodeURIComponent(runId)}/resume`, {}, onMessage, onError)
export const startResumeWorkflowRun = (runId) =>
  api.post(`/workflow-runs/${encodeURIComponent(runId)}/resume/start`)
export const getWorkflowUserData = () => api.get('/workflow-user-data')
export const bootstrapWorkflowUserData = (sections = {}) => api.post('/workflow-user-data/bootstrap', { sections })
export const updateWorkflowUserDataSection = (section, value, baseRevision = null) =>
  api.put(`/workflow-user-data/${encodeURIComponent(section)}`, {
    value,
    ...(baseRevision == null ? {} : { base_revision: baseRevision }),
  })
export const recordWorkflowOperationEvent = (event) => api.post('/workflow-user-data/events', { event })
export const getWorkflowDataHealth = () => api.get('/workflow-data/health')
export const exportWorkflowData = (includeRuns = false) =>
  api.get('/workflow-data/export', { params: { include_runs: !!includeRuns } })
export const importWorkflowData = (dataPackage, conflictMode = 'copy') =>
  api.post('/workflow-data/import', { package: dataPackage, conflict_mode: conflictMode })

function encodeBackupPassword(password = '') {
  const bytes = new TextEncoder().encode(String(password || ''))
  let binary = ''
  bytes.forEach((value) => { binary += String.fromCharCode(value) })
  return window.btoa(binary)
}

export const getAppBackupStatus = () =>
  api.get('/data-backup/status', { skipTrace: true })

export const getWorkspaceMaintenance = () =>
  api.get('/workspace/maintenance', { skipTrace: true })

export const cleanupWorkspaceMaintenance = (categories = null) =>
  api.post('/workspace/maintenance/cleanup', {
    categories: Array.isArray(categories) ? categories : null,
    dry_run: false,
    confirm: true,
  }, { skipTrace: true })

export const exportAppBackup = ({
  includeHistory = true,
  includeSecrets = false,
  password = '',
  browserState = {},
  selectedCategories = null,
} = {}) => api.post(
  '/data-backup/export',
  {
    include_history: !!includeHistory,
    include_secrets: !!includeSecrets,
    password: String(password || ''),
    browser_state: browserState && typeof browserState === 'object' ? browserState : {},
    selected_categories: Array.isArray(selectedCategories) ? selectedCategories : null,
  },
  {
    responseType: 'blob',
    timeout: 0,
    skipTrace: true,
  },
)

export const startAppBackupExport = ({
  includeHistory = true,
  includeSecrets = false,
  password = '',
  browserState = {},
  selectedCategories = null,
} = {}) => api.post(
  '/data-backup/export/start',
  {
    include_history: !!includeHistory,
    include_secrets: !!includeSecrets,
    password: String(password || ''),
    browser_state: browserState && typeof browserState === 'object' ? browserState : {},
    selected_categories: Array.isArray(selectedCategories) ? selectedCategories : null,
  },
  { timeout: 0, skipTrace: true },
)

export const getAppBackupJob = (jobId) =>
  api.get(`/data-backup/jobs/${encodeURIComponent(jobId)}`, { skipTrace: true })

export const downloadAppBackup = (jobId, onDownloadProgress) =>
  api.get(`/data-backup/export/${encodeURIComponent(jobId)}/download`, {
    responseType: 'blob',
    timeout: 0,
    skipTrace: true,
    onDownloadProgress,
  })

function backupUploadConfig(password = '') {
  return {
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Wink-Backup-Password-B64': encodeBackupPassword(password),
    },
    timeout: 0,
    skipTrace: true,
  }
}

export const inspectAppBackup = (file, password = '') =>
  api.post('/data-backup/inspect', file, backupUploadConfig(password))

export const restoreAppBackup = (file, password = '') =>
  api.post('/data-backup/restore', file, backupUploadConfig(password))

export const startAppBackupRestore = (file, password = '', onUploadProgress) =>
  api.post('/data-backup/restore/start', file, {
    ...backupUploadConfig(password),
    onUploadProgress,
  })

export const listWorkflowTemplates = () => api.get('/workflow-templates')
export const listWorkflowTemplatesCatalog = () => api.get('/workflow-templates/catalog')
export const getWorkflowTemplate = (templateId) =>
  api.get(`/workflow-templates/${encodeURIComponent(templateId)}`)
export const saveWorkflowTemplate = (workflow, { baseRevision = null } = {}) =>
  api.post('/workflow-templates', {
    workflow,
    ...(baseRevision != null ? { base_revision: baseRevision } : {}),
  })
export const updateWorkflowTemplate = (templateId, workflow, { baseRevision = null } = {}) =>
  api.put(`/workflow-templates/${encodeURIComponent(templateId)}`, {
    workflow,
    ...(baseRevision != null ? { base_revision: baseRevision } : {}),
  })
export const deleteWorkflowTemplate = (templateId) =>
  api.delete(`/workflow-templates/${encodeURIComponent(templateId)}`)
export const listWorkflowTemplateStats = () => api.get('/workflow-templates/stats')
export const getWorkflowTemplateStats = (templateId) =>
  api.get(`/workflow-templates/${encodeURIComponent(templateId)}/stats`)
export const recordWorkflowTemplateInstall = (templateId, novelName = '') =>
  api.post(`/workflow-templates/${encodeURIComponent(templateId)}/install`, { novel_name: novelName })
export const getUniverseGraph = () => api.get('/universe/graph')
export const getNovelProgress = (novelName) =>
  api.get(`/novels/${encodeURIComponent(novelName)}/progress`)
export const listWorkflowAssets = () => api.get('/workflow-assets')
export const listOfficialWorkflowAssets = (all = false) =>
  api.get(`/workflow-assets/official${all ? '?include_hidden=true' : ''}`)
export const getOfficialWorkflowAsset = (assetId) =>
  api.get(`/workflow-assets/official/${encodeURIComponent(assetId)}`)
export const getWorkflowAsset = (assetId) =>
  api.get(`/workflow-assets/${encodeURIComponent(assetId)}`)
export const createWorkflowAsset = (asset) => api.post('/workflow-assets', asset)
export const updateWorkflowAsset = (assetId, asset) =>
  api.put(`/workflow-assets/${encodeURIComponent(assetId)}`, asset)
export const deleteWorkflowAssetApi = (assetId) =>
  api.delete(`/workflow-assets/${encodeURIComponent(assetId)}`)
export const importLocalWorkflowAssets = (assets) =>
  api.post('/workflow-assets/import-local', { assets })

export const getWorkflowPet = () => api.get('/workflow-pet')
export const updateWorkflowPet = (config) => api.put('/workflow-pet', config)
export const uploadWorkflowPetImage = (state, data_url, packId = '') =>
  api.post(`/workflow-pet/images/${encodeURIComponent(state)}${packId ? `?pack_id=${encodeURIComponent(packId)}` : ''}`, { data_url })
export const uploadWorkflowPetImageBatch = (images, packId = '') =>
  api.post(`/workflow-pet/images/batch${packId ? `?pack_id=${encodeURIComponent(packId)}` : ''}`, { images })
export const createWorkflowPetPack = (name = '') => api.post('/workflow-pet/packs', { name })
export const duplicateWorkflowPetPack = (packId, name = '') => api.post(`/workflow-pet/packs/${encodeURIComponent(packId)}/duplicate`, { name })
export const renameWorkflowPetPack = (packId, name) => api.put(`/workflow-pet/packs/${encodeURIComponent(packId)}`, { name })
export const activateWorkflowPetPack = (packId) => api.post(`/workflow-pet/packs/${encodeURIComponent(packId)}/activate`)
export const deleteWorkflowPetPack = (packId) => api.delete(`/workflow-pet/packs/${encodeURIComponent(packId)}`)
export const exportWorkflowPetPacks = (packIds = []) =>
  api.post('/workflow-pet/packs/export', { pack_ids: packIds }, { timeout: 120000 })
export const importWorkflowPetPacks = (bundle) =>
  api.post('/workflow-pet/packs/import', { bundle }, { timeout: 180000 })
export const clearWorkflowPetPackImage = (packId, state) =>
  api.delete(`/workflow-pet/packs/${encodeURIComponent(packId)}/images/${encodeURIComponent(state)}`)
export const uploadWorkflowPetAnimation = (state, animation, packId = '') =>
  api.post(
    `/workflow-pet/animations/${encodeURIComponent(state)}${packId ? `?pack_id=${encodeURIComponent(packId)}` : ''}`,
    animation,
    // 动作条 + 分帧均为 data URL，体积大，避免默认 15s 超时变成 NetworkError
    { timeout: 120000 },
  )
export const clearWorkflowPetPackAnimation = (packId, state) =>
  api.delete(`/workflow-pet/packs/${encodeURIComponent(packId)}/animations/${encodeURIComponent(state)}`)
export const updateWorkflowPetAnimationSettings = (packId, state, settings) =>
  api.patch(`/workflow-pet/packs/${encodeURIComponent(packId)}/animations/${encodeURIComponent(state)}`, settings)
export const getChapterWorkflow = (novelName) =>
  api.get(`/novels/${encodeURIComponent(novelName)}/chapter-workflow`)
export const getWorkflowTestContext = (novelName) =>
  api.get(`/novels/${encodeURIComponent(novelName)}/workflow-test-context`)
export const saveChapterWorkflow = (novelName, workflow) =>
  api.put(`/novels/${encodeURIComponent(novelName)}/chapter-workflow`, { workflow })
export const bindChapterWorkflowTemplate = (novelName, templateId) =>
  api.post(`/novels/${encodeURIComponent(novelName)}/chapter-workflow/bind`, { template_id: templateId })
export const saveChapterWorkflowMode = (novelName, mode) =>
  api.put(`/novels/${encodeURIComponent(novelName)}/chapter-workflow/mode`, { mode })

export function sseWorkflowTestRun(
  novelName,
  workflow,
  onMessage,
  onError,
) {
  return fetchSSE(
    `${BASE}/novels/${encodeURIComponent(novelName)}/workflow-test`,
    { workflow },
    onMessage,
    onError,
  )
}

export function sseWriteChapter(novelName, chapterNumber, userHint = '', onMessage, onError, { workflowId = '', pipelineMode = '' } = {}) {
  return fetchSSE(
    `${BASE}/novels/${encodeURIComponent(novelName)}/generate/chapter/${chapterNumber}/write`,
    {
      user_hint: String(userHint || ''),
      workflow_id: String(workflowId || ''),
      ...(String(pipelineMode || '').trim() ? { pipeline_mode: String(pipelineMode).trim() } : {}),
    },
    onMessage,
    onError
  )
}

export function sseRefineChapter(novelName, chapterNumber, userRequirements = '', onMessage, onError) {
  return fetchSSE(
    `${BASE}/novels/${encodeURIComponent(novelName)}/refine/chapter/${chapterNumber}`,
    { user_requirements: String(userRequirements || '') },
    onMessage,
    onError
  )
}

export const startGenerateChapter = (novelName, chapterNumber) =>
  api.post(`/novels/${encodeURIComponent(novelName)}/generate/chapter/${chapterNumber}/start`)
export const startGenerateChapters = (
  novelName,
  startChapter,
  endChapter,
  { workflowId = '', pipelineMode = '' } = {},
) =>
  api.post(`/novels/${encodeURIComponent(novelName)}/generate/chapters/start`, {
    start_chapter: startChapter,
    end_chapter: endChapter,
    ...(String(workflowId || '').trim() ? { workflow_id: String(workflowId).trim() } : {}),
    ...(String(pipelineMode || '').trim() ? { pipeline_mode: String(pipelineMode).trim() } : {}),
  })

export const cancelGeneration = (novelName, { skipRollback = false, runKind = 'auto' } = {}) =>
  api.post(`/novels/${encodeURIComponent(novelName)}/generate/cancel`, {
    skip_rollback: !!skipRollback,
    run_kind: runKind || 'auto',
  })
export const finalizeInterruptedChapter = (novelName, chapterNumber, content, chapterName = '', { workflowId = '' } = {}) =>
  api.post(
    `/novels/${encodeURIComponent(novelName)}/generate/chapter/${chapterNumber}/interrupt_finalize`,
    { content, chapter_name: chapterName, force_logic_check: false, workflow_id: String(workflowId || '') },
    { timeout: AI_TASK_TIMEOUT_MS },
  )

export const finalizeChapter = (novelName, chapterNumber, content, chapterName = '', { workflowId = '' } = {}) =>
  api.post(
    `/novels/${encodeURIComponent(novelName)}/chapters/${chapterNumber}/finalize`,
    { content, chapter_name: chapterName, force_logic_check: false, workflow_id: String(workflowId || '') },
    { timeout: AI_TASK_TIMEOUT_MS },
  )

export const refreshChapterStateMemory = (novelName, chapterNumber, content, chapterName = '', { workflowId = '', userHint = '' } = {}) =>
  api.post(
    `/novels/${encodeURIComponent(novelName)}/chapters/${chapterNumber}/refresh-state`,
    {
      content,
      chapter_name: chapterName,
      workflow_id: String(workflowId || ''),
      user_hint: String(userHint || ''),
    },
    { timeout: AI_TASK_TIMEOUT_MS },
  )

export const recheckChapterLogic = (novelName, chapterNumber, content, chapterName = '', { verifyIssueIndices = null, workflowId = '', userHint = '' } = {}) =>
  api.post(
    `/novels/${encodeURIComponent(novelName)}/chapters/${chapterNumber}/logic-recheck`,
    {
      content,
      chapter_name: chapterName,
      workflow_id: String(workflowId || ''),
      user_hint: String(userHint || ''),
      ...(Array.isArray(verifyIssueIndices) && verifyIssueIndices.length
        ? { verify_issue_indices: verifyIssueIndices }
        : {}),
    },
    { timeout: AI_TASK_TIMEOUT_MS },
  )

export function sseRecheckChapterLogic(novelName, chapterNumber, body, onMessage, onError) {
  return fetchSSE(
    `${BASE}/novels/${encodeURIComponent(novelName)}/chapters/${chapterNumber}/logic-recheck/stream`,
    body,
    onMessage,
    onError,
  )
}

export function sseRefreshChapterStateMemory(novelName, chapterNumber, body, onMessage, onError) {
  return fetchSSE(
    `${BASE}/novels/${encodeURIComponent(novelName)}/chapters/${chapterNumber}/refresh-state/stream`,
    body,
    onMessage,
    onError,
  )
}

export function sseTraceReview(novelName, body, onMessage, onError) {
  return fetchSSE(
    `${BASE}/novels/${encodeURIComponent(novelName)}/workbench/trace-review/stream`,
    body,
    onMessage,
    onError,
  )
}

export function sseTracePatchSuggest(novelName, body, onMessage, onError) {
  return fetchSSE(
    `${BASE}/novels/${encodeURIComponent(novelName)}/workbench/trace-patch-suggest/stream`,
    body,
    onMessage,
    onError,
  )
}

export function sseEntityEnrich(novelName, body, onMessage, onError) {
  return fetchSSE(
    `${BASE}/novels/${encodeURIComponent(novelName)}/workbench/entity-enrich/stream`,
    body,
    onMessage,
    onError,
  )
}
