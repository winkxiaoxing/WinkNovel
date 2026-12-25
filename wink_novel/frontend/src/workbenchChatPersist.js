/** 工作台 Agent 聊天持久化：序列化 / 反序列化消息 */

import { parseTraceSuggestionsFromStreamText } from './workbenchAgentUtils'

const PERSISTABLE_KEYS = new Set([
  'id',
  'role',
  'kind',
  'content',
  'fullContent',
  'title',
  'taskLabel',
  'streamText',
  'planSummary',
  'logicSummary',
  'stateSummary',
  'reviewSummary',
  'enrichSummary',
  'patchSummary',
  'entityId',
  'entityName',
  'appliedCount',
  'promptLabel',
  'promptSource',
  'userHint',
  'chapterNum',
  'thinking',
  'frozen',
  'done',
  'planScope',
  'scopeLabel',
  'applied',
  'traceSuggestions',
])

function messageRichness(msg) {
  if (!msg || typeof msg !== 'object') return 0
  return (
    String(msg.content || '').length
    + String(msg.streamText || '').length
    + String(msg.planSummary || '').length
    + String(msg.logicSummary || '').length
    + String(msg.stateSummary || '').length
    + String(msg.reviewSummary || '').length
    + String(msg.enrichSummary || '').length
    + String(msg.patchSummary || '').length
    + (Array.isArray(msg.traceSuggestions) ? msg.traceSuggestions.length * 80 : 0)
  )
}

function dedupeMessages(messages) {
  const out = []
  const indexById = new Map()
  for (const message of messages || []) {
    if (!message || typeof message !== 'object' || !message.id) continue
    const id = String(message.id)
    const existingIndex = indexById.get(id)
    if (existingIndex == null) {
      indexById.set(id, out.length)
      out.push(message)
      continue
    }
    if (messageRichness(message) > messageRichness(out[existingIndex])) {
      out[existingIndex] = message
    }
  }
  return out
}

/** 恢复会话时：若内存缓存比磁盘更完整，优先用缓存（避免 Tab 切换后摘要丢失） */
export function pickChatHistoryForRestore(cached, disk) {
  const a = dedupeMessages(Array.isArray(cached) ? cached : [])
  const b = dedupeMessages(Array.isArray(disk) ? disk : [])
  if (!a.length) return hydrateWorkbenchMessages(b)
  if (!b.length) return hydrateWorkbenchMessages(a)
  const diskById = new Map(b.map((m) => [m.id, m]))
  let preferCache = a.length > b.length
  if (!preferCache) {
    for (const m of a) {
      const d = diskById.get(m.id)
      if (!d) {
        preferCache = true
        break
      }
      if (messageRichness(m) > messageRichness(d)) {
        preferCache = true
        break
      }
    }
  }
  return hydrateWorkbenchMessages(preferCache ? a : b)
}

function pickPersistableFields(msg) {
  if (!msg || typeof msg !== 'object') return null
  const row = {}
  for (const [k, v] of Object.entries(msg)) {
    if (!PERSISTABLE_KEYS.has(k)) continue
    if (v == null) continue
    row[k] = v
  }
  if (!row.id) return null
  if (row.running) row.running = false
  return row
}

/** 聊天消息 → 可写入磁盘的 JSON */
export function serializeWorkbenchMessages(messages) {
  const out = []
  for (const m of dedupeMessages(messages)) {
    const row = pickPersistableFields(m)
    if (!row) continue
    if (
      row.kind === 'trace_patch_suggest_stream'
      && (!Array.isArray(row.traceSuggestions) || !row.traceSuggestions.length)
    ) {
      const parsed = parseTraceSuggestionsFromStreamText(row.streamText)
      if (parsed.length) row.traceSuggestions = parsed
    }
    const hasBody = Boolean(
      String(row.content || '').trim()
      || String(row.streamText || '').trim()
      || String(row.planSummary || '').trim()
      || String(row.logicSummary || '').trim()
      || String(row.stateSummary || '').trim()
      || String(row.reviewSummary || '').trim()
      || String(row.enrichSummary || '').trim()
      || String(row.patchSummary || '').trim()
      || (Array.isArray(row.traceSuggestions) && row.traceSuggestions.length > 0)
    )
    if (!hasBody && row.role !== 'error') continue
    if (row.role === 'assistant' && !hasBody) continue
    out.push(row)
  }
  return out.slice(-200)
}

/** 磁盘 JSON → 聊天消息（恢复时冻结流式面板） */
export function hydrateWorkbenchMessages(messages) {
  return dedupeMessages(messages)
    .map((m) => {
      if (!m || typeof m !== 'object' || !m.id) return null
      const row = { ...m, running: false }
      if (
        row.kind === 'refine_stream'
        || row.kind === 'plan_stream'
        || row.kind === 'logic_stream'
        || row.kind === 'state_stream'
        || row.kind === 'trace_review_stream'
        || row.kind === 'entity_enrich_stream'
        || row.kind === 'entity_patch_stream'
        || row.kind === 'trace_patch_suggest_stream'
      ) {
        row.frozen = true
        if (row.kind === 'trace_patch_suggest_stream') {
          const parsed = Array.isArray(row.traceSuggestions) && row.traceSuggestions.length
            ? row.traceSuggestions
            : parseTraceSuggestionsFromStreamText(row.streamText)
          if (parsed.length) row.traceSuggestions = parsed
          row.done = Boolean(
            String(row.streamText || '').trim()
            || parsed.length,
          )
        } else {
          row.done = Boolean(
            String(row.streamText || '').trim()
            || String(row.planSummary || '').trim()
            || String(row.logicSummary || '').trim()
            || String(row.stateSummary || '').trim()
            || String(row.reviewSummary || '').trim()
            || String(row.enrichSummary || '').trim()
            || String(row.patchSummary || '').trim(),
          )
        }
      }
      if (row.kind === 'result') {
        row.frozen = true
      }
      return row
    })
    .filter(Boolean)
}

export function buildWorkbenchSessionPayload({
  messages,
  chatInput = '',
  pendingTaskHint = '',
  lastRefineHint = '',
  lastStateHint = '',
  loadedPlanContext = null,
  neighborContextConfig = null,
  seq = 0,
}) {
  const session = {
    chatInput: String(chatInput || ''),
    pendingTaskHint: String(pendingTaskHint || ''),
    lastRefineHint: String(lastRefineHint || ''),
    lastStateHint: String(lastStateHint || ''),
    seq: Number(seq) || 0,
  }
  if (loadedPlanContext && typeof loadedPlanContext === 'object') {
    session.loadedPlanContext = loadedPlanContext
  }
  if (neighborContextConfig && typeof neighborContextConfig === 'object') {
    session.neighborContextConfig = neighborContextConfig
  }
  return {
    messages: serializeWorkbenchMessages(messages),
    session,
  }
}

export function restoreWorkbenchSession(data) {
  const messages = hydrateWorkbenchMessages(data?.messages || [])
  const session = data?.session && typeof data.session === 'object' ? data.session : {}
  const loaded = session.loadedPlanContext
  const neighborCfg = session.neighborContextConfig
  return {
    chatHistory: messages,
    chatInput: String(session.chatInput || ''),
    pendingTaskHint: String(session.pendingTaskHint || ''),
    lastRefineHint: String(session.lastRefineHint || ''),
    lastStateHint: String(session.lastStateHint || ''),
    loadedPlanContext: loaded && typeof loaded === 'object' ? loaded : null,
    neighborContextConfig: neighborCfg && typeof neighborCfg === 'object' ? neighborCfg : null,
    seq: Number(session.seq) || 0,
  }
}
