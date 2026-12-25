import {
  createOutlineDraftSession,
  getOutlineDraftOutlineLatest,
  sseOutlineDraftBrainstorm,
} from '../../api'
import {
  OUTLINE_BLOCKS,
  OUTLINE_GENERATION_STAGES,
  OUTLINE_STAGE_FIELD_MAP,
  OUTLINE_STAGE_SKILL_FILES,
  OUTLINE_SECTION_BLOCK_MAP,
  normalizeBlockId,
} from './outlineBlockRegistry'

export {
  OUTLINE_BLOCKS,
  OUTLINE_GENERATION_STAGES,
  OUTLINE_STAGE_FIELD_MAP,
  OUTLINE_STAGE_SKILL_FILES,
  OUTLINE_SECTION_BLOCK_MAP,
  normalizeBlockId,
}

/** @deprecated 使用 OUTLINE_SECTION_BLOCK_MAP */
export const OUTLINE_SECTION_STAGE_MAP = { ...OUTLINE_SECTION_BLOCK_MAP }

/** user2：本步用户指令（问卷/上传材料由 pipeline_context 单独注入） */
export function buildStagePrompt({ taskLabel, stage }) {
  const blockId = normalizeBlockId(stage.id)
  const meta = OUTLINE_GENERATION_STAGES.find((s) => s.id === blockId) || stage
  const idx = OUTLINE_GENERATION_STAGES.findIndex((s) => s.id === blockId)
  return [
    `【${taskLabel} · 第 ${idx + 1}/${OUTLINE_GENERATION_STAGES.length} 步 · ${meta.title}】`,
    `请生成并维护本块内容：${meta.title}`,
    `（服务端已加载 ${OUTLINE_STAGE_SKILL_FILES[blockId] || '阶段 skill'} 作为创作指导）`,
  ].join('\n')
}

/** 规范化参考书 / 上传文件列表 */
export function normalizeReferenceMaterials(refs) {
  if (!Array.isArray(refs)) return []
  return refs
    .filter((r) => r && String(r.content || '').trim())
    .map((r) => ({
      name: String(r.name || '未命名参考').trim().slice(0, 120),
      content: String(r.content || '').trim(),
    }))
}

export function answersToContextText(answers) {
  if (!answers || typeof answers !== 'object') return ''
  try {
    const lines = []
    for (const [section, fields] of Object.entries(answers)) {
      if (!fields || typeof fields !== 'object') continue
      const parts = Object.entries(fields)
        .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
        .map(([k, v]) => `${k}：${Array.isArray(v) ? v.join('、') : v}`)
      if (parts.length) lines.push(`【${section}】\n${parts.join('\n')}`)
    }
    return lines.join('\n\n')
  } catch {
    return JSON.stringify(answers, null, 2)
  }
}

function summarizeStepResult(stage, event, streamSnapshot = null) {
  const blockId = normalizeBlockId(stage.id)
  const fields = event?.fields_updated
    || (event?.type === 'stage_progress' ? event.fields_updated : null)
    || OUTLINE_STAGE_FIELD_MAP[blockId]
    || []
  const message = event?.message?.message || event?.message || ''
  return {
    stageId: blockId,
    title: stage.title,
    message: String(message || '').slice(0, 300),
    fields: Array.isArray(fields) ? fields : [],
    thinking: streamSnapshot?.thinking || '',
    delta: streamSnapshot?.delta || '',
    fallback: Boolean(event?.fallback),
    fallbackReason: String(event?.fallback_reason || ''),
  }
}

/**
 * 按块顺序流式生成大纲，支持实时流式输出、分步结果与中断。
 * 单步解析失败时后端会降级保存原始输出并继续（不抛错中断）。
 */
export async function runStagedOutlineStream({
  draftId: existingDraftId,
  taskLabel = '大纲生成',
  contextText = '',
  contextSummary = '',
  referenceMaterials = [],
  stages = OUTLINE_GENERATION_STAGES,
  onStageStart,
  onEvent,
  onStageDone,
  onProgress,
  onStreamUpdate,
  onStepResult,
  onError,
  abortRef,
  startFromIndex = 0,
}) {
  let draftId = existingDraftId
  if (!draftId) {
    const res = await createOutlineDraftSession()
    draftId = res.data.draft_id
  }

  let stopCurrent = null
  const abortState = abortRef && typeof abortRef === 'object' ? abortRef : null
  if (abortState) {
    abortState.abort = () => {
      abortState.aborted = true
      try { stopCurrent?.() } catch { /* noop */ }
    }
  }

  const total = stages.length
  const pipelineContext = String(contextText || '').trim()
  const pipelineSummary = String(contextSummary || '').trim().slice(0, 1000)
  const pipelineRefs = normalizeReferenceMaterials(referenceMaterials)
  let streamThinking = ''
  let streamDelta = ''

  for (let i = Math.max(0, startFromIndex); i < total; i += 1) {
    if (abortState?.aborted) {
      const err = new Error('已中断生成')
      err.name = 'AbortError'
      throw err
    }

    const stage = stages[i]
    const blockId = normalizeBlockId(stage.id)
    streamThinking = ''
    streamDelta = ''
    onStreamUpdate?.({ thinking: '', delta: '', stageId: blockId, running: true })
    onStageStart?.(stage, i, total)
    onProgress?.({
      label: '分步生成',
      value: Math.round((i / total) * 100),
      meta: `正在生成：${stage.title}（${i + 1}/${total}）`,
    })

    const idea = buildStagePrompt({ taskLabel, stage })
    let stageError = null
    let lastWorkEvent = null

    await new Promise((resolve) => {
      stopCurrent = sseOutlineDraftBrainstorm(
        {
          draft_id: draftId,
          idea,
          stage: blockId,
          pipeline_mode: 'staged',
          messages: [],
          context_summary: pipelineSummary,
          pipeline_context: pipelineContext,
          reference_materials: pipelineRefs,
        },
        async (event) => {
          onEvent?.(stage, event, i, total)
          if (event.type === 'thinking_delta') {
            streamThinking += event.delta || ''
            onStreamUpdate?.({ thinking: streamThinking, delta: streamDelta, stageId: blockId, running: true })
          } else if (event.type === 'delta') {
            streamDelta += event.delta || ''
            onStreamUpdate?.({ thinking: streamThinking, delta: streamDelta, stageId: blockId, running: true })
          } else if (event.type === 'stage_progress') {
            onStepResult?.(summarizeStepResult(stage, event, { thinking: streamThinking, delta: streamDelta }))
          } else if (event.type === 'work') {
            lastWorkEvent = event
            onStepResult?.(summarizeStepResult(stage, event, { thinking: streamThinking, delta: streamDelta }))
            onStageDone?.(stage, event, i, total)
            onStreamUpdate?.({ thinking: '', delta: '', stageId: blockId, running: false })
            resolve()
          } else if (event.type === 'chating') {
            lastWorkEvent = { ...event, type: 'work', fallback: true, fallback_reason: '模型返回闲聊而非结构化输出' }
            onStepResult?.(summarizeStepResult(stage, lastWorkEvent, { thinking: streamThinking, delta: streamDelta }))
            onStageDone?.(stage, lastWorkEvent, i, total)
            onStreamUpdate?.({ thinking: '', delta: '', stageId: blockId, running: false })
            resolve()
          } else if (event.type === 'error') {
            stageError = new Error(event.message || `${stage.title} 生成失败`)
            onError?.(stageError, stage)
            onStreamUpdate?.({ thinking: streamThinking, delta: streamDelta, stageId: blockId, running: false })
            resolve()
          }
        },
        (e) => {
          if (e?.name === 'AbortError') {
            stageError = e
            onError?.(e, stage)
            resolve()
            return
          }
          stageError = e
          onError?.(e, stage)
          resolve()
        },
      )
    })

    stopCurrent = null
    if (abortState?.aborted) {
      const err = new Error('已中断生成')
      err.name = 'AbortError'
      throw err
    }
    if (stageError) throw stageError
    if (!lastWorkEvent) {
      throw new Error(`${stage.title} 未返回有效结果`)
    }
  }

  const latest = await getOutlineDraftOutlineLatest(draftId)
  onProgress?.({ label: '分步生成', value: 100, meta: '全部结构块已生成' })
  onStreamUpdate?.({ thinking: '', delta: '', stageId: null, running: false })
  return { draftId, outline: latest?.data?.outline || null }
}
