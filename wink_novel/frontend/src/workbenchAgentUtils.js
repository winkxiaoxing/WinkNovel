/** 工作台 Agent：澄清对话 + system_action 调度 */

import {
  buildSystemActionConfirmTitle,
  systemActionLabel,
  systemActionTask,
} from './workbenchSystemActions'
import { resolveAgentStreamDisplayText } from './streamDisplayUtils'
import { formatApiErrorMessage } from './features/workflow/workflowApiError'
import { isBatchChapterPlanRequest } from './workbenchPlanRouting'

export const TASK_LABELS = {
  chat: '对话',
  write: '正文编写',
  refine: '润色',
  logic_check: '逻辑检验',
  state_update: '状态更新',
  plan_patch: '剧情规划',
  plot_plan_work: '结构规划',
  load_plan_context: '读取邻章记忆',
  chapter_analysis: '章节分析',
  plot_analysis: '剧情分析',
  review: '规划审阅',
  trace_review: '追踪审阅',
  trace_patch: '追踪补录',
  entity_enrich: '实体补全分析',
  entity_patch: '实体维护',
  consistency_check: '一致性检查',
}

export function taskLabel(task) {
  return TASK_LABELS[task] || task || '任务'
}

export function resolveStreamDisplay(evt, fallbackChunks) {
  const display = String(evt?.display ?? '').trim()
  if (display) return display
  const raw = String(fallbackChunks || '')
  const extracted = resolveAgentStreamDisplayText(raw, 'generic')
  return extracted || raw
}

export function buildFillBackPreview(content, max = 120) {
  const s = String(content || '').trim()
  if (s.length <= max) return s
  return `${s.slice(0, max)}…`
}

/**
 * 解析后端 task meta → 前端动作状态
 * - clarifying / awaiting_input：仅对话
 * - ready + system_action：待用户确认后调用系统工作流
 */
export function normalizeAgentMeta(meta = {}, _scope = 'chapter') {
  const task = meta.task || 'chat'
  const action = meta.agent_action || {}
  const systemAction = meta.system_action || null

  const questions = Array.isArray(action.questions)
    ? action.questions.filter(Boolean)
    : Array.isArray(meta.questions)
      ? meta.questions.filter(Boolean)
      : []

  const status = action.status || meta.phase || 'clarifying'
  const needsInput = status === 'awaiting_input' || (questions.length > 0 && status !== 'ready')
  const needsExecute = !needsInput && Boolean(systemAction?.action) && (
    status === 'ready' || action.kind === 'execute_system'
  )

  const execTask = systemAction?.action ? systemActionTask(systemAction.action) : task

  return {
    phase: meta.phase || (needsExecute ? 'ready' : 'clarifying'),
    task,
    taskLabel: meta.task_label || taskLabel(task),
    systemAction,
    needsInput,
    needsExecute,
    confirmTitle: action.confirm_title
      || buildSystemActionConfirmTitle(systemAction?.action, execTask),
    confirmSummary: action.confirm_summary
      || (systemAction?.action
        ? `${systemActionLabel(systemAction.action)}${systemAction.params?.user_hint
          ? `\n诉求：${systemAction.params.user_hint}` : ''}`
        : ''),
    questions,
  }
}

const ROUTING_CONFIDENCE_LABEL = {
  high: '高置信',
  medium: '中置信',
  low: '低置信 · 待裁决',
}

export function buildRoutingCard(routing) {
  if (!routing || !routing.primary) return null
  const primary = routing.primary
  const others = (routing.candidates || []).filter((c) => c.name !== primary.name)
  const lines = []
  if (Array.isArray(routing.plan) && routing.plan.length) {
    lines.push('澄清/执行计划：')
    routing.plan.forEach((step, i) => lines.push(`${i + 1}. ${step}`))
  }
  if (others.length) {
    lines.push(`备选：${others.map((c) => c.label).join('、')}`)
  }
  return {
    id: 'routing-card',
    title: `🧭 意图 · ${primary.label}`,
    statusText: ROUTING_CONFIDENCE_LABEL[routing.confidence] || routing.confidence || '',
    done: true,
    body: lines.join('\n'),
  }
}

/** 步骤列表 → 聊天区工作动态文案 */
export function formatStepsWorkLog(steps, heading = '') {
  if (!Array.isArray(steps) || steps.length === 0) return ''
  const lines = steps.map((s) => {
    const icon = s.status === 'done' ? '✓' : s.status === 'error' ? '✕' : '◌'
    const detail = s.detail ? ` — ${s.detail}` : ''
    return `${icon} ${s.label}${detail}`
  })
  return heading ? `${heading}\n${lines.join('\n')}` : lines.join('\n')
}

/** 摘要/问题是否已出现在最后一条 AI 回复中（避免重复展示） */
export function contentAlreadyInLastAssistant(messages, text) {
  const snippet = String(text || '').trim()
  if (!snippet || snippet.length < 8) return false
  const lastAssist = [...(messages || [])].reverse().find((m) => m.role === 'assistant')
  const body = String(lastAssist?.content || '')
  if (!body) return false
  const head = snippet.slice(0, Math.min(48, snippet.length))
  return body.includes(head)
}

export function questionsAlreadyInLastAssistant(messages, questions = []) {
  if (!Array.isArray(questions) || questions.length === 0) return false
  return questions.every((q) => contentAlreadyInLastAssistant(messages, q))
}

function entityNames(items, nameKey = '名称') {
  if (!Array.isArray(items)) return []
  return items
    .map((item) => {
      if (typeof item === 'string') return String(item).trim()
      if (!item || typeof item !== 'object') return ''
      return String(item[nameKey] || item.姓名 || item.名称 || '').trim()
    })
    .filter(Boolean)
}

function dictKeys(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return []
  return Object.keys(obj).map((k) => String(k || '').trim()).filter(Boolean)
}

/** 状态更新结果 → 聊天区摘要 */
export function formatStateUpdateForChat(result) {
  if (!result || typeof result !== 'object') return '状态更新完成，暂无详细结果。'
  const plot = result.当前剧情 && typeof result.当前剧情 === 'object' ? result.当前剧情 : {}
  const lines = ['状态更新完成']
  const trend = String(plot.故事走向 || plot.主线 || '').trim()
  const place = String(plot.当前地点 || plot.地点 || '').trim()
  if (trend) lines.push(`故事走向：${trend}`)
  if (place) lines.push(`当前地点：${place}`)

  const arcs = Array.isArray(plot.活跃剧情弧) ? plot.活跃剧情弧 : []
  if (arcs.length) {
    const arcPreview = arcs.slice(0, 3).map((arc) => {
      const name = String(arc?.弧段名 || '').trim()
      const progress = String(arc?.进度 || '').trim()
      if (!name) return ''
      if (!progress) return name
      const short = progress.length > 24 ? `${progress.slice(0, 24)}…` : progress
      return `${name}：${short}`
    }).filter(Boolean)
    if (arcPreview.length) {
      lines.push(`活跃剧情弧（${arcs.length}）：${arcPreview.join('；')}`)
    }
  }

  const charUpdates = dictKeys(result.角色状态更新)
  const charUpdateSet = new Set(charUpdates)
  if (charUpdates.length) {
    const preview = charUpdates.slice(0, 5).join('、')
    lines.push(`角色更新（${charUpdates.length}）：${preview}${charUpdates.length > 5 ? '…' : ''}`)
  }

  const entityBucket = result.新增实体 && typeof result.新增实体 === 'object' ? result.新增实体 : {}
  const rawNewCharNames = [
    ...entityNames(result.新增角色, '姓名'),
    ...entityNames(entityBucket.角色, '姓名'),
  ]
  const newCharNames = [...new Set(rawNewCharNames)].filter((name) => !charUpdateSet.has(name))
  if (newCharNames.length) {
    lines.push(`新增角色（${newCharNames.length}）：${newCharNames.slice(0, 5).join('、')}${newCharNames.length > 5 ? '…' : ''}`)
  }

  const entityTypes = [
    ['物品', '物品状态更新'],
    ['地点', '地点状态更新'],
    ['阵营', '阵营状态更新'],
    ['秘闻', '秘闻状态更新'],
  ]
  entityTypes.forEach(([label, updateKey]) => {
    const created = entityNames(entityBucket[label])
    const updated = dictKeys(result[updateKey])
    if (created.length) {
      lines.push(`新增${label}（${created.length}）：${created.slice(0, 4).join('、')}${created.length > 4 ? '…' : ''}`)
    }
    if (updated.length) {
      lines.push(`${label}状态（${updated.length}）：${updated.slice(0, 4).join('、')}${updated.length > 4 ? '…' : ''}`)
    }
  })

  const openingRefs = result.本章开篇参考 && typeof result.本章开篇参考 === 'object'
    ? result.本章开篇参考
    : {}
  const anchorStates = Array.isArray(openingRefs.关键遗留状态) ? openingRefs.关键遗留状态 : []
  if (anchorStates.length) {
    lines.push(`下章锚点（${anchorStates.length} 条）`)
  }

  const foreshadow = result.伏笔变更 && typeof result.伏笔变更 === 'object' ? result.伏笔变更 : {}
  const fAdd = Array.isArray(foreshadow.新增) ? foreshadow.新增.length : 0
  const fAct = Array.isArray(foreshadow.激活) ? foreshadow.激活.length : 0
  const fResolve = Array.isArray(foreshadow.回收) ? foreshadow.回收.length : 0
  if (fAdd + fAct + fResolve > 0) {
    lines.push(`伏笔：新增 ${fAdd} · 激活 ${fAct} · 回收 ${fResolve}`)
  }

  const lifecycle = result.生命周期变更 && typeof result.生命周期变更 === 'object'
    ? result.生命周期变更
    : {}
  const resolved = Array.isArray(lifecycle.转为resolved) ? lifecycle.转为resolved.length : 0
  const cooling = Array.isArray(lifecycle.转为cooling) ? lifecycle.转为cooling.length : 0
  if (resolved + cooling > 0) {
    lines.push(`生命周期：终结 ${resolved} · 冷却 ${cooling}`)
  }

  if (lines.length === 1) return '状态更新完成，详见上方原始输出。'
  return lines.join('\n')
}

/** 逻辑检验结果 → 聊天区摘要 */
export function formatLogicReviewForChat(review) {
  if (!review || typeof review !== 'object') return '检验完成，暂无详细结果。'
  const verdict = String(review.verdict || review.判定 || '—').trim()
  const issues = Array.isArray(review.问题列表) ? review.问题列表 : []
  const lines = [`判定：${verdict}`]
  if (!issues.length) {
    lines.push('未发现明显问题。')
    return lines.join('\n')
  }
  lines.push(`共 ${issues.length} 项问题：`)
  issues.slice(0, 6).forEach((item, i) => {
    const sev = String(item?.严重程度 || '').trim()
    const typ = String(item?.问题类型 || '').trim()
    const desc = String(item?.具体描述 || item?.描述 || '').trim()
    const head = [typ, sev].filter(Boolean).join(' · ')
    lines.push(`${i + 1}. ${head ? `[${head}] ` : ''}${desc || '（无描述）'}`)
  })
  if (issues.length > 6) lines.push(`… 另有 ${issues.length - 6} 项，详见编辑器逻辑检验面板`)
  return lines.join('\n')
}

/** 系统动作执行完成 → 写入会话历史的 assistant 摘要（供后续轮次识别已执行） */
export function buildExecutionSummaryMessage(action, _hint = '', extra = {}) {
  const act = String(action || '').trim()
  if (act === 'refine_chapter') {
    const wc = extra.wordCount > 0 ? `（约 ${extra.wordCount} 字）` : ''
    return [
      `✓ 系统润色已完成${wc}。润色稿已在对话区展示，可「对比查看」或「采用润色稿」。`,
      '若需再次润色，请说明与上次不同的侧重点；否则无需重复执行。',
    ].join('\n')
  }
  if (act === 'write_chapter') {
    return '✓ 系统正文编写已完成。'
  }
  if (act === 'generate_plan') {
    return '✓ 系统剧情规划已完成，规划字段已回填到章节规划卡。'
  }
  if (act === 'plot_plan_work') {
    const applied = extra.applied !== false
    const suffix = applied
      ? '卷/块/章级修改已落盘'
      : '本次为讨论回复，详见上方结构规划结果；需写回请说「执行写回」'
    return `✓ 系统结构规划已完成（${suffix}）。`
  }
  if (act === 'logic_check') {
    return '✓ 系统逻辑检验已完成，结果见上方检验摘要。'
  }
  if (act === 'state_update') {
    return '✓ 系统状态更新已完成，本章状态记忆已同步。'
  }
  if (act === 'trace_patch') {
    const n = Number(extra.appliedCount) || 0
    const ch = extra.chapterNum ? `第 ${extra.chapterNum} 章` : '本章'
    return `✓ 追踪补录已完成，${ch}共落盘 ${n} 项补录。`
  }
  if (act === 'load_plan_context') {
    const range = String(extra.rangeLabel || extra.summary || '').trim()
    const planN = Number(extra.planCount) || 0
    const traceN = Number(extra.traceCount) || 0
    const detail = range
      ? `${range}（${planN} 条规划、${traceN} 条状态追踪）`
      : `（${planN} 条规划、${traceN} 条状态追踪）`
    return `✓ 邻章规划记忆已加载：${detail}。后续对话与 generate_plan 将自动引用。`
  }
  return ''
}

/** 已加载邻章记忆 → 文本摘要（供 generate_plan user_hint 补强） */
export function formatLoadedPlanContextText(ctx) {
  if (!ctx || typeof ctx !== 'object') return ''
  const lines = []
  const range = String(ctx.读取范围 || '').trim()
  if (range) lines.push(`读取范围：${range}`)
  const cards = Array.isArray(ctx.邻章规划记忆) ? ctx.邻章规划记忆 : []
  cards.forEach((card) => {
    if (!card || typeof card !== 'object') return
    const num = String(card.章节号 || '').trim()
    const plot = String(card.本章剧情 || card.说明 || '').trim()
    const hook = String(card.章末钩子 || '').trim()
    if (!plot && !hook) return
    lines.push(`【${num || '邻章'}】${plot}${hook ? `\n章末钩子：${hook}` : ''}`)
  })
  const traces = Array.isArray(ctx.邻章状态追踪) ? ctx.邻章状态追踪 : []
  traces.forEach((t) => {
    if (!t || typeof t !== 'object') return
    const chap = t.chapter || t.章节号
    const ts = t.trace_summary && typeof t.trace_summary === 'object' ? t.trace_summary : {}
    const main = String(ts.主线 || '').trim()
    const hooks = Array.isArray(ts.遗留钩子) ? ts.遗留钩子.filter(Boolean).join('；') : ''
    if (!main && !hooks) return
    lines.push(`【第${chap}章状态】${main}${hooks ? `\n遗留：${hooks}` : ''}`)
  })
  return lines.join('\n\n').trim()
}

export function buildPlanContextLoadSummary(ctx, fallback = '') {
  if (!ctx || typeof ctx !== 'object') return fallback
  const stats = ctx.章数统计 && typeof ctx.章数统计 === 'object' ? ctx.章数统计 : {}
  const range = String(ctx.读取范围 || '').trim()
  const planN = Number(stats.规划卡数) || 0
  const traceN = Number(stats.状态追踪数) || 0
  if (range) return `${range}：${planN} 条规划卡、${traceN} 条状态追踪`
  return fallback
}

/** 邻章上下文加载默认配置（0+0 = 仅 Layer 0 承接上章） */
export const DEFAULT_NEIGHBOR_CONTEXT_CONFIG = {
  prev_span: 0,
  next_span: 0,
  include_plan: true,
  include_traces: true,
}

export function normalizeNeighborContextConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  return {
    prev_span: Math.max(0, Math.min(Number(src.prev_span ?? 0) || 0, 10)),
    next_span: Math.max(0, Math.min(Number(src.next_span ?? 0) || 0, 10)),
    include_plan: src.include_plan !== false,
    include_traces: src.include_traces !== false,
  }
}

export function isNeighborContextConfigActive(cfg) {
  const n = normalizeNeighborContextConfig(cfg)
  if (!n.include_plan && !n.include_traces) return false
  return n.prev_span > 0 || n.next_span > 0
}

/** 传给后端的邻章配置；未启用时返回 null */
export function neighborContextConfigForApi(cfg) {
  const n = normalizeNeighborContextConfig(cfg)
  if (!isNeighborContextConfigActive(n)) return null
  return {
    prev_span: n.prev_span,
    next_span: n.next_span,
    include_plan: n.include_plan,
    include_traces: n.include_traces,
  }
}

export function formatNeighborContextMeta(cfg) {
  const n = normalizeNeighborContextConfig(cfg)
  if (!isNeighborContextConfigActive(n)) {
    return '仅承接上章'
  }
  const parts = []
  if (n.prev_span) parts.push(`前${n.prev_span}`)
  if (n.next_span) parts.push(`后${n.next_span}`)
  const span = parts.join('') || '邻章'
  const types = []
  if (n.include_plan) types.push('规划')
  if (n.include_traces) types.push('追踪')
  return `${span}·${types.join('+')}`
}

/** 实体正文上下文：解析最新出场锚点章 */
export function resolveEntityAnchorChapter(entityCard) {
  if (!entityCard || typeof entityCard !== 'object') return 0
  const timeline = Array.isArray(entityCard.timeline) ? entityCard.timeline : []
  const appearanceChs = timeline
    .map((row) => Number(row?.chapter))
    .filter((n) => n > 0)
  const candidates = [...appearanceChs]
  const last = Number(entityCard.last_appearance) || 0
  const first = Number(entityCard.first_appearance) || 0
  if (last > 0) candidates.push(last)
  if (first > 0) candidates.push(first)
  return candidates.length ? Math.max(...candidates) : 0
}

/** 实体正文上下文：格式化读取范围摘要 */
export function formatEntityContextRange(entityCard, prevSpan = 2) {
  const anchor = resolveEntityAnchorChapter(entityCard)
  if (anchor < 1) return '待选实体'
  const span = Math.max(0, Math.min(Number(prevSpan) || 0, 5))
  const start = Math.max(1, anchor - span)
  if (start < anchor) return `读第${start}–${anchor}章`
  return `读第${anchor}章`
}

/** 从聊天记录提取 Agent 讨论结论，供系统工作流 user_hint 补强 */
export function buildAgentDiscussionContext(messages, maxChars = 5000) {
  const lines = []
  for (const m of messages || []) {
    if (m.role === 'user') {
      const t = String(m.content || '').trim()
      if (t) lines.push(`用户：${t}`)
    } else if (m.role === 'assistant') {
      const t = String(m.content || '').trim()
      if (t) lines.push(`助手：${t}`)
    } else if (m.kind === 'logic_stream' && m.logicSummary) {
      lines.push(`【逻辑检验摘要】\n${String(m.logicSummary).trim()}`)
    } else if (m.kind === 'state_stream' && m.stateSummary) {
      lines.push(`【状态更新摘要】\n${String(m.stateSummary).trim()}`)
    } else if (m.kind === 'trace_review_stream' && (m.reviewSummary || m.streamText)) {
      lines.push(`【追踪审阅报告】\n${String(m.reviewSummary || m.streamText).trim()}`)
    } else if (m.kind === 'trace_patch_suggest_stream' && (m.streamText || (m.traceSuggestions || []).length)) {
      const sugCount = (m.traceSuggestions || []).length
      const tag = m.applied ? `已落盘 ${m.appliedCount || sugCount} 项` : `共 ${sugCount} 项待确认`
      lines.push(`【追踪补录建议 · ${tag}】\n${String(m.streamText || '').trim()}`)
    } else if (m.kind === 'plan_stream' && m.planSummary) {
      lines.push(`【规划结果】\n${String(m.planSummary).trim()}`)
    } else if (m.kind === 'result') {
      const body = String(m.content || '').trim()
      if (body) {
        const title = m.title ? `【${m.title}】` : '【系统结果】'
        lines.push(`${title}\n${body}`)
      }
    }
  }
  const joined = lines.join('\n\n')
  if (joined.length <= maxChars) return joined
  return joined.slice(-maxChars)
}

/** 系统动作执行前：将 Agent 对话结论并入 user_hint */
export function enrichSystemUserHint(hint, messages, action = '') {
  const base = String(hint || '').trim()
  const discuss = buildAgentDiscussionContext(messages)
  if (!discuss) return base
  const actionLabel = systemActionLabel(action) || '系统动作'
  const parts = [`【Agent 对话结论（${actionLabel}）】\n${discuss}`]
  if (base) parts.push(`【执行备注】\n${base}`)
  return parts.join('\n\n')
}

/** 将聊天区消息转为发给后端的 history（含系统执行结果摘要） */
export function buildChatHistoryForAgent(messages) {
  const out = []
  for (const m of messages || []) {
    if (m.role === 'user' || m.role === 'assistant') {
      const content = String(m.content || '').trim()
      if (content) out.push({ role: m.role, content })
      continue
    }
    if (m.kind === 'logic_stream' && m.logicSummary) {
      out.push({ role: 'assistant', content: `【逻辑检验结果】\n${String(m.logicSummary).trim()}` })
      continue
    }
    if (m.kind === 'state_stream' && m.stateSummary) {
      out.push({ role: 'assistant', content: `【状态更新结果】\n${String(m.stateSummary).trim()}` })
      continue
    }
    if (m.kind === 'trace_patch_suggest_stream' && (m.streamText || (m.traceSuggestions || []).length)) {
      const sugCount = (m.traceSuggestions || []).length
      const tag = m.applied ? `已落盘 ${m.appliedCount || sugCount} 项` : `共 ${sugCount} 项待确认`
      out.push({
        role: 'assistant',
        content: `【追踪补录建议 · ${tag}】\n${String(m.streamText || '').trim()}`,
      })
      continue
    }
    if (m.kind === 'trace_review_stream' && (m.reviewSummary || m.streamText)) {
      out.push({
        role: 'assistant',
        content: `【追踪审阅报告】\n${String(m.reviewSummary || m.streamText).trim()}`,
      })
      continue
    }
    if (m.kind === 'plan_stream' && m.planSummary) {
      out.push({ role: 'assistant', content: `【规划结果】\n${String(m.planSummary).trim()}` })
      continue
    }
    if (m.kind === 'result') {
      const body = String(m.content || '').trim()
      if (!body) continue
      const title = m.title ? `【${m.title}】\n` : ''
      out.push({ role: 'assistant', content: `${title}${body}` })
    }
  }
  return out.slice(-40)
}

const AFFIRMATIVE_RE = /^(确认|可以|好的|好|行|开始|执行|就这样|没问题|ok|yes|go|继续|生成|来吧|搞吧|做吧|上吧|落盘|写回)[。.!！?？~\s]*$/i
const LOGIC_RECHECK_RE = /^(?:再次|重新|再)(?:执行|跑|做)?(?:一次)?(?:逻辑)?检验[。.!！?？~\s]*$|^(?:执行|跑|做)(?:一次)?逻辑检验[。.!！?？~\s]*$/i
const DIRECTION_CHOICE_RE = /^(?:(?:方向)?[AaBbCc一二三123]|第[一二三1-3]|选[一二三123第]|方向[AaBbCc一二三123]|第一个?|第二个?|第三个?|按方向[ABCabc一二三123]|直接按照方向[ABCabc一二三123])[。.!！?？~\s]*$|^(?:直接)?(?:按照|按)?方向\s*[ABCabc][。.!！?？~\s]*$/i

/** 用户是否明确要求（重新）执行逻辑检验 */
export function isLogicRecheckRequest(text) {
  const s = String(text || '').trim()
  if (!s || s.length > 32) return false
  if (LOGIC_RECHECK_RE.test(s)) return true
  if (/^(?:再次|重新|再).{0,6}检验/.test(s)) return true
  return false
}

/** 用户是否在明确确认执行（而非继续讨论） */
export function isAffirmativeUserMessage(text) {
  const s = String(text || '').trim()
  if (!s || s.length > 24) return false
  if (AFFIRMATIVE_RE.test(s)) return true
  if (/^(确认|可以|开始|执行|生成).{0,8}$/.test(s)) return true
  // 选项确认：在助手给出 A/B 方案后，用户回复单字母
  if (/^[AaBbCc1-3][。.!！?？~\s]*$/.test(s)) return true
  return false
}

/** 用户是否在选定剧情方向 */
export function isDirectionChoiceMessage(text) {
  const s = String(text || '').trim()
  if (!s || s.length > 16) return false
  return DIRECTION_CHOICE_RE.test(s)
}

/** 从聊天记录提取规划讨论摘要，供 generate_plan 的 user_hint 补强 */
export function buildPlanDiscussionContext(messages, maxChars = 6000) {
  const lines = []
  for (const m of messages || []) {
    if (m.role === 'user') {
      const t = String(m.content || '').trim()
      if (t) lines.push(`用户：${t}`)
    } else if (m.role === 'assistant') {
      const t = String(m.content || '').trim()
      if (t && (t.includes('方向') || t.includes('节拍') || t.includes('规划') || t.includes('剧情') || t.length > 80)) {
        lines.push(`助手：${t}`)
      }
    } else if (m.kind === 'result' && m.title === '规划结果') {
      lines.push(`【已有规划】\n${String(m.content || '').trim()}`)
    }
  }
  const joined = lines.join('\n\n')
  if (joined.length <= maxChars) return joined
  return joined.slice(-maxChars)
}

const MULTI_VOLUME_PLAN_RE = /五卷|全部卷|所有卷|全卷|各卷|卷间|多卷|完全版|标准版|深度版|轻量版|因果锁链|反派阶梯|世界法则|情绪锚点|卷故事.*优化|优化.*卷/
const VOL_STRUCTURE_RE = /完善.*卷|卷级规划|本卷故事|主欲望层|情绪锚点|卷末期待|主角等级变化|主角处境|分块结构|写回系统|优化.*卷结构/
const BLOCK_STRUCTURE_RE = /完善.*块|块故事|块目标|块冲突|关键事件|块标题|块纲|章节跨度|跨越章节|对应章节|修改本块|调整本块/

function _extractTargetChapterFromText(text) {
  const s = String(text || '')
  const m = s.match(/第\s*(\d+)\s*章/)
  return m ? parseInt(m[1], 10) : null
}

/** 中间栏「AI 填写」→ 预填右侧 Agent 输入框（含层级上下文，避免卷/块/章割裂） */
export const PLAN_AGENT_PROMPTS = {
  vol: [
    '请完善本卷卷级规划并写回系统。',
    '须检查并补齐：本卷故事、主欲望层、主角等级变化、主角处境变化、卷末期待位、情绪锚点。',
    '若分块结构需调整，请同步更新各块的块标题、对应章节、块故事、块目标、块冲突、关键事件、主角修为锚点。',
    '原则：卷是全书大弧；各块须作为本卷故事的分段弧度，块间承上启下、节奏递进。',
  ].join('\n'),
  block: [
    '请完善当前剧情块规划并写回系统。',
    '须检查并补齐：块标题、对应章节、块故事、块目标、块冲突、关键事件、主角修为锚点。',
    '原则：块是本卷故事的一段弧度，须承接卷级本卷故事；块内各章将是这段弧度的过程展开。',
  ].join('\n'),
  chapter: (chapterNum) => [
    `请完善第 ${chapterNum} 章剧情规划并写回系统。`,
    '须检查并补齐：章节名称、本章剧情、本章目标、主角修为变化、关键事件、场景设定、冲突、伏笔、章末钩子。',
    '原则：章是块故事弧内的具体过程，须承接块故事/块目标，并与前后章连贯。',
  ].join('\n'),
}

function clipPlanText(text, max = 320) {
  const s = String(text || '').trim()
  if (!s) return ''
  return s.length <= max ? s : `${s.slice(0, max)}…`
}

/**
 * 为 AI 填写预填提示词附加层级上下文快照
 */
export function buildPlanAgentPrompt(level, ctx = {}) {
  const {
    volKey = '',
    volTitle = '',
    volStruct = {},
    currentVo = {},
    currentBlock = null,
    blockIndex = null,
    chapterNum = null,
    blockOutlines = {},
    blockChapters = [],
    chDraft = {},
  } = ctx

  let base = ''
  if (level === 'chapter' && chapterNum) {
    base = PLAN_AGENT_PROMPTS.chapter(chapterNum)
  } else if (level === 'vol' || level === 'block') {
    base = PLAN_AGENT_PROMPTS[level]
  }
  if (!base) return ''

  const parts = [base]
  const volName = String(currentVo?.卷名 || volStruct?.卷名 || volTitle || volKey).trim()
  const volStory = String(
    currentVo?.卷故事 || volStruct?.本卷故事 || currentVo?.本卷故事 || '',
  ).trim()

  if (volName || volStory) {
    parts.push([
      '【卷级上下文】',
      volName ? `卷：${volName}` : '',
      volStory ? `本卷故事弧：${clipPlanText(volStory, 400)}` : '（本卷故事尚未填写）',
    ].filter(Boolean).join('\n'))
  }

  const blocks = Array.isArray(currentVo?.卷剧情块) ? currentVo.卷剧情块 : []
  if (level === 'vol' && blocks.length > 0) {
    const lines = blocks.map((b, i) => {
      const t = String(b?.块标题 || b?.对应章节 || `块${i + 1}`).trim()
      const s = clipPlanText(b?.块故事, 100)
      return `- ${t}${s ? `：${s}` : '（块故事待填）'}`
    })
    parts.push(`【本卷各块概览】\n${lines.join('\n')}`)
  }

  if ((level === 'block' || level === 'chapter') && currentBlock) {
    const bi = blockIndex ?? 0
    const blockTitle = String(currentBlock.块标题 || `块${bi + 1}`).trim()
    const blockStory = String(currentBlock.块故事 || '').trim()
    parts.push([
      '【当前块上下文】',
      `块：${blockTitle}（${String(currentBlock.对应章节 || '').trim() || '章节范围待填'}）`,
      blockStory ? `块故事弧：${clipPlanText(blockStory, 360)}` : '（块故事尚未填写）',
      String(currentBlock.块目标 || '').trim() ? `块目标：${clipPlanText(currentBlock.块目标, 160)}` : '',
    ].filter(Boolean).join('\n'))

    const siblingLines = blocks
      .map((b, i) => ({ b, i }))
      .filter(({ i }) => i !== bi)
      .map(({ b, i }) => {
        const t = String(b?.块标题 || b?.对应章节 || `块${i + 1}`).trim()
        const s = clipPlanText(b?.块故事, 80)
        return `- ${t}${s ? `：${s}` : ''}`
      })
    if (siblingLines.length) {
      parts.push(`【同卷其它块】\n${siblingLines.join('\n')}`)
    }
  }

  if (level === 'chapter' && chapterNum) {
    const nums = blockChapters.length ? blockChapters : [Number(chapterNum)]
    const idx = nums.indexOf(Number(chapterNum))
    const prevN = idx > 0 ? nums[idx - 1] : null
    const nextN = idx >= 0 && idx < nums.length - 1 ? nums[idx + 1] : null

    const prevCard = prevN ? _pickChapterPlanCard(blockOutlines, prevN) : null
    const nextCard = nextN ? _pickChapterPlanCard(blockOutlines, nextN) : null
    const curPlot = String(chDraft?.本章剧情 || '').trim()

    const neighborLines = []
    if (prevCard) {
      neighborLines.push(
        `上一章（第${prevN}章）：${clipPlanText(prevCard.本章剧情 || prevCard.本章目标, 120)}`,
      )
    }
    if (nextCard) {
      neighborLines.push(
        `下一章（第${nextN}章）：${clipPlanText(nextCard.本章剧情 || nextCard.本章目标, 120)}`,
      )
    }
    if (neighborLines.length) {
      parts.push(`【块内邻章】\n${neighborLines.join('\n')}`)
    }
    if (curPlot) {
      parts.push(`【本章已有草稿】\n${clipPlanText(curPlot, 280)}`)
    }
  }

  return parts.join('\n\n')
}

function _pickChapterPlanCard(blockOutlines, chapterNum) {
  if (!blockOutlines || typeof blockOutlines !== 'object') return null
  for (const bo of Object.values(blockOutlines)) {
    const list = Array.isArray(bo?.章节列表) ? bo.章节列表 : []
    for (const ch of list) {
      const m = String(ch?.章节号 || '').match(/第\s*(\d+)\s*章/)
      if (m && parseInt(m[1], 10) === Number(chapterNum)) return ch
    }
  }
  return null
}

/** 将误路由的 generate_plan 纠正为 plot_plan_work */
export function resolvePlanSystemAction(systemAction, ctx = {}) {
  if (!systemAction?.action) return systemAction
  if (systemAction.action !== 'generate_plan') return systemAction

  const hint = String(systemAction.params?.user_hint || '').trim()
  const discuss = buildPlanDiscussionContext(ctx.messages || [], 1200)
  const combined = `${hint}\n${discuss}`
  const chapter = ctx.chapterNum
  const hasChapter = chapter != null && Number(chapter) >= 1
  const hasBlock = ctx.blockIndex != null && Number(ctx.blockIndex) >= 0

  if (MULTI_VOLUME_PLAN_RE.test(combined) || isBatchChapterPlanRequest(combined)) {
    return { ...systemAction, action: 'plot_plan_work' }
  }
  const targetCh = _extractTargetChapterFromText(combined)
  if (targetCh != null && hasChapter && targetCh !== Number(chapter)) {
    return { ...systemAction, action: 'plot_plan_work' }
  }
  if (VOL_STRUCTURE_RE.test(combined)) {
    return { ...systemAction, action: 'plot_plan_work' }
  }
  if (BLOCK_STRUCTURE_RE.test(combined) && hasBlock) {
    return { ...systemAction, action: 'plot_plan_work' }
  }
  if (!hasChapter || !hasBlock) {
    return { ...systemAction, action: 'plot_plan_work' }
  }
  return systemAction
}

/** 为 plot_plan_work 补全 plan_scope，避免块结构修改被误判为章级 */
export function ensurePlotPlanScope(systemAction, ctx = {}) {
  if (systemAction?.action !== 'plot_plan_work') return systemAction
  const params = systemAction.params || {}
  if (String(params.plan_scope || params.scope || '').trim()) return systemAction

  const hint = String(params.user_hint || '').trim()
  const discuss = buildPlanDiscussionContext(ctx.messages || [], 1200)
  const combined = `${hint}\n${discuss}`

  let plan_scope = 'volume'
  if (BLOCK_STRUCTURE_RE.test(combined) || /对应章节|章节跨度|延长至|扩张至/.test(combined)) {
    plan_scope = 'blocks'
  } else if (/本章剧情|本章目标|章末钩子|章节列表/.test(combined) && !BLOCK_STRUCTURE_RE.test(combined)) {
    plan_scope = 'chapters'
  }

  return {
    ...systemAction,
    params: { ...params, plan_scope },
  }
}

/** 结构级规划 user_hint：短摘要，避免塞入整段对话 */
export function enrichStructurePlanUserHint(hint, messages, maxChars = 1200) {
  const raw = String(hint || '').trim()
  const execFromRaw = (() => {
    const m = raw.match(/【执行备注】\s*([\s\S]*)$/)
    if (m) return String(m[1] || '').trim()
    if (raw.includes('【对话讨论摘要】')) return ''
    return raw
  })()

  const userLines = []
  for (const m of messages || []) {
    if (m.role === 'user') {
      const t = String(m.content || '').trim()
      if (t) userLines.push(t)
    }
  }
  const recentUsers = userLines.slice(-4)

  const parts = []
  if (recentUsers.length) {
    parts.push(`【用户确认指令】\n${recentUsers.join('\n')}`)
  }
  if (execFromRaw) {
    parts.push(`【执行范围】\n${execFromRaw}`)
  }
  if (!parts.length) {
    return '按当前对话已确认的方案，执行结构级剧情规划优化并写回卷/块/章规划。'
  }
  const joined = parts.join('\n\n')
  if (joined.length <= maxChars) return joined
  return joined.slice(-maxChars)
}

export function enrichPlanUserHint(hint, messages, loadedPlanContext = null) {
  const base = String(hint || '').trim()
  const discuss = buildPlanDiscussionContext(messages)
  const memory = formatLoadedPlanContextText(loadedPlanContext)
  const parts = []
  if (memory) parts.push(`【已加载邻章记忆】\n${memory}`)
  if (discuss) parts.push(`【对话讨论摘要】\n${discuss}`)
  if (base) parts.push(`【执行备注】\n${base}`)
  if (!parts.length) return '按当前上下文生成本章规划'
  if (!base && !discuss && memory) {
    return `${parts.join('\n\n')}\n\n请据此生成完整章节规划字段，注意与邻章衔接。`
  }
  if (!base && discuss && !memory) {
    return `【对话讨论摘要】\n${discuss}\n\n请据此生成完整章节规划字段。`
  }
  return parts.join('\n\n')
}

/** 是否应对 generate_plan 在用户确认后自动执行（跳过二次点按钮） */
export function shouldAutoExecutePlan(userText, messages) {
  if (!isAffirmativeUserMessage(userText)) return false
  const ctx = buildPlanDiscussionContext(messages)
  return ctx.length >= 120
}

export function formatHttpErrorMessage(err, fallback = '请求失败') {
  return formatApiErrorMessage(err, fallback)
}

export function appendExecutionMemory(setter, action, hint = '', extra = {}) {
  const content = buildExecutionSummaryMessage(action, hint, extra)
  if (!content) return
  setter((prev) => {
    const marker = content.slice(0, Math.min(24, content.length))
    const already = prev.some(
      (m) => m.role === 'assistant' && String(m.content || '').includes(marker),
    )
    if (already) return prev
    return [...prev, { id: `exec-${Date.now()}`, role: 'assistant', content }]
  })
}

/** 润色流式消息 → 完成后冻结为可回溯的历史快照 */
export function freezeRefineStreamMessage(msg, streamText, meta = {}) {
  const text = String(streamText || '').trim()
  return {
    ...msg,
    kind: 'refine_stream',
    streamText: text,
    running: false,
    done: Boolean(text),
    frozen: true,
    promptLabel: meta.promptLabel || msg?.promptLabel || '未配置',
    promptSource: meta.promptSource || msg?.promptSource || '',
    userHint: meta.userHint ?? msg?.userHint ?? '',
  }
}

/** 规划流式消息 → 完成后冻结，并附上格式化后的规划摘要 */
export function freezeLogicStreamMessage(msg, streamText, meta = {}) {
  const raw = String(streamText || '').trim()
  const summary = String(meta.logicSummary || '').trim()
  return {
    ...msg,
    kind: 'logic_stream',
    streamText: raw,
    logicSummary: summary,
    running: false,
    done: Boolean(raw || summary),
    frozen: true,
    chapterNum: meta.chapterNum ?? msg?.chapterNum,
    userHint: meta.userHint ?? msg?.userHint ?? '',
  }
}

export function freezeStateStreamMessage(msg, streamText, meta = {}) {
  const raw = String(streamText || '').trim()
  const summary = String(meta.stateSummary || '').trim()
  return {
    ...msg,
    kind: 'state_stream',
    streamText: raw,
    stateSummary: summary,
    running: false,
    done: Boolean(raw || summary),
    frozen: true,
    chapterNum: meta.chapterNum ?? msg?.chapterNum,
    userHint: meta.userHint ?? msg?.userHint ?? '',
  }
}

export function formatEntityPatchForChat(result) {
  if (!result || typeof result !== 'object') return '实体补全已完成。'
  const fields = Array.isArray(result.applied_fields) ? result.applied_fields : []
  const name = String(result.entity_name || result.entity_id || '').trim()
  if (!fields.length) return name ? `${name} 实体补全已完成。` : '实体补全已完成。'
  return `${name ? `${name}：` : ''}已写入 ${fields.length} 个字段（${fields.slice(0, 6).join('、')}${fields.length > 6 ? '…' : ''}）`
}

const ENTITY_ENRICH_SKIP_VALUE_RE = /^(?:待作者补充|待补充|—|-+|无依据|正文未提及|暂无|未知|N\/A|n\/a)(?:[（(][^）)]*[）)])?[。.!！?？~\s]*$/i

const ENTITY_FIELD_ALIASES = {
  摘要: 'summary',
  简介: 'summary',
  实体摘要: 'summary',
  角色描述: 'key_attributes.description',
  描述: 'key_attributes.description',
  身份: 'key_attributes.role',
  角色: 'key_attributes.role',
  阵营: 'key_attributes.faction',
  势力: 'key_attributes.faction',
  地点: 'current_state.location',
  位置: 'current_state.location',
  状态: 'current_state.status',
  情绪: 'current_state.emotional_state',
  情感: 'current_state.emotional_state',
  身体: 'current_state.body_state',
  身体状况: 'current_state.body_state',
  修为: 'current_state.power_level',
  实力: 'current_state.power_level',
  关系: 'current_state.relationships',
  人际关系: 'current_state.relationships',
  持有物: 'current_state.holdings',
  资源: 'current_state.resources',
  目标: 'current_state.current_goal',
  行动: 'current_state.current_action',
  台词: 'speech_templates',
  说话风格: 'key_attributes.speaking_style',
}

const ENTITY_FIELD_PATH_RE = /^(?:summary|speech_templates|key_attributes(?:\.[a-z_]+)+|current_state(?:\.[a-z_]+)+)$/i

function stripMarkdownCellText(text) {
  return String(text || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeEntityEnrichFieldPath(field) {
  let k = stripMarkdownCellText(field)
  if (!k) return ''
  if (ENTITY_FIELD_ALIASES[k]) return ENTITY_FIELD_ALIASES[k]
  k = k
    .replace(/^(current_state|key_attributes)\s*[／/|｜\s]+/i, '$1.')
    .replace(/^(current_state|key_attributes)\s+/i, '$1.')
    .replace(/\s+/g, '')
  if (ENTITY_FIELD_ALIASES[k]) return ENTITY_FIELD_ALIASES[k]
  return k
}

function isRecognizedEntityFieldPath(path) {
  const p = normalizeEntityEnrichFieldPath(path)
  if (!p) return false
  if (p === 'summary' || p === 'speech_templates') return true
  return ENTITY_FIELD_PATH_RE.test(p)
}

function extractEmbeddedJsonValue(rawValue) {
  const value = String(rawValue || '').trim()
  if (!value) return value
  if ((value.startsWith('{') && value.endsWith('}')) || (value.startsWith('[') && value.endsWith(']'))) {
    try {
      return JSON.parse(value)
    } catch {
      /* fall through */
    }
  }
  const tickMatch = value.match(/^`([\s\S]+?)`/)
  if (tickMatch) {
    const inner = tickMatch[1].trim()
    try {
      return JSON.parse(inner)
    } catch {
      return inner
    }
  }
  const jsonMatch = value.match(/(\{[\s\S]*\}|\[[\s\S]*\])/)
  if (jsonMatch) {
    try {
      return JSON.parse(jsonMatch[1])
    } catch {
      /* keep string */
    }
  }
  return value
}

function coerceEntityFieldValue(fieldPath, rawValue) {
  const value = stripMarkdownCellText(rawValue)
  if (!value || ENTITY_ENRICH_SKIP_VALUE_RE.test(value)) return null
  const path = normalizeEntityEnrichFieldPath(fieldPath)
  const parsed = extractEmbeddedJsonValue(value)
  if (parsed !== value) return parsed
  const leaf = String(path || '').split('.').pop() || ''
  if (leaf === 'relationships') {
    if (value.includes('→') || value.includes('->')) {
      return value.split(/\n+/).map((line) => line.trim()).filter(Boolean)
    }
    if (value.includes(',') || value.includes('，')) {
      return value.split(/[,，]/).map((line) => line.trim()).filter(Boolean)
    }
  }
  if (leaf === 'speech_templates') {
    const lines = value.split(/\n+/).map((line) => line.replace(/^["「『]|["」』]$/g, '').trim()).filter(Boolean)
    if (lines.length) return lines.length > 1 ? lines : [lines[0]]
  }
  return value
}

function assignEntityFieldPath(target, fieldPath, value) {
  const path = normalizeEntityEnrichFieldPath(fieldPath)
  if (!path || value == null) return false
  const parts = path.split('.').filter(Boolean)
  if (!parts.length) return false
  const top = parts[0]
  if (top === 'key_attributes' || top === 'current_state') {
    if (parts.length < 2) return false
    target[top] = target[top] && typeof target[top] === 'object' ? { ...target[top] } : {}
    target[top][parts.slice(1).join('.')] = value
    return true
  }
  target[path] = value
  return true
}

function extractEntityEnrichTableRows(text) {
  const rows = []
  const seen = new Set()
  const pushRow = (field, value, source) => {
    const f = normalizeEntityEnrichFieldPath(field)
    const v = stripMarkdownCellText(value)
    // Avoid bracket-only regex syntax here: Tailwind's source scanner can
    // mistake it for an arbitrary utility and emit invalid CSS.
    if (!f || f === '字段' || /^(?:-|:|—|\s|\|)+$/.test(f)) return
    const key = `${f}\0${v}`
    if (seen.has(key)) return
    seen.add(key)
    rows.push({ field: f, rawField: field, value: v, source })
  }

  for (const line of String(text || '').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue

    const pipeMatch = trimmed.match(/^\|?\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|?\s*$/)
    if (pipeMatch) {
      pushRow(pipeMatch[1], pipeMatch[2], 'table')
      continue
    }

    const tabMatch = trimmed.match(/^([^\t]+?)\t+(.+)$/)
    if (tabMatch) {
      pushRow(tabMatch[1], tabMatch[2], 'tab')
      continue
    }

    const listMatch = trimmed.match(/^[-*•]\s*(.+?)[:：]\s*(.+)$/)
    if (listMatch) {
      pushRow(listMatch[1], listMatch[2], 'list')
      continue
    }

    const kvMatch = trimmed.match(/^([a-zA-Z_\u4e00-\u9fff][\w.\u4e00-\u9fff]*)\s*[:：]\s*(.+)$/)
    if (kvMatch) {
      pushRow(kvMatch[1], kvMatch[2], 'kv')
    }
  }
  return rows
}

function extractEntityFieldsFromJsonBlob(text) {
  const raw = String(text || '')
  const blocks = []
  const blockRe = /```(?:json|entity-fields)?\s*\n([\s\S]*?)\n```/gi
  let match = blockRe.exec(raw)
  while (match) {
    blocks.push(String(match[1] || '').trim())
    match = blockRe.exec(raw)
  }
  if (!blocks.length && raw.includes('"entity_fields"')) {
    blocks.push(raw.slice(raw.indexOf('{')))
  }
  for (const blob of blocks) {
    if (!blob) continue
    try {
      const parsed = JSON.parse(blob)
      if (parsed?.entity_fields && typeof parsed.entity_fields === 'object') {
        return parsed.entity_fields
      }
    } catch {
      /* try next */
    }
  }
  return null
}

/** 从 entity_enrich 输出解析 entity_fields，并返回统计信息供 UI 提示 */
export function parseEntityEnrichSuggestionsDetailed(text) {
  const entityFields = {}
  const applied = []
  const skipped = []
  const unrecognized = []

  const jsonFields = extractEntityFieldsFromJsonBlob(text)
  if (jsonFields && typeof jsonFields === 'object') {
    for (const [key, val] of Object.entries(jsonFields)) {
      const coerced = coerceEntityFieldValue(key, val)
      if (coerced == null) {
        skipped.push({ field: normalizeEntityEnrichFieldPath(key), reason: '待补充或空值' })
        continue
      }
      if (assignEntityFieldPath(entityFields, key, coerced)) {
        applied.push(normalizeEntityEnrichFieldPath(key))
      }
    }
    return {
      entityFields,
      tableRows: applied.length + skipped.length,
      applied,
      skipped,
      unrecognized,
    }
  }

  for (const row of extractEntityEnrichTableRows(text)) {
    if (!isRecognizedEntityFieldPath(row.field)) {
      unrecognized.push(row.field)
      continue
    }
    const value = coerceEntityFieldValue(row.field, row.value)
    if (value == null) {
      skipped.push({ field: row.field, reason: '待补充或空值' })
      continue
    }
    if (assignEntityFieldPath(entityFields, row.field, value)) {
      applied.push(row.field)
    }
  }

  return {
    entityFields,
    tableRows: applied.length + skipped.length + unrecognized.length,
    applied,
    skipped,
    unrecognized,
  }
}

/** 从 entity_enrich 工作流 Markdown 表格解析 entity_fields */
export function parseEntityEnrichSuggestions(text) {
  return parseEntityEnrichSuggestionsDetailed(text).entityFields
}

export function countEntityFieldLeaves(entityFields) {
  if (!entityFields || typeof entityFields !== 'object') return 0
  let count = 0
  for (const [key, val] of Object.entries(entityFields)) {
    if ((key === 'key_attributes' || key === 'current_state') && val && typeof val === 'object') {
      count += Object.keys(val).length
    } else {
      count += 1
    }
  }
  return count
}

/** 统计 enrich 表格中可解析的数据行（不含表头/分隔线） */
export function countEntityEnrichTableRows(text) {
  return extractEntityEnrichTableRows(text).length
}

export function validateEntityPatchTarget({
  suggestEntityId = '',
  uiEntityId = '',
  suggestEntityName = '',
  uiEntityName = '',
}) {
  const sid = String(suggestEntityId || '').trim()
  const uid = String(uiEntityId || '').trim()
  if (!uid) return { ok: false, message: '请先在中间栏选择要补全的实体' }
  if (sid && sid !== uid) {
    const sName = String(suggestEntityName || sid).trim()
    const uName = String(uiEntityName || uid).trim()
    return {
      ok: false,
      message: `分析针对「${sName}（${sid}）」，当前中间栏选中「${uName}（${uid}）」。`
        + '请先切换回对应实体，或重新对当前实体运行分析后再落盘。',
    }
  }
  return { ok: true, entityId: uid }
}

export function validateTracePatchTarget({
  suggestChapter = null,
  uiChapter = null,
}) {
  const sch = Number(suggestChapter)
  const uch = Number(uiChapter)
  if (!uch || uch < 1) {
    return { ok: false, message: '请先从中间栏选择章节' }
  }
  if (sch && sch >= 1 && sch !== uch) {
    return {
      ok: false,
      message: `补录建议针对第 ${sch} 章，当前中间栏为第 ${uch} 章。`
        + '请先切换回对应章节，或重新生成本章补录建议后再落盘。',
    }
  }
  return { ok: true, chapterNum: sch || uch }
}

/** 最近一条已完成且未落盘的 entity_enrich 工作空间气泡 */
export function findLatestPendingEntityEnrich(messages) {
  const list = Array.isArray(messages) ? messages : []
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i]
    if (m?.kind === 'entity_patch_stream' && m.done && !m.running) return null
    if (m?.kind === 'entity_enrich_stream' && !m.running && m.frozen !== false && !m.applied) {
      const text = String(m.enrichSummary || m.streamText || '').trim()
      if (text) return m
    }
  }
  return null
}

/** 用户是否在确认 entity_enrich 建议落盘 */
export function isEntityPatchApplyIntent(text) {
  const s = String(text || '').trim()
  if (!s || s.length > 24) return false
  return /^(确认落盘|按建议落盘|落盘|写入卡片|写回卡片)[。.!！?？~\s]*$/i.test(s)
}

export function freezeEntityEnrichStreamMessage(msg, streamText, meta = {}) {
  const raw = String(streamText || '').trim()
  const summary = String(meta.enrichSummary || raw || '').trim()
  return {
    ...msg,
    kind: 'entity_enrich_stream',
    streamText: raw,
    enrichSummary: summary,
    running: false,
    done: Boolean(raw || summary),
    frozen: true,
    applied: meta.applied ?? msg?.applied ?? false,
    appliedCount: meta.appliedCount ?? msg?.appliedCount ?? 0,
    entityId: meta.entityId ?? msg?.entityId,
    entityName: meta.entityName ?? msg?.entityName,
    userHint: meta.userHint ?? msg?.userHint ?? '',
  }
}

export function freezeEntityPatchStreamMessage(msg, streamText, meta = {}) {
  const raw = String(streamText || '').trim()
  const summary = String(meta.patchSummary || raw || '').trim()
  return {
    ...msg,
    kind: 'entity_patch_stream',
    streamText: raw,
    patchSummary: summary,
    running: false,
    done: Boolean(raw || summary),
    frozen: true,
    entityId: meta.entityId ?? msg?.entityId,
    entityName: meta.entityName ?? msg?.entityName,
    userHint: meta.userHint ?? msg?.userHint ?? '',
  }
}

export function freezeTraceReviewStreamMessage(msg, streamText, meta = {}) {
  const raw = String(streamText || '').trim()
  const summary = String(meta.reviewSummary || raw || '').trim()
  return {
    ...msg,
    kind: 'trace_review_stream',
    streamText: raw,
    reviewSummary: summary,
    running: false,
    done: Boolean(raw || summary),
    frozen: true,
    chapterNum: meta.chapterNum ?? msg?.chapterNum,
    userHint: meta.userHint ?? msg?.userHint ?? '',
  }
}

export function freezeTracePatchSuggestStreamMessage(msg, streamText, meta = {}) {
  const raw = String(streamText || '').trim()
  let suggestions = Array.isArray(meta.traceSuggestions)
    ? meta.traceSuggestions
    : (Array.isArray(msg?.traceSuggestions) ? msg.traceSuggestions : [])
  if (!suggestions.length) {
    suggestions = parseTraceSuggestionsFromStreamText(raw)
  }
  return {
    ...msg,
    kind: 'trace_patch_suggest_stream',
    streamText: raw,
    traceSuggestions: suggestions,
    running: false,
    done: Boolean(raw || suggestions.length),
    frozen: true,
    applied: meta.applied ?? msg?.applied ?? false,
    appliedCount: meta.appliedCount ?? msg?.appliedCount ?? 0,
    chapterNum: meta.chapterNum ?? msg?.chapterNum,
    userHint: meta.userHint ?? msg?.userHint ?? '',
  }
}

export function freezePlanStreamMessage(msg, streamText, meta = {}) {
  const raw = String(streamText || '').trim()
  const summary = String(meta.planSummary || '').trim()
  return {
    ...msg,
    kind: 'plan_stream',
    streamText: raw,
    planSummary: summary,
    running: false,
    done: Boolean(raw || summary),
    frozen: true,
    chapterNum: meta.chapterNum ?? msg?.chapterNum,
    userHint: meta.userHint ?? msg?.userHint ?? '',
    planScope: meta.planScope ?? msg?.planScope,
    scopeLabel: meta.scopeLabel ?? msg?.scopeLabel,
    applied: meta.applied ?? msg?.applied ?? false,
  }
}

export function formatPlanFields(fields) {
  if (!fields || typeof fields !== 'object') return ''
  return Object.entries(fields)
    .map(([k, v]) => `【${k}】\n${String(v || '').trim()}`)
    .join('\n\n')
}

export function formatTraceSuggestions(suggestions) {
  if (!suggestions) return ''
  if (typeof suggestions === 'string') return suggestions
  if (Array.isArray(suggestions)) {
    return suggestions.map((s) => (typeof s === 'string' ? s : JSON.stringify(s))).join('\n')
  }
  return JSON.stringify(suggestions, null, 2)
}

/** 从 trace_patch_suggest 流式输出中解析 trace_suggestions（刷新后恢复结构化卡片） */
export function parseTraceSuggestionsFromStreamText(text) {
  const raw = String(text || '')
  const candidates = []
  const blockRe = /```(?:trace-patch-suggestions|json)\s*\n([\s\S]*?)\n```/gi
  let match = blockRe.exec(raw)
  while (match) {
    candidates.push(String(match[1] || '').trim())
    match = blockRe.exec(raw)
  }
  if (!candidates.length && raw.includes('{')) {
    candidates.push(raw.slice(raw.indexOf('{')))
  }
  for (const blob of candidates) {
    if (!blob) continue
    try {
      const parsed = JSON.parse(blob)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const suggestions = parsed.trace_suggestions
        if (Array.isArray(suggestions)) {
          return suggestions.filter((s) => s && typeof s === 'object')
        }
      }
      if (Array.isArray(parsed)) {
        return parsed.filter((s) => s && typeof s === 'object')
      }
    } catch {
      /* try next candidate */
    }
  }
  return []
}

export function resolveTracePatchSuggestSuggestions(message) {
  const stored = Array.isArray(message?.traceSuggestions) ? message.traceSuggestions : []
  if (stored.length) return stored
  return parseTraceSuggestionsFromStreamText(message?.streamText)
}

export function formatEntityFields(fields) {
  if (!fields || typeof fields !== 'object') return ''
  return Object.entries(fields)
    .map(([k, v]) => `${k}：${String(v || '').trim()}`)
    .join('\n')
}
