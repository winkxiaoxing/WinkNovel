/** 工作台 Agent：意图明确后调用系统已有能力（非聊天内生成） */

import {
  generateSingleChapterPlan,
  loadPlanContext,
  sseChapterPlanChat,
  sseGenerateSingleChapterPlan,
  sseRecheckChapterLogic,
  sseRefreshChapterStateMemory,
  sseTraceReview,
  sseTracePatchSuggest,
  sseEntityEnrich,
} from './api'
import { planChatApiBlockIndex } from './workbenchPlanSession.jsx'
import {
  enrichPlanUserHint,
  formatHttpErrorMessage,
  neighborContextConfigForApi,
  taskLabel,
} from './workbenchAgentUtils'
import {
  extractStreamingLogicDisplay,
  extractStreamingPlanDisplay,
  extractStreamingStateDisplay,
  extractStreamingTraceDisplay,
} from './streamDisplayUtils'
import { extractChapterWindowLabel } from './chapterRangeUtils'

const PLAN_GEN_RETRIES = 2

function cancelledStreamError() {
  const error = new Error('操作已停止')
  error.cancelled = true
  return error
}

function buildStreamPatch(raw, displayText, extra = {}) {
  const patch = { streamText: raw, ...extra }
  const display = String(displayText || '').trim()
  if (display) patch.streamDisplay = display
  return patch
}

function generatePlanStreaming(novelName, body, { onPlanStream, registerStop } = {}) {
  return new Promise((resolve, reject) => {
    let raw = ''
    let displayText = ''
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    const emit = (extra = {}) => {
      const display = displayText || extractStreamingPlanDisplay(raw) || ''
      onPlanStream?.(buildStreamPatch(raw, display, extra))
    }
    const requestStop = sseGenerateSingleChapterPlan(novelName, body, (evt) => {
      const t = String(evt?.type || '')
      if (t === 'thinking') {
        onPlanStream?.({ thinking: String(evt.message || ''), running: true })
      } else if (t === 'display_delta') {
        displayText += String(evt.delta || '')
        emit({ running: true })
      } else if (t === 'delta') {
        raw += String(evt.delta || '')
        emit({ running: true })
      } else if (t === 'done') {
        emit({ running: false, done: true })
        finish({
          data: {
            chapter_card: evt.chapter_card || {},
            message: evt.message,
          },
        })
      } else if (t === 'error') {
        fail(new Error(String(evt.message || '规划生成失败')))
      }
    }, fail)
    const stop = () => {
      requestStop?.()
      fail(cancelledStreamError())
    }
    registerStop?.(stop)
    requestStop?.promise?.then(() => {
      if (!settled) fail(new Error('规划生成连接提前结束，请重试'))
    })
  })
}

function stateUpdateStreaming(novelName, chapterNum, body, { onStateStream, workflowId = '' } = {}) {
  return new Promise((resolve, reject) => {
    let raw = ''
    sseRefreshChapterStateMemory(novelName, chapterNum, {
      ...body,
      workflow_id: String(workflowId || body?.workflow_id || ''),
    }, (evt) => {
      const t = String(evt?.type || '')
      if (t === 'thinking') {
        onStateStream?.({ thinking: String(evt.message || ''), running: true })
      } else if (t === 'delta') {
        raw += String(evt.delta || '')
        const display = String(evt.display || '').trim() || extractStreamingStateDisplay(raw) || ''
        onStateStream?.(buildStreamPatch(raw, display, { running: true }))
      } else if (t === 'done') {
        onStateStream?.(buildStreamPatch(raw, extractStreamingStateDisplay(raw) || '', { running: false, done: true }))
        resolve({ data: evt })
      } else if (t === 'error') {
        reject(new Error(String(evt.message || '状态更新失败')))
      }
    }, reject)
  })
}

function entityEnrichStreaming(novelName, body, { onEntityEnrichStream } = {}) {
  return new Promise((resolve, reject) => {
    let raw = ''
    sseEntityEnrich(novelName, body, (evt) => {
      const t = String(evt?.type || '')
      if (t === 'thinking') {
        onEntityEnrichStream?.({ thinking: String(evt.message || ''), running: true })
      } else if (t === 'delta') {
        raw += String(evt.delta || '')
        const display = String(evt.display || '').trim() || extractStreamingTraceDisplay(raw) || ''
        onEntityEnrichStream?.(buildStreamPatch(raw, display, { running: true }))
      } else if (t === 'done') {
        onEntityEnrichStream?.(buildStreamPatch(raw, extractStreamingTraceDisplay(raw) || '', { running: false, done: true }))
        resolve({ data: evt })
      } else if (t === 'error') {
        reject(new Error(String(evt.message || '实体补全分析失败')))
      }
    }, reject)
  })
}

function traceReviewStreaming(novelName, body, { onTraceReviewStream } = {}) {
  return new Promise((resolve, reject) => {
    let raw = ''
    sseTraceReview(novelName, body, (evt) => {
      const t = String(evt?.type || '')
      if (t === 'thinking') {
        onTraceReviewStream?.({ thinking: String(evt.message || ''), running: true })
      } else if (t === 'delta') {
        raw += String(evt.delta || '')
        const display = String(evt.display || '').trim() || extractStreamingTraceDisplay(raw) || ''
        onTraceReviewStream?.(buildStreamPatch(raw, display, { running: true }))
      } else if (t === 'done') {
        onTraceReviewStream?.(buildStreamPatch(raw, extractStreamingTraceDisplay(raw) || '', { running: false, done: true }))
        resolve({ data: evt })
      } else if (t === 'error') {
        reject(new Error(String(evt.message || '追踪审阅失败')))
      }
    }, reject)
  })
}

function tracePatchSuggestStreaming(novelName, body, { onTracePatchSuggestStream } = {}) {
  return new Promise((resolve, reject) => {
    let raw = ''
    sseTracePatchSuggest(novelName, body, (evt) => {
      const t = String(evt?.type || '')
      if (t === 'thinking') {
        onTracePatchSuggestStream?.({ thinking: String(evt.message || ''), running: true })
      } else if (t === 'delta') {
        raw += String(evt.delta || '')
        const display = String(evt.display || '').trim() || extractStreamingTraceDisplay(raw) || ''
        onTracePatchSuggestStream?.(buildStreamPatch(raw, display, { running: true }))
      } else if (t === 'done') {
        onTracePatchSuggestStream?.(buildStreamPatch(raw, extractStreamingTraceDisplay(raw) || '', { running: false, done: true }))
        resolve({ data: evt })
      } else if (t === 'error') {
        reject(new Error(String(evt.message || '补录建议生成失败')))
      }
    }, reject)
  })
}

function logicRecheckStreaming(novelName, chapterNum, body, { onLogicStream, workflowId = '' } = {}) {
  return new Promise((resolve, reject) => {
    let raw = ''
    sseRecheckChapterLogic(novelName, chapterNum, {
      ...body,
      workflow_id: String(workflowId || body?.workflow_id || ''),
    }, (evt) => {
      const t = String(evt?.type || '')
      if (t === 'thinking') {
        onLogicStream?.({ thinking: String(evt.message || ''), running: true })
      } else if (t === 'delta') {
        raw += String(evt.delta || '')
        const display = String(evt.display || '').trim() || extractStreamingLogicDisplay(raw) || ''
        onLogicStream?.(buildStreamPatch(raw, display, { running: true }))
      } else if (t === 'done') {
        onLogicStream?.(buildStreamPatch(raw, extractStreamingLogicDisplay(raw) || '', { running: false, done: true }))
        resolve({ data: evt })
      } else if (t === 'error') {
        reject(new Error(String(evt.message || '逻辑检验失败')))
      }
    }, reject)
  })
}

async function generatePlanWithRetry(novelName, body, streamOpts = {}) {
  const useStream = typeof streamOpts.onPlanStream === 'function'
  let lastErr
  for (let attempt = 0; attempt < PLAN_GEN_RETRIES; attempt += 1) {
    try {
      if (useStream) {
        return await generatePlanStreaming(novelName, body, streamOpts)
      }
      return await generateSingleChapterPlan(novelName, body)
    } catch (e) {
      lastErr = e
      const status = e?.response?.status
      const msg = String(e?.message || '')
      const retriable = status === 502 || status === 503 || status === 504 || !status
        || msg.includes('JSON') || msg.includes('有效') || msg.includes('解析')
      if (!retriable || attempt >= PLAN_GEN_RETRIES - 1) break
      if (useStream) {
        streamOpts.onPlanStream?.({
          streamText: '',
          running: true,
          thinking: `解析失败，正在重试（${attempt + 2}/${PLAN_GEN_RETRIES}）…`,
        })
      }
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)))
    }
  }
  const detail = formatHttpErrorMessage(lastErr, '规划生成失败')
  const hint = detail.includes('JSON') || detail.includes('有效')
    ? `${detail}。请稍后点击「重试」；若仍失败，可让 Agent 缩短节拍描述后再试。`
    : `${detail}。请稍后重试。`
  throw new Error(hint)
}

/** 后端 system_action.action → 展示用 task */
export const SYSTEM_ACTION_TASK = {
  write_chapter: 'write',
  generate_plan: 'plan_patch',
  plot_plan_work: 'review',
  refine_chapter: 'refine',
  logic_check: 'logic_check',
  state_update: 'state_update',
  trace_patch: 'trace_patch',
  trace_patch_suggest: 'trace_patch_suggest',
  trace_review: 'trace_review',
  entity_enrich: 'entity_enrich',
  entity_patch: 'entity_patch',
  load_plan_context: 'load_plan_context',
}

export const SYSTEM_ACTION_LABELS = {
  write_chapter: '调用系统写作工作流',
  generate_plan: '调用系统剧情规划',
  plot_plan_work: '调用系统结构规划',
  refine_chapter: '调用系统润色工作流',
  logic_check: '调用系统逻辑检验',
  state_update: '调用系统状态更新',
  trace_patch: '补录状态追踪记录',
  trace_patch_suggest: '调用系统追踪补录建议',
  trace_review: '调用系统追踪审阅',
  entity_enrich: '调用系统实体补全分析',
  entity_patch: '补全实体卡片字段',
  load_plan_context: '读取邻章规划记忆',
}

export function systemActionTask(action) {
  return SYSTEM_ACTION_TASK[String(action || '')] || 'chat'
}

export function systemActionLabel(action) {
  return SYSTEM_ACTION_LABELS[String(action || '')] || String(action || '系统任务')
}

export function buildSystemActionConfirmTitle(action, task) {
  const a = String(action || '')
  if (a === 'write_chapter') return '正文编写'
  if (a === 'generate_plan') return '剧情规划'
  if (a === 'plot_plan_work') return '结构规划'
  if (a === 'refine_chapter') return '正文润色'
  if (a === 'logic_check') return '逻辑检验'
  if (a === 'state_update') return '状态更新'
  if (a === 'trace_patch') return '追踪补录'
  if (a === 'trace_patch_suggest') return '追踪补录建议'
  if (a === 'trace_review') return '追踪审阅'
  if (a === 'entity_enrich') return '实体补全分析'
  if (a === 'entity_patch') return '实体补全'
  if (a === 'load_plan_context') return '读取邻章记忆'
  return taskLabel(task) || '系统任务'
}

/** 执行 load_plan_context：拉取邻章规划卡与状态追踪 */
export async function executeLoadPlanContext(params, ctx) {
  const chapter = ctx?.chapterNum
  if (!chapter) throw new Error('未选择章节')
  const p = params && typeof params === 'object' ? params : {}
  const prevSpan = Math.max(0, Math.min(Number(p.prev_span ?? 3), 10))
  const nextSpan = Math.max(0, Math.min(Number(p.next_span ?? 2), 10))
  const include = Array.isArray(p.include) && p.include.length
    ? p.include
    : ['plan_cards', 'state_traces']
  const r = await loadPlanContext(ctx.novelName, {
    chapter_num: chapter,
    vol_key: ctx.volKey || '',
    prev_span: prevSpan,
    next_span: nextSpan,
    include,
  })
  const data = r?.data || {}
  return {
    context: data.context || {},
    summary: String(data.summary || '').trim(),
  }
}

/**
 * 执行 chapter scope 的 system_action。
 * ctx 由 ChapterAgentChat 注入系统回调与上下文。
 */
export async function executeChapterSystemAction(action, params, ctx) {
  const act = String(action || '').trim()
  const p = params && typeof params === 'object' ? params : {}
  const hint = String(p.user_hint || p.requirement || '').trim()
  const onStep = ctx?.onStep

  const step = (id, label, status, detail = '') => {
    onStep?.({ id, label, status, detail })
  }

  if (act === 'write_chapter') {
    const chapter = ctx?.chapterNum
    if (!chapter) throw new Error('未选择章节')
    ctx.onWriteStart?.()
    if (ctx?.ensurePlotPlan) {
      const ok = await ctx.ensurePlotPlan([chapter])
      if (!ok) {
        ctx.onWriteEnd?.()
        return { cancelled: true }
      }
    }
    step('sys-write', '正文编写', 'running')
    const writeResult = await ctx.onSystemWrite?.(hint)
    if (writeResult?.cancelled) return { cancelled: true }
    step('sys-write', '正文编写', 'done')
    return { applied: true }
  }

  if (act === 'generate_plan') {
    const chapter = ctx?.chapterNum
    if (!chapter || ctx?.volKey == null || ctx?.blockIndex == null) {
      throw new Error('缺少卷/块上下文，无法生成规划')
    }
    step('sys-plan', '剧情规划', 'running')
    const userHint = enrichPlanUserHint(hint, ctx.chatHistory, ctx.loadedPlanContext)
    const neighborCfg = neighborContextConfigForApi(ctx.neighborContextConfig)
    const r = await generatePlanWithRetry(ctx.novelName, {
      vol_key: ctx.volKey,
      block_index: ctx.blockIndex,
      chapter_num: chapter,
      user_hint: userHint,
      loaded_plan_context: ctx.loadedPlanContext || null,
      ...(neighborCfg ? { neighbor_context_config: neighborCfg } : {}),
    }, { onPlanStream: ctx.onPlanStream })
    const card = r?.data?.chapter_card || {}
    step('sys-plan', '剧情规划', 'done')
    await ctx.onApplyPlanFields?.(card)
    return { applied: true, planCard: card }
  }

  if (act === 'refine_chapter') {
    step('sys-refine', '正文润色', 'running')
    await ctx.onSystemRefine?.(hint)
    step('sys-refine', '正文润色', 'done')
    return { applied: false, resultKind: 'refine' }
  }

  if (act === 'logic_check') {
    step('sys-logic', '逻辑检验', 'running')
    let prep = null
    try {
      prep = await ctx.prepareLogicCheck?.()
      if (!prep?.content) throw new Error('无法准备逻辑检验')
      const r = await logicRecheckStreaming(
        ctx.novelName,
        ctx.chapterNum,
        {
          content: prep.content,
          chapter_name: prep.chapter_name || prep.chapterName || '',
          user_hint: hint,
        },
        { onLogicStream: ctx.onLogicStream, workflowId: ctx.activeWorkflowId || '' },
      )
      await ctx.onLogicCheckDone?.(r?.data?.review || null)
    } catch (e) {
      await ctx.onLogicCheckError?.(e)
      throw e
    }
    step('sys-logic', '逻辑检验', 'done')
    return { applied: false, resultKind: 'logic' }
  }

  if (act === 'state_update') {
    step('sys-state', '状态更新', 'running')
    let prep = null
    try {
      prep = await ctx.prepareStateUpdate?.()
      if (!prep?.content) throw new Error('无法准备状态更新')
      const r = await stateUpdateStreaming(
        ctx.novelName,
        ctx.chapterNum,
        {
          content: prep.content,
          chapter_name: prep.chapter_name || prep.chapterName || '',
          user_hint: hint,
        },
        { onStateStream: ctx.onStateStream, workflowId: ctx.activeWorkflowId || '' },
      )
      await ctx.onStateUpdateDone?.(r?.data?.result || null)
    } catch (e) {
      await ctx.onStateUpdateError?.(e)
      throw e
    }
    step('sys-state', '状态更新', 'done')
    return { applied: false, resultKind: 'state' }
  }

  if (act === 'load_plan_context') {
    step('sys-ctx', '读取邻章记忆', 'running')
    const loaded = await executeLoadPlanContext(p, ctx)
    step('sys-ctx', '读取邻章记忆', 'done', loaded.summary)
    return { applied: false, resultKind: 'plan_context', loaded }
  }

  throw new Error(`未知系统动作：${act}`)
}

function plotPlanHistoryFromChat(messages) {
  const out = []
  for (const m of messages || []) {
    if (m.role === 'user' || m.role === 'assistant') {
      const content = String(m.content || '').trim()
      if (content) out.push({ role: m.role, content })
    } else if (m.kind === 'plan_stream' && m.planSummary) {
      out.push({ role: 'assistant', content: `【规划结果】\n${String(m.planSummary).trim()}` })
    } else if (m.kind === 'structure_stream') {
      const body = String(m.summary || m.streamText || '').trim()
      if (body) out.push({ role: 'assistant', content: body })
    }
  }
  return out.slice(-12)
}

function resolvePlotPlanDisplay(streamed, finalMsg) {
  const final = String(finalMsg || '').trim()
  const stream = String(streamed || '').trim()
  if (final && final.length >= 20) return final
  if (stream && stream.length >= 20) return stream
  return final || stream || '规划任务已完成。'
}

/** 调用 chapter-plan/chat 执行卷/块/章结构级规划 */
export function executePlotPlanWork(params, ctx) {
  const hint = String(params?.user_hint || '').trim()
  if (!ctx?.novelName || !ctx?.volKey) {
    return Promise.reject(new Error('缺少卷上下文'))
  }
  const blockIndex = planChatApiBlockIndex(ctx.blockIndex)
  const focusChapter = ctx.chapterNum
  const windowLabel = extractChapterWindowLabel(hint, focusChapter)
  const message = hint || '按当前规划状态执行结构级修改'

  return new Promise((resolve, reject) => {
    let streamed = ''
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    const fail = (err) => {
      if (settled) return
      settled = true
      reject(err)
    }

    const stop = sseChapterPlanChat(
      ctx.novelName,
      {
        vol_key: ctx.volKey,
        block_index: blockIndex,
        message,
        window_label: windowLabel,
        history: plotPlanHistoryFromChat(ctx.chatHistory),
      },
      (evt) => {
        const t = String(evt?.type || '')
        if (t === 'delta' && evt.delta) {
          streamed += String(evt.delta)
          ctx.onStructureStream?.({
            streamText: streamed,
            streamDisplay: extractStreamingPlanDisplay(streamed) || '',
            running: true,
          })
        } else if (t === 'chating') {
          const display = resolvePlotPlanDisplay(streamed, evt.message?.message || '')
          ctx.onStructureStream?.({ streamText: streamed, summary: display, running: false, done: true })
          finish({
            applied: false,
            resultKind: 'structure_chat',
            display,
            scope: 'chat',
          })
        } else if (t === 'work') {
          const display = resolvePlotPlanDisplay(streamed, evt.message?.message || '')
          ctx.onStructureStream?.({ streamText: streamed, summary: display, running: false, done: true })
          finish({
            applied: true,
            resultKind: 'structure_work',
            display,
            scope: evt.scope || 'chapter',
            outline: evt.outline || null,
            volume_outline: evt.volume_outline || null,
            volume_outlines_updated: evt.volume_outlines_updated || null,
            removed_volumes: evt.removed_volumes || null,
            block_outline: evt.block_outline || null,
            block_outlines_updated: evt.block_outlines_updated || null,
            storage_key: evt.storage_key || null,
            cascade_warning: evt.cascade_warning || '',
          })
        } else if (t === 'error') {
          fail(new Error(String(evt.message || '结构规划失败')))
        }
      },
      (err) => fail(err instanceof Error ? err : new Error(String(err?.message || '连接失败'))),
    )
    if (typeof stop === 'function') {
      const stopAndSettle = () => {
        stop()
        fail(cancelledStreamError())
      }
      ctx.registerStop?.(stopAndSettle)
      stop.promise?.then(() => {
        if (!settled) fail(new Error('结构规划连接提前结束，请重试'))
      })
    }
  })
}

/** plan scope：生成章节规划 */
export async function executePlanSystemAction(action, params, ctx) {
  const act = String(action || '').trim()
  const p = params && typeof params === 'object' ? params : {}
  const hint = String(p.user_hint || '').trim()
  const onStep = ctx?.onStep
  const step = (id, label, status, detail = '') => onStep?.({ id, label, status, detail })

  if (act === 'load_plan_context') {
    step('sys-ctx', '读取邻章记忆', 'running')
    const loaded = await executeLoadPlanContext(p, ctx)
    step('sys-ctx', '读取邻章记忆', 'done', loaded.summary)
    return { applied: false, resultKind: 'plan_context', loaded }
  }

  if (act === 'generate_plan') {
    const chapter = ctx?.chapterNum
    if (!chapter || !ctx?.volKey || ctx?.blockIndex == null) {
      throw new Error('缺少卷/块/章上下文，请先选定块与章节')
    }
    step('sys-plan', '剧情规划', 'running')
    const userHint = enrichPlanUserHint(hint, ctx.chatHistory, ctx.loadedPlanContext)
    const neighborCfg = neighborContextConfigForApi(ctx.neighborContextConfig)
    const basePlan = ctx.basePlanDraft && typeof ctx.basePlanDraft === 'object'
      ? ctx.basePlanDraft
      : null
    const r = await generatePlanWithRetry(ctx.novelName, {
      vol_key: ctx.volKey,
      block_index: ctx.blockIndex,
      chapter_num: chapter,
      user_hint: userHint,
      loaded_plan_context: ctx.loadedPlanContext || null,
      ...(basePlan ? { base_plan: basePlan } : {}),
      ...(neighborCfg ? { neighbor_context_config: neighborCfg } : {}),
    }, {
      onPlanStream: ctx.onPlanStream,
      registerStop: ctx.registerStop,
    })
    const card = r?.data?.chapter_card || {}
    step('sys-plan', '剧情规划', 'done')
    await ctx.onApplyPlanFields?.(card)
    return { applied: true, planCard: card }
  }

  if (act === 'plot_plan_work') {
    step('sys-structure', '结构规划', 'running')
    const result = await executePlotPlanWork(p, ctx)
    if (result.outline) await ctx.onOutlineUpdate?.(result.outline)
    if (Array.isArray(result.removed_volumes) && result.removed_volumes.length) {
      await ctx.onVolumesRemoved?.(result.removed_volumes)
    }
    const updated = result.volume_outlines_updated
    if (updated && typeof updated === 'object' && ctx.onVolumeOutlineUpdate) {
      for (const [vk, vo] of Object.entries(updated)) {
        if (vo && typeof vo === 'object') {
          await ctx.onVolumeOutlineUpdate(vk, vo)
        }
      }
    } else if (result.volume_outline) {
      await ctx.onVolumeOutlineUpdate?.(ctx.volKey, result.volume_outline)
    }
    if (result.block_outline) {
      await ctx.onBlockOutlineUpdate?.(result.block_outline, result.storage_key)
    }
    step('sys-structure', '结构规划', 'done')
    return result
  }

  throw new Error(`规划区不支持的动作：${act}`)
}

/** 执行 state / memory scope 的 system_action */
export async function executeScopedSystemAction(action, params, ctx) {
  const act = String(action || '').trim()
  const p = params && typeof params === 'object' ? params : {}
  const hint = String(p.user_hint || p.requirement || '').trim()
  const onStep = ctx?.onStep
  const step = (id, label, status, detail = '') => onStep?.({ id, label, status, detail })

  if (act === 'trace_review') {
    const chapter = Number(p.chapter_num || ctx?.chapterNum)
    if (!chapter || chapter < 1) throw new Error('请先在左侧选择要审阅的章节')
    if (typeof ctx.prepareTraceReview !== 'function') {
      throw new Error('当前上下文无法执行追踪审阅')
    }
    step('sys-trace-review', '追踪审阅', 'running')
    let prep = null
    try {
      prep = await ctx.prepareTraceReview(chapter)
      if (!prep?.content) throw new Error('无法准备追踪审阅（缺少正文）')
      const r = await traceReviewStreaming(
        ctx.novelName,
        {
          chapter_num: chapter,
          content: prep.content,
          chapter_name: prep.chapter_name || prep.chapterName || '',
          user_hint: hint,
        },
        { onTraceReviewStream: ctx.onTraceReviewStream },
      )
      await ctx.onTraceReviewDone?.(r?.data?.review || null, chapter)
    } catch (e) {
      await ctx.onTraceReviewError?.(e, chapter)
      throw e
    }
    step('sys-trace-review', '追踪审阅', 'done')
    return { applied: false, resultKind: 'trace_review', chapterNum: chapter }
  }

  if (act === 'trace_patch_suggest') {
    const chapter = Number(p.chapter_num || ctx?.chapterNum)
    if (!chapter || chapter < 1) throw new Error('请先在左侧选择要分析的章节')
    if (typeof ctx.prepareTraceReview !== 'function') {
      throw new Error('当前上下文无法执行补录建议分析')
    }
    step('sys-trace-patch-suggest', '追踪补录建议', 'running')
    let prep = null
    let suggestionsOut = []
    try {
      prep = await ctx.prepareTraceReview(chapter)
      if (!prep?.content) throw new Error('无法准备补录建议分析（缺少正文）')
      const r = await tracePatchSuggestStreaming(
        ctx.novelName,
        {
          chapter_num: chapter,
          content: prep.content,
          chapter_name: prep.chapter_name || prep.chapterName || '',
          user_hint: hint,
        },
        { onTracePatchSuggestStream: ctx.onTracePatchSuggestStream },
      )
      const data = r?.data || {}
      suggestionsOut = Array.isArray(data.trace_suggestions) ? data.trace_suggestions : []
      await ctx.onTracePatchSuggestDone?.({
        review: data.review || '',
        traceSuggestions: suggestionsOut,
        chapterNum: chapter,
      })
    } catch (e) {
      await ctx.onTracePatchSuggestError?.(e, chapter)
      throw e
    }
    step('sys-trace-patch-suggest', '追踪补录建议', 'done')
    return {
      applied: false,
      resultKind: 'trace_patch_suggest',
      chapterNum: chapter,
      traceSuggestions: suggestionsOut,
    }
  }

  if (act === 'state_update') {
    if (typeof ctx.prepareStateUpdate !== 'function') {
      throw new Error('当前上下文无法更新状态')
    }
    step('sys-state', '状态更新', 'running')
    let prep = null
    try {
      prep = await ctx.prepareStateUpdate()
      if (!prep?.content) throw new Error('无法准备状态更新')
      const chapter = Number(ctx.chapterNum)
      if (!chapter || chapter < 1) throw new Error('缺少章节号，无法更新状态')
      const r = await stateUpdateStreaming(
        ctx.novelName,
        chapter,
        {
          content: prep.content,
          chapter_name: prep.chapter_name || prep.chapterName || '',
          user_hint: hint,
        },
        { onStateStream: ctx.onStateStream, workflowId: ctx.activeWorkflowId || '' },
      )
      await ctx.onStateUpdateDone?.(r?.data?.result || null, chapter)
    } catch (e) {
      await ctx.onStateUpdateError?.(e)
      throw e
    }
    step('sys-state', '状态更新', 'done')
    return { applied: true, resultKind: 'state' }
  }

  if (act === 'entity_enrich') {
    const entityId = String(p.entity_id || ctx?.entityId || '').trim()
    if (!entityId) throw new Error('请先选择实体')
    step('sys-entity-enrich', '实体补全分析', 'running')
    try {
      const prevSpan = Math.max(0, Math.min(Number(p.prev_span ?? ctx?.entityContextPrevSpan ?? 2), 5))
      const r = await entityEnrichStreaming(
        ctx.novelName,
        {
          entity_id: entityId,
          entity_type: p.entity_type || ctx?.entityType || 'characters',
          prev_span: prevSpan,
          user_hint: hint,
        },
        { onEntityEnrichStream: ctx.onEntityEnrichStream },
      )
      await ctx.onEntityEnrichDone?.(r?.data?.review || null, entityId)
    } catch (e) {
      await ctx.onEntityEnrichError?.(e, entityId)
      throw e
    }
    step('sys-entity-enrich', '实体补全分析', 'done')
    return { applied: false, resultKind: 'entity_enrich', entityId }
  }

  if (act === 'entity_patch') {
    const entityId = String(p.entity_id || ctx?.entityId || '').trim()
    const entityFields = p.entity_fields && typeof p.entity_fields === 'object' ? p.entity_fields : {}
    if (!entityId) throw new Error('缺少 entity_id')
    if (!Object.keys(entityFields).length) throw new Error('缺少 entity_fields')
    if (typeof ctx.onAgentEntityPatch !== 'function') {
      throw new Error('当前上下文无法执行实体补全')
    }
    step('sys-entity-patch', '实体补全', 'running')
    const result = await ctx.onAgentEntityPatch({
      entity_id: entityId,
      entity_type: p.entity_type || ctx?.entityType || 'characters',
      entity_fields: entityFields,
      user_hint: hint,
    })
    step('sys-entity-patch', '实体补全', 'done')
    return { applied: true, resultKind: 'entity_patch', entityPatch: result }
  }

  throw new Error(`当前区域不支持：${act}`)
}
