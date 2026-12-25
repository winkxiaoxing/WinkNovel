import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react'
import VirtualList from './common/VirtualList'
import ExecutionLogsView from './ExecutionLogsView'
import { useAppNotice } from './common/useAppNotice'
import { showAppError, showAppWarning } from '../appNotice'
import '../workbench.css'
import {
  countOpenIssues,
  formatLogicIssuesForRefine,
  getOpenIssueIndices,
  getIssueUserStatus,
  isStructuralLogicIssue,
  isTextOptimizationIssue,
  readLogicRefineImportMode,
  reviewHasStructuralOpenIssues,
  writeLogicRefineImportMode,
} from '../logicReviewUtils'
import { formatApiErrorMessage, listChapters, createBlankChapter, getChapter, getChapterRefine, deleteChapterRefine, saveChapter, getChapterLogicReview, patchChapterLogicIssue, getWorldState, sseWriteChapter, sseRefineChapter, listWriterPromptPresets, startGenerateChapters, cancelGeneration, getNovelLogs, listWorkflowRuns, startResumeWorkflowRun,
         getEntities, getEntityCard, setEntityImportance, setEntityLifecycle, migrateImportance, getSnapshots, getNovelConfig, updateNovelConfig,
         getVolumeOutlines, getForeshadows, getContextPreview, getStateTraces, applyTracePatch, applyEntityPatch, deleteChapter, patchEntityFields,
         getGlobalAgentModels, updateGlobalAgentModels, getGatewayInfo, listRefinePromptPresets, finalizeInterruptedChapter, finalizeChapter, refreshChapterStateMemory, recheckChapterLogic, getContinueAgentModels, getBlockOutlines, patchOutlineField, patchChapterPlanField, mergeNovelOutline, getChapterWorkflow } from '../api'
import { findLatestGenerationError } from '../generationLogError'
import { buildCatalogMaps } from '../catalogUtils'
import OutlinePreviewWithAi from './createStudio/OutlinePreviewWithAi'
import { normalizeNovelOutline } from './createStudio/novelCreateUtils'
import { buildEffectiveAgentMapFromStore, getAgentReadiness, getBookAgentConfigSummary, normalizeContinueAgentModels } from '../bookAgents'
import { normalizeStreamRefineBody, WRITING_STYLE_OPTIONS, getWritingStylePreviewText } from '../refineUtils'
import { countChapterChars, normalizeChapterBodyText } from '../textUtils'
import WriterPromptPicker from './WriterPromptPicker'
import { RefineConfirmModal, RefineAlertModal } from './RefineModal'
import { ModelPickerField } from './ModelPickerModal'
import { notifyLlmConfigChanged, subscribeLlmConfigChanged } from '../llmConfigEvents'
import NovelWorkbenchShell from './workbench/NovelWorkbenchShell'
import NovelStructureNav from './workbench/NovelStructureNav'
import ChapterPlotPlanPanel from './workbench/ChapterPlotPlanPanel'
import ChapterExportModal from './ChapterExportModal'
import ChaptersWorkbench from './workbench/ChaptersWorkbench'
import PlanWorkbench from './workbench/PlanWorkbench'
import ScopedAgentChat from './workbench/ScopedAgentChat'
import AiGeneratePreviewModal from './workbench/AiGeneratePreviewModal'
import {
  buildNovelStructureNav,
  findLatestLocation,
  resolvePlotPlanTargetForChapter,
  resolveFallbackSelection,
  chapterHasPlotPlan,
  getChapterPlotPlanCard,
  getLastPlannedChapterNumber,
  parseOutlineChapterRange,
} from '../novelStructureNav'
import { CHAPTER_PLAN_PERSIST_KEYS } from './workbench/planFieldConfig'
import {
  WorkflowPickerModal,
  WorkflowWritingRunPanel,
  useNovelWorkflowRunSync,
} from '../features/workflow'
import {
  buildChapterWriteWorkflowApiOptions,
  CHAPTER_WRITE_MODES,
  getWorkflowCapabilities,
  hasActiveWorkflowRunSignal,
  parseChapterWriteMode,
  readChapterWriteMode,
  resolveChapterWriteWorkflowId,
  writeChapterWriteMode,
} from '../features/workflow/workflowNovelBinding'
import {
  extractBodyFromWriterRaw,
  extractChapterTitleFromWriterRaw,
  fallbackChapterTitleFromBody,
  pickGeneratedChapterContent,
  shouldApplyGeneratedChapterRefresh,
} from '../novelDetailWriterStream'
import { shouldShowChapterFinalizePrompt } from '../chapterCompletionState'

const WORKBENCH_TABS = new Set(['chapters', 'volume_outline', 'state_traces', 'memory'])
const TOOLBAR_ALIGNED_TABS = new Set(['chapters', 'outline', 'state', 'settings', 'logs'])

const NOVEL_OUTLINE_MERGE_KEYS = [
  '小说信息', '叙事骨架', '全书故事', '完美结局画面', '世界背景',
  '金手指设置', '系统设置', '力量体系', '核心人物', '感情线', '卷结构',
]

const TABS = [
  { key: 'chapters',     label: '📄 章节' },
  { key: 'outline',      label: '📋 大纲' },
  { key: 'volume_outline', label: '📚 剧情规划' },
  { key: 'state_traces', label: '📌 状态追踪' },
  { key: 'state',        label: '🌍 世界状态' },
  // { key: 'world_graph',  label: '🌐 世界图谱' },
  { key: 'memory',       label: '🧠 记忆系统' },
  { key: 'settings',     label: '⚙️ 参数设置' },
  { key: 'logs',         label: '📟 执行日志' },
]

const POLL_INTERVAL = 2000
const BATCH_POLL_INTERVAL = 120
// 工作流画布需要跟随正文 token 推进；普通任务仍保持较低频轮询。
const WORKFLOW_STREAM_POLL_INTERVAL = 120
const LOG_DISPLAY_TAIL = 500

const LIFECYCLE_LABEL = {
  active:   { text: '活跃', cls: 'lc-active' },
  cooling:  { text: '冷却', cls: 'lc-cooling' },
  cold:     { text: '冷存', cls: 'lc-cold' },
  resolved: { text: '终结', cls: 'lc-resolved' },
}

const PROMPT_SIDEBAR_WIDTH_KEY = 'winknovel-chapter-prompt-sidebar-width'
const PROMPT_SIDEBAR_WIDTH_DEFAULT = 360
const PROMPT_SIDEBAR_WIDTH_MIN = 100

function readPromptSidebarWidth() {
  try {
    const n = Number(localStorage.getItem(PROMPT_SIDEBAR_WIDTH_KEY))
    if (n >= PROMPT_SIDEBAR_WIDTH_MIN && n <= 2000) return Math.round(n)
  } catch { /* ignore */ }
  return PROMPT_SIDEBAR_WIDTH_DEFAULT
}

function splitWorldBackgroundSections(text) {
  const raw = String(text || '').trim()
  if (!raw) return []
  const lines = raw.split('\n').map(s => s.trim()).filter(Boolean)
  const out = []
  let current = null
  const headingRe = /^(?:[①②③④]|\d+[.、]|[一二三四五六七八九十]+[、.])\s*(.+)$/
  for (const ln of lines) {
    const m = ln.match(headingRe)
    if (m) {
      if (current) out.push(current)
      current = { title: m[1].trim(), body: '' }
      continue
    }
    if (!current) {
      current = { title: '', body: ln }
    } else {
      current.body = current.body ? `${current.body}\n${ln}` : ln
    }
  }
  if (current) out.push(current)
  return out
}

function _worldBackgroundToSections(worldBackground) {
  if (worldBackground && typeof worldBackground === 'object' && !Array.isArray(worldBackground)) {
    const ordered = ['世界运行规则', '核心矛盾来源', '硬限制与代价', '认知层级']
    return ordered
      .map((k) => ({ title: k, body: String(worldBackground[k] ?? '').trim() }))
      .filter((x) => x.body)
  }
  return splitWorldBackgroundSections(worldBackground)
}

function _normalizeCheatSetting(raw) {
  if (!raw) return null
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) return null
    return { '名称': '', '作用': text, '使用限制': '' }
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) return null
  const name = String(raw['名称'] ?? raw['类型'] ?? '').trim()
  const action = String(raw['作用'] ?? raw['触发与交互'] ?? '').trim()
  const rawLimits = raw['使用限制'] ?? raw['硬限制'] ?? ''
  const limits = Array.isArray(rawLimits)
    ? rawLimits.map(x => String(x).trim()).filter(Boolean).join('；')
    : String(rawLimits ?? '').trim()
  if (!name && !action && !limits) return null
  return { '名称': name, '作用': action, '使用限制': limits }
}

function setOutlineByPath(obj, path, value) {
  const keys = String(path || '').split('.').filter(Boolean)
  if (!keys.length) return
  let cur = obj
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i]
    const nxt = keys[i + 1]
    if (Array.isArray(cur) && /^\d+$/.test(k)) {
      const idx = Number(k)
      while (cur.length <= idx) cur.push(/^\d+$/.test(nxt) ? '' : {})
      cur = cur[idx]
      continue
    }
    if (cur[k] === undefined || cur[k] === null) {
      cur[k] = /^\d+$/.test(nxt) ? [] : {}
    }
    cur = cur[k]
  }
  const last = keys[keys.length - 1]
  if (Array.isArray(cur) && /^\d+$/.test(last)) {
    const idx = Number(last)
    while (cur.length <= idx) cur.push('')
    cur[idx] = value
  } else {
    cur[last] = value
  }
}

/** agent_injection 下单字段配置统一为 { enabled?, count? }，避免 spread 非对象抛错 */
function normalizeInjectionFieldCfg(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { ...raw }
  if (typeof raw === 'boolean') return { enabled: raw }
  return {}
}

const LOCKED_INJECTION_FIELDS = {
  writer: new Set(['本章章节卡']),
}

function normalizeAgentInjectionConfig(agentInjection) {
  if (!agentInjection || typeof agentInjection !== 'object' || Array.isArray(agentInjection)) {
    return {}
  }
  const out = {}
  for (const [agentKey, fields] of Object.entries(agentInjection)) {
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) continue
    out[agentKey] = {}
    for (const [fieldKey, val] of Object.entries(fields)) {
      const cfg = normalizeInjectionFieldCfg(val)
      if (LOCKED_INJECTION_FIELDS[agentKey]?.has(fieldKey)) {
        cfg.enabled = true
      }
      out[agentKey][fieldKey] = cfg
    }
  }
  for (const [agentKey, lockedKeys] of Object.entries(LOCKED_INJECTION_FIELDS)) {
    if (!out[agentKey]) out[agentKey] = {}
    lockedKeys.forEach((fieldKey) => {
      out[agentKey][fieldKey] = {
        ...normalizeInjectionFieldCfg(out[agentKey][fieldKey]),
        enabled: true,
      }
    })
  }
  return out
}

function normalizeNovelConfigDraft(cfg) {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return {}
  return {
    ...cfg,
    agent_injection: normalizeAgentInjectionConfig(cfg.agent_injection),
  }
}

const AGENT_INJECTION_SCHEMA = [
  {
    agent: 'volume_outline', icon: '📚', label: '卷纲 Agent',
    desc: '读入大纲 + 当前卷「本卷故事」，把本卷拆成 4-7 个「块故事」（即卷剧情块）供下游块纲逐块展开',
    fields: [
      { key: '大纲', label: '精简大纲', desc: '世界背景 / 金手指设置 / 力量体系（不含卷结构）', required: true },
      { key: '当前卷名', label: '当前卷名', desc: '需要拆解的卷名，例「卷2·深渊试炼」' },
      { key: '当前卷章节范围', label: '当前卷章节范围', desc: '形如「第81-160章」；与大纲卷结构对应章节一致' },
      { key: '本卷基本信息', label: '本卷基本信息', desc: '大纲「卷结构」中当前卷的完整对象（含本卷故事、主角等级变化、卷末期待位等）' },
      { key: '最近状态追踪', label: '状态追踪', desc: '最近 N 章的状态变化，用于确认首块进块局面', hasCount: true, countLabel: '章', min: 0, max: 20, defaultCount: 10 },
      { key: '活跃实体摘要', label: '活跃实体摘要', desc: '活跃实体的概要信息' },
      { key: '冷却实体摘要', label: '冷却实体摘要', desc: '冷却中的实体摘要' },
      { key: '未回收伏笔', label: '未回收伏笔', desc: '伏笔账本中待推进/待回收条目' },
    ]
  },
  {
    agent: 'block_outline', icon: '🗒', label: '块纲 Agent',
    desc: '在进入每个块的第一章前生成章节级剧情表；每一块与卷纲产出的「卷剧情块」一条一一对应',
    fields: [
      { key: '本块对应剧情块', label: '本块对应剧情块', desc: '卷纲产出的单条剧情块对象（块故事/目标/阻碍/锚点/局面变化/期待调控）' },
      { key: '章节号列表预览条数', label: '章节号预览条数', desc: '不把整段区间所有章号塞进注入：只展示从锚定章起的连续 N 个章号（仍要求输出覆盖完整区间）', hasCount: true, countLabel: '章', min: 0, max: 80, defaultCount: 5 },
      { key: '剧情块序号', label: '剧情块序号', desc: '{当前, 共}：本块在卷纲剧情块列表中的位置' },
      { key: '段尾主角修为', label: '段尾主角修为', desc: '从「本块对应剧情块.主角修为锚点」提取的单字段，用作块末等级硬约束' },
      { key: '前序剧情块提要', label: '前序剧情块提要', desc: '相邻上一块的块故事简述（可选）' },
      { key: '后续剧情块提要', label: '后续剧情块提要', desc: '相邻下一块的块故事简述（可选）' },
      { key: '大纲', label: '精简大纲', desc: '世界背景 / 金手指设置 / 力量体系（不含卷结构）', required: true },
      { key: '本卷基本信息', label: '本卷基本信息', desc: '大纲「卷结构」中当前卷的完整对象（含本卷故事、卷剧情块等）' },
      { key: '最近状态追踪', label: '状态追踪', desc: '最近 N 章的结构化状态变化账本（角色/地点/故事走向）', hasCount: true, countLabel: '章', min: 1, max: 20, defaultCount: 10 },
      { key: '活跃实体摘要', label: '活跃实体摘要', desc: '活跃状态的实体概要信息' },
      { key: '冷却实体摘要', label: '冷却实体摘要', desc: '冷却中的实体摘要（相关时才注入）' },
      { key: '未回收伏笔', label: '未回收伏笔', desc: '当前伏笔账本中待处理的伏笔列表' },
      { key: '最大跨越章节数', label: '最大跨越章节数', desc: '单块上限章数；有剧情块时工程会再与当前块区间取较小值', hasCount: true, countLabel: '章', min: 3, max: 30, defaultCount: 10 },
    ]
  },
  {
    agent: 'writer', icon: '✍️', label: '正文写作 Agent',
    desc: '根据块纲和实体状态，直接生成每章的正文内容',
    fields: [
      { key: '大纲', label: '精简大纲', desc: '世界背景 / 金手指设置 / 力量体系' },
      { key: '本章章节卡', label: '本章章节卡（剧情规划）', desc: '从块纲读取当前章「本章剧情」等，作为正文写作主线；有内容时优先于块故事细节', required: true },
      { key: '本章块内写作指引', label: '块内写作指引', desc: '无章节卡时按段落与章号自动注入，约束本章只写当前块前/中/末段对应事件，避免一章赶完整块' },
      { key: '块纲章节列表预览条数', label: '块纲章节列表预览（已弃用）', desc: '不推荐开启，易泄露后续章剧情；请改用「本章章节卡」', hasCount: true, countLabel: '条', min: 1, max: 80, defaultCount: 5 },
      { key: '本卷基本信息', label: '本卷基本信息', desc: '大纲卷结构中当前卷条目（含故事概述、卷剧情块、主角等级变化等）' },
      { key: '最近状态追踪', label: '状态追踪', desc: '完整正文窗口之前 N 章，每条仅注入剧情摘要与遗留钩子', hasCount: true, countLabel: '章', min: 1, max: 20, defaultCount: 10 },
      { key: '活跃实体', label: '活跃实体', desc: '仅生命周期为「活跃」的实体，信息量按重要度分档注入', required: true },
      { key: '冷却实体摘要', label: '冷却实体摘要', desc: '生命周期为「冷却/冷藏」的实体一句话摘要（按类型分节展示）' },
      { key: '终结实体警告', label: '终结实体警告', desc: '已终结实体提醒（按类型分节；按终结章新到旧，可设条数上限）', hasCount: true, countLabel: '条', min: 1, max: 200, defaultCount: 50 },
      { key: '已解锁世界秘闻', label: '已解锁秘闻 (Lore)', desc: '已解锁的世界观秘闻' },
      { key: '完整前文', label: '前文内容', desc: '注入最近 N 章完整正文（不含当前章）', hasCount: true, countLabel: '章', min: 1, max: 10, defaultCount: 1, required: true },
    ]
  },
  {
    agent: 'quality_check', icon: '🔍', label: '质量检查 Agent',
    desc: '对正文做一致性和逻辑检查，输出审稿意见',
    fields: [
      { key: '最近状态追踪', label: '状态追踪', desc: '完整正文窗口之前 N 章，每条仅注入剧情摘要与遗留钩子', hasCount: true, countLabel: '章', min: 1, max: 20, defaultCount: 2 },
      { key: '活跃实体', label: '活跃实体', desc: '活跃实体的完整卡片' },
      { key: '冷却实体摘要', label: '冷却实体摘要', desc: '冷却实体摘要（被提及时注入）' },
      { key: '完整前文', label: '前文内容', desc: '注入最近 N 章完整正文（不含当前章）', hasCount: true, countLabel: '章', min: 1, max: 10, defaultCount: 1 },
    ]
  },
  {
    agent: 'state_update', icon: '🔄', label: '状态更新 Agent',
    desc: '从定稿正文中提取并维护世界状态变化',
    fields: [
      { key: '活跃实体', label: '活跃实体', desc: '与「状态追踪」同窗口：在第 N-count～N-1 章出现过的活跃实体完整卡片', required: true },
      { key: '冷却实体摘要', label: '冷却实体摘要', desc: '与「状态追踪」同窗口内曾出现的冷却/冷藏实体摘要' },
      { key: '最近状态追踪', label: '状态追踪', desc: '当前章之前最近 N 章账本；活跃/冷却实体注入窗口与此 count 对齐', hasCount: true, countLabel: '章', min: 1, max: 20, defaultCount: 2 },
      { key: '上章摘要', label: '上章摘要', desc: '上一章内容摘要（连续性判断）' },
    ]
  },
]

const _ARC_LABEL = {
  '开启': { cls: 'arc-open',    text: '弧·开启' },
  '推进': { cls: 'arc-push',    text: '弧·推进' },
  '收束': { cls: 'arc-close',   text: '弧·收束' },
  '独立': { cls: 'arc-solo',    text: '独立章' },
}

function formatTimelineStateChanges(stateChanges) {
  if (!stateChanges || typeof stateChanges !== 'object' || Array.isArray(stateChanges)) return []
  const labels = []
  if (stateChanges.location) labels.push(`📍${stateChanges.location}`)
  if (stateChanges.status) labels.push(`状态:${stateChanges.status}`)
  if (stateChanges.power_level) labels.push(`🧬${stateChanges.power_level}`)
  if (stateChanges.abilities) labels.push(`⚡${stateChanges.abilities}`)
  if (stateChanges.holdings) labels.push(`🗡${stateChanges.holdings}`)
  if (stateChanges.body_state) labels.push(`🩺${stateChanges.body_state}`)
  if (stateChanges.current_goal) labels.push(`🎯${stateChanges.current_goal}`)
  if (stateChanges.current_action) labels.push(`🏃${stateChanges.current_action}`)
  if (stateChanges.relationships && Object.keys(stateChanges.relationships).length > 0) {
    labels.push(`👥${Object.keys(stateChanges.relationships).slice(0, 3).join('、')}`)
  }
  // 兼容旧 timeline 数据
  if (stateChanges.cultivation?.realm) labels.push(`🧬${stateChanges.cultivation.realm}`)
  if (stateChanges.body_condition?.injuries) labels.push(`🩺${stateChanges.body_condition.injuries}`)
  return labels.slice(0, 6)
}

/** 解析剧情块序号对象为展示文案 */
function formatBeatIndex(idx) {
  if (!idx || typeof idx !== 'object') return ''
  const cur = idx.当前 ?? idx.current
  const total = idx.共 ?? idx.total
  if (cur == null && total == null) return ''
  return `第 ${cur ?? '?'} / ${total ?? '?'} 块`
}

/** 交错时间线：块纲 → 该段内状态追踪 → 下一块纲 → … */
function _buildBlockOutlineTimeline(blockOutlines, stateTraces) {
  const bo = blockOutlines || {}
  const keys = Object.keys(bo)
  const blocks = keys
    .map((key) => {
      const data = bo[key]
      let { start, end } = parseOutlineChapterRange(data, key)
      if (start > 0 && end < start) end = start
      return { key, bo: data, start, end }
    })
    .filter((b) => b.start > 0)
    .sort((a, b) => a.start - b.start || a.end - b.end || String(a.key).localeCompare(String(b.key)))

  const tracesAsc = [...(stateTraces || [])].sort(
    (a, b) => (a.chapter || 0) - (b.chapter || 0)
  )
  const timeline = []
  const used = new Set()

  if (blocks.length === 0) {
    if (tracesAsc.length) {
      timeline.push({
        type: 'traces',
        traces: tracesAsc,
        label: '状态追踪（暂无块纲，全部在此）',
      })
    }
    return timeline
  }

  const pre = tracesAsc.filter((t) => (t.chapter || 0) < blocks[0].start)
  if (pre.length) {
    pre.forEach((t) => used.add(t.chapter))
    timeline.push({
      type: 'traces',
      traces: pre,
      label: `最近状态追踪（早于首块段落 · 第${blocks[0].start}章之前）`,
    })
  }

  for (const blk of blocks) {
    timeline.push({ type: 'block', key: blk.key, bo: blk.bo, start: blk.start, end: blk.end })
    const seg = tracesAsc.filter((t) => {
      const c = t.chapter || 0
      return c >= blk.start && c <= blk.end && !used.has(c)
    })
    seg.forEach((t) => used.add(t.chapter))
    if (seg.length) {
      timeline.push({
        type: 'traces',
        traces: seg,
        label: `最近状态追踪 · 第${blk.start}–${blk.end}章`,
      })
    }
  }

  const rest = tracesAsc.filter((t) => !used.has(t.chapter))
  if (rest.length) {
    timeline.push({
      type: 'traces',
      traces: rest,
      label: '最近状态追踪（超出已保存块纲「段落」范围之后）',
    })
  }

  return timeline
}

/** 从第 (targetChapter-1) 章 Writer 保存的后续规划中，抽出字段名对应「第 targetChapter 章」的条目 */
function _extractIncomingPlansForChapter(prevChapterPlans, targetChapter) {
  if (!prevChapterPlans || !Array.isArray(prevChapterPlans)) return []
  const out = []
  for (const item of prevChapterPlans) {
    if (!item || typeof item !== 'object') continue
    for (const [k, v] of Object.entries(item)) {
      const m = String(k).match(/第\s*(\d+)\s*章/)
      const num = m ? parseInt(m[1], 10) : null
      if (num === targetChapter) {
        const text = typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v ?? '')
        out.push({ key: k, value: text })
      }
    }
  }
  return out
}

function _collectChapterNumsForPlanTrace(plans, traces) {
  const s = new Set()
  Object.keys(plans || {}).forEach((k) => {
    const n = parseInt(k, 10)
    if (!Number.isNaN(n) && n > 0) s.add(n)
  })
  ;(traces || []).forEach((t) => {
    const c = t?.chapter
    if (c != null && !Number.isNaN(Number(c)) && Number(c) > 0) s.add(Number(c))
  })
  return [...s].sort((a, b) => a - b)
}

/** 解析卷剧情块「对应章节」为闭区间，如 第1-30章、第81～100章 */
function parseCorrespondingChapterRangeToEnds(text) {
  const s = String(text || '').trim()
  if (!s) return null
  const mRange = s.match(/第\s*(\d+)\s*[-–—~至～]\s*(\d+)\s*章/)
  if (mRange) {
    const a = parseInt(mRange[1], 10)
    const b = parseInt(mRange[2], 10)
    if (!Number.isNaN(a) && !Number.isNaN(b)) {
      return { start: Math.min(a, b), end: Math.max(a, b) }
    }
  }
  const mOne = s.match(/第\s*(\d+)\s*章/)
  if (mOne) {
    const n = parseInt(mOne[1], 10)
    if (!Number.isNaN(n)) return { start: n, end: n }
  }
  const mBare = s.match(/(\d+)\s*[-–—~至～]\s*(\d+)/)
  if (mBare) {
    const a = parseInt(mBare[1], 10)
    const b = parseInt(mBare[2], 10)
    if (!Number.isNaN(a) && !Number.isNaN(b)) {
      return { start: Math.min(a, b), end: Math.max(a, b) }
    }
  }
  return null
}

function normalizeVolumeOutlineVoForBlocks(rawVo) {
  if (!rawVo || typeof rawVo !== 'object') return null
  let vo = rawVo
  if (!vo.章节段规划 && typeof vo.生成内容 === 'string') {
    try {
      const inner = JSON.parse(vo.生成内容)
      if (inner && typeof inner === 'object') vo = inner
    } catch {
      return rawVo
    }
  }
  return vo
}

/** 从各卷卷纲收集带章节区间的卷剧情块，按起点排序 */
function _collectVolumeStoryBlocksForPlanGrouping(volumeOutlines) {
  const out = []
  for (const [volKey, rawVo] of Object.entries(volumeOutlines || {})) {
    const vo = normalizeVolumeOutlineVoForBlocks(rawVo) || rawVo
    const blocks = Array.isArray(vo?.卷剧情块) ? vo.卷剧情块 : []
    blocks.forEach((block, bi) => {
      const rangeStr = block?.对应章节 != null ? String(block.对应章节) : ''
      const parsed = parseCorrespondingChapterRangeToEnds(rangeStr)
      if (!parsed) return
      out.push({
        id: `${volKey}#${bi}`,
        volKey,
        bi,
        block,
        rangeLabel: rangeStr,
        start: parsed.start,
        end: parsed.end,
      })
    })
  }
  out.sort((a, b) => a.start - b.start || a.end - b.end || a.volKey.localeCompare(b.volKey))
  return out
}

/** 将后续规划页涉及的章节号划分到各卷剧情块；无法匹配的归入一组 */
function _buildPlanTraceBlockGroups(chaptersAsc, blockRows) {
  const byId = new Map()
  for (const row of blockRows) {
    byId.set(row.id, { ...row, chapters: [] })
  }
  const unassigned = []
  for (const ch of chaptersAsc) {
    let hit = null
    for (const row of blockRows) {
      if (ch >= row.start && ch <= row.end) {
        hit = row
        break
      }
    }
    if (hit) byId.get(hit.id).chapters.push(ch)
    else unassigned.push(ch)
  }

  const orderedGroups = []
  for (const row of blockRows) {
    const g = byId.get(row.id)
    if (g.chapters.length) orderedGroups.push(g)
  }
  if (unassigned.length) {
    orderedGroups.push({
      id: '__unassigned',
      volKey: '',
      bi: -1,
      block: null,
      rangeLabel: '',
      start: 0,
      end: 0,
      chapters: unassigned,
      isUnassigned: true,
    })
  }
  return orderedGroups
}

function normalizeTraceHooks(hooks) {
  if (hooks == null) return []
  if (Array.isArray(hooks)) return hooks.map(x => String(x ?? '').trim()).filter(Boolean)
  const s = String(hooks).trim()
  return s ? [s] : []
}

/** 追踪落盘时间 → 轴站短标签 */
function formatTraceStationTime(trace) {
  const raw = trace?.patched_at || trace?.created_at
  if (!raw) return ''
  const s = String(raw).replace('T', ' ')
  const m = s.match(/(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/)
  if (!m) return s.slice(0, 10)
  return m[4] != null ? `${m[2]}-${m[3]} ${m[4]}:${m[5]}` : `${m[2]}-${m[3]}`
}

/** 地点名 → 基础色调 */
function locationColorTone(location) {
  const s = String(location || '').trim()
  if (!s) return -1
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h) % 8
}

/** 相邻不同地点强制不同色；同一地点保持同色 */
function assignStableLocTones(sections) {
  let prevLoc = ''
  let prevTone = -1
  return sections.map((seg) => {
    if (!seg.location) return { ...seg, locTone: -1 }
    let tone = locationColorTone(seg.location)
    if (seg.location === prevLoc && prevTone >= 0) tone = prevTone
    else if (prevTone >= 0 && tone === prevTone) tone = (tone + 1) % 8
    prevLoc = seg.location
    prevTone = tone
    return { ...seg, locTone: tone }
  })
}

/** 块内地图节点数据（卡片不含角色事件列表，避免过高） */
function buildTraceStreamSection(ch, trace, prevLocation = '') {
  const title = String(trace?.chapter_title ?? '').trim() || `第 ${ch} 章`
  if (!trace) {
    return {
      chapter: ch,
      title,
      location: '',
      locationMoved: false,
      timeLabel: '',
      teaser: '',
      charNames: [],
      hookCount: 0,
      hasBody: false,
      nextLocation: prevLocation,
    }
  }
  const raw = trace.trace_summary
  const summary = raw && typeof raw === 'object' ? raw : {}
  const plotObj = trace.current_plot && typeof trace.current_plot === 'object' ? trace.current_plot : {}
  const location = String(summary.地点 ?? '').trim()
  const locationMoved = Boolean(prevLocation && location && prevLocation !== location)
  const chapterPlot = String(summary.本章情节 ?? plotObj.本章情节 ?? '').trim()
  const teaser = chapterPlot
    || (typeof raw === 'string' ? raw.trim() : String(summary.主线 ?? plotObj.故事走向 ?? summary.章末态势 ?? '').trim())
  const hooks = normalizeTraceHooks(summary.遗留钩子)
  const charUpdates = Array.isArray(trace.character_updates) ? trace.character_updates : []
  const highChars = Array.isArray(summary.高优先角色)
    ? summary.高优先角色.map((x) => String(x ?? '').trim()).filter(Boolean)
    : []
  const charNames = (charUpdates.length
    ? charUpdates.map((cu) => String(cu?.name ?? '').trim()).filter(Boolean)
    : highChars
  ).slice(0, 3)
  return {
    chapter: ch,
    title,
    location,
    locationMoved,
    timeLabel: formatTraceStationTime(trace),
    teaser,
    charNames,
    hookCount: hooks.length,
    hasBody: true,
    nextLocation: location || prevLocation,
  }
}

function buildBlockTraceEventSections(chapterList, traceByChapter) {
  const sections = []
  let prevLocation = ''
  for (const ch of chapterList) {
    const section = buildTraceStreamSection(ch, traceByChapter.get(ch), prevLocation)
    sections.push(section)
    prevLocation = section.nextLocation
  }
  return assignStableLocTones(sections)
}

/** 横向蛇形：每行 3 站，偶行左→右，奇行右→左，行末拐弯 */
function buildSnakeRows(sections, perRow = 3) {
  const rows = []
  for (let i = 0; i < sections.length; i += perRow) {
    const chunk = sections.slice(i, i + perRow)
    const rtl = rows.length % 2 === 1
    let items
    if (rtl) {
      const rev = [...chunk].reverse()
      const pad = perRow - rev.length
      items = pad > 0 ? [...Array(pad).fill(null), ...rev] : rev
    } else {
      items = chunk
    }
    rows.push({ key: `row-${rows.length}`, rtl, items, count: chunk.length })
  }
  return rows
}

/** 视觉列：0 左端节点、1 居中节点、2 右端节点 */
const PIN_ALIGN = ['left', 'center', 'right']

function renderMapCard(seg, active) {
  const tone = seg.locTone >= 0 ? seg.locTone : 0
  const teaserLong = String(seg.teaser || '').length > 96
  const showFoot = !teaserLong && (seg.charNames.length > 0 || seg.hookCount > 0)
  return (
    <article
      key={`card-${seg.chapter}`}
      data-st-ch={seg.chapter}
      className={`st-map-node${active ? ' is-active' : ''}${seg.hasBody ? '' : ' is-empty'}${seg.locationMoved ? ' is-moved' : ''}`}
    >
      {seg.location ? (
        <p className={`st-map-node__loc tone-${tone}`}>{seg.location}</p>
      ) : (
        <p className="st-map-node__loc is-muted">地点未录入</p>
      )}
      {seg.teaser ? (
        <p className="st-map-node__teaser" title={seg.teaser}>{seg.teaser}</p>
      ) : (
        <p className="st-map-node__teaser is-muted">暂无情节摘要</p>
      )}
      {showFoot && (
        <footer className="st-map-node__foot">
          {seg.charNames.length > 0 && (
            <span className="st-map-node__chars">{seg.charNames.join(' · ')}</span>
          )}
          {seg.hookCount > 0 && (
            <span className="st-map-node__hooks">钩子 {seg.hookCount}</span>
          )}
        </footer>
      )}
    </article>
  )
}

function renderMapStop(seg, active, pinAlign) {
  const tone = seg.locTone >= 0 ? seg.locTone : 0
  return (
    <div
      className={`st-map__stop is-pin-${pinAlign} tone-${tone}${active ? ' is-active' : ''}${seg.locationMoved ? ' is-moved' : ''}${seg.hasBody ? '' : ' is-empty'}`}
    >
      {seg.timeLabel ? (
        <span className="st-map__stop-time">{seg.timeLabel}</span>
      ) : (
        <span className="st-map__stop-time is-placeholder"> </span>
      )}
      <span className="st-map__stop-pin" aria-hidden />
      <span className="st-map__stop-ch">第{seg.chapter}章</span>
      <span className="st-map__stop-title">{seg.title}</span>
    </div>
  )
}

/** 状态追踪 · 横向蛇形（轴在卡片上方；节点左/中/右；卡片收窄） */
function StateTraceBlockEventStream({
  chapterList,
  traceByChapter,
  activeChapter = null,
}) {
  const mapRef = useRef(null)
  const sections = (chapterList?.length)
    ? buildBlockTraceEventSections(chapterList, traceByChapter || new Map())
    : []
  const rows = buildSnakeRows(sections, 3)
  const colCount = 3

  useEffect(() => {
    if (activeChapter == null || !mapRef.current) return
    const el = mapRef.current.querySelector(`[data-st-ch="${Number(activeChapter)}"]`)
    if (!el || typeof el.scrollIntoView !== 'function') return
    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    } catch {
      /* ignore */
    }
  }, [activeChapter, sections.length])

  if (!sections.length) return null

  const startCh = sections[0]?.chapter
  const endCh = sections[sections.length - 1]?.chapter

  return (
    <div className="st-map" aria-label="块内故事时间轴" ref={mapRef}>
      <div className="st-map__meta">
        <span className="st-map__eyebrow">故事路径</span>
        <span className="st-map__range">第 {startCh}–{endCh} 章 · {sections.length} 站</span>
      </div>

      <div className="st-map__board">
        {rows.map((row, ri) => {
          const hasTurn = ri < rows.length - 1
          const filled = row.items
            .map((seg, i) => (seg ? i : -1))
            .filter((i) => i >= 0)
          const firstIdx = filled[0] ?? 0
          const lastIdx = filled[filled.length - 1] ?? 0
          const lineLeft = `calc(${firstIdx} / ${colCount} * 100%)`
          const lineRight = `calc((${colCount} - ${lastIdx} - 1) / ${colCount} * 100%)`
          const colsStyle = { gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))` }

          return (
            <div
              key={row.key}
              className={`st-map__band${row.rtl ? ' is-rtl' : ' is-ltr'}${hasTurn ? ' has-turn' : ''}`}
              style={{ '--st-cols': colCount }}
            >
              <div className="st-map__track">
                <div className="st-map__track-inner">
                  {lastIdx > firstIdx ? (
                    <span
                      className="st-map__rail-line"
                      style={{ left: lineLeft, right: lineRight }}
                      aria-hidden
                    />
                  ) : null}
                  <div className="st-map__stops" style={colsStyle}>
                    {row.items.map((seg, i) => {
                      const pinAlign = PIN_ALIGN[i] || 'center'
                      if (!seg) {
                        return <div key={`pad-stop-${row.key}-${i}`} className={`st-map__stop is-pin-${pinAlign} is-pad`} aria-hidden />
                      }
                      const active = activeChapter != null && Number(activeChapter) === Number(seg.chapter)
                      return (
                        <div key={`stop-${seg.chapter}`}>
                          {renderMapStop(seg, active, pinAlign)}
                        </div>
                      )
                    })}
                  </div>
                  {hasTurn ? (
                    <span
                      className={`st-map__drop ${row.rtl ? 'is-start' : 'is-end'}`}
                      aria-hidden
                    />
                  ) : null}
                </div>
              </div>

              <div className="st-map__cards" style={colsStyle}>
                {row.items.map((seg, i) => {
                  if (!seg) {
                    return <div key={`pad-card-${row.key}-${i}`} className="st-map-node is-pad" aria-hidden />
                  }
                  const active = activeChapter != null && Number(activeChapter) === Number(seg.chapter)
                  return renderMapCard(seg, active)
                })}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

const TRACE_CHAR_IMPORTANCE_OPTIONS = [
  { value: 'core', label: '核心' },
  { value: 'major', label: '重要' },
  { value: 'minor', label: '次要' },
]

function makeCharEditUid(seed = '') {
  return `char-edit-${seed || Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}

function relationshipsToEditText(relationships) {
  if (Array.isArray(relationships)) {
    return relationships.map((x) => String(x ?? '').trim()).filter(Boolean).join('\n')
  }
  if (relationships && typeof relationships === 'object') {
    return Object.entries(relationships)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n')
  }
  return String(relationships || '').trim()
}

function editTextToRelationships(text) {
  return String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

function emptyCharEditRow() {
  return {
    uid: makeCharEditUid('new'),
    name: '',
    importance: 'minor',
    event: '',
    location: '',
    status: '',
    power_level: '',
    body_state: '',
    relationships_text: '',
  }
}

function charUpdateToEditRow(cu, idx = 0) {
  const imp = String(cu?.importance || 'minor').toLowerCase()
  return {
    uid: makeCharEditUid(`${idx}-${cu?.name || 'row'}`),
    name: String(cu?.name || '').trim(),
    importance: ['core', 'major', 'minor'].includes(imp) ? imp : 'minor',
    event: String(cu?.event || '').trim(),
    location: String(cu?.location || '').trim(),
    status: String(cu?.status || '').trim(),
    power_level: String(cu?.power_level || '').trim(),
    body_state: String(cu?.body_state || '').trim(),
    relationships_text: relationshipsToEditText(cu?.relationships),
  }
}

function editRowToCharUpdate(row) {
  const name = String(row?.name || '').trim()
  if (!name) return null
  return {
    name,
    importance: row.importance || 'minor',
    event: String(row.event || '').trim(),
    location: String(row.location || '').trim(),
    status: String(row.status || '').trim(),
    power_level: String(row.power_level || '').trim(),
    body_state: String(row.body_state || '').trim(),
    relationships: editTextToRelationships(row.relationships_text),
  }
}

function resolvedEntitiesToLines(items) {
  if (!Array.isArray(items)) return ''
  return items
    .map((item) => {
      if (typeof item === 'string') return item.trim()
      if (item && typeof item === 'object') {
        return String(item.name || item.entity_id || item.id || '').trim()
      }
      return String(item ?? '').trim()
    })
    .filter(Boolean)
    .join('\n')
}

function linesToResolvedEntities(text) {
  return String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

function normalizeCharUpdatesForCompare(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map(editRowToCharUpdate)
    .filter(Boolean)
}

function traceToEditDraft(trace) {
  const summary = trace?.trace_summary && typeof trace.trace_summary === 'object'
    ? trace.trace_summary
    : {}
  const plotObj = trace?.current_plot && typeof trace.current_plot === 'object'
    ? trace.current_plot
    : {}
  const foreshadow = trace?.foreshadow_changes && typeof trace.foreshadow_changes === 'object'
    ? trace.foreshadow_changes
    : {}
  const legacyFs = foreshadow.legacy && typeof foreshadow.legacy === 'object'
    ? foreshadow.legacy
    : {}
  const charUpdates = Array.isArray(trace?.character_updates) ? trace.character_updates : []
  const resolved = Array.isArray(trace?.resolved_entities) ? trace.resolved_entities : []
  const hooksToLines = (items) => (
    Array.isArray(items) ? items.map((x) => String(x ?? '').trim()).filter(Boolean) : []
  ).join('\n')
  return {
    chapter_synopsis: String(
      trace?.chapter_synopsis ?? summary.本章情节 ?? plotObj.本章情节 ?? '',
    ).trim(),
    ending_stance: String(summary.章末态势 ?? summary.主线 ?? plotObj.故事走向 ?? '').trim(),
    location: String(summary.地点 ?? '').trim(),
    legacy_hooks: normalizeTraceHooks(summary.遗留钩子).join('\n'),
    character_updates: charUpdates.length
      ? charUpdates.map(charUpdateToEditRow)
      : [],
    resolved_entities_lines: resolvedEntitiesToLines(resolved),
    foreshadow_新增: hooksToLines(legacyFs.新增),
    foreshadow_激活: hooksToLines(legacyFs.激活),
    foreshadow_回收: hooksToLines(legacyFs.回收),
  }
}

function stableJsonArrayEqual(a, b) {
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function buildTraceSuggestionsFromDraft(draft, originalTrace) {
  const orig = traceToEditDraft(originalTrace)
  const suggestions = []
  const pushSet = (target, value, origValue) => {
    const next = String(value ?? '').trim()
    const prev = String(origValue ?? '').trim()
    if (next !== prev) {
      suggestions.push({ target, op: 'set', value: next, reason: '中间栏手动编辑' })
    }
  }
  pushSet('chapter_synopsis', draft.chapter_synopsis, orig.chapter_synopsis)
  pushSet('trace_summary.章末态势', draft.ending_stance, orig.ending_stance)
  pushSet('trace_summary.地点', draft.location, orig.location)
  const hookLines = String(draft.legacy_hooks || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const origHooks = String(orig.legacy_hooks || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const hooksChanged = hookLines.length !== origHooks.length
    || hookLines.some((line, i) => line !== origHooks[i])
  if (hooksChanged) {
    suggestions.push({
      target: 'trace_summary.遗留钩子',
      op: 'set',
      value: hookLines,
      reason: '中间栏手动编辑',
    })
  }

  const nextChars = normalizeCharUpdatesForCompare(draft.character_updates)
  const origChars = normalizeCharUpdatesForCompare(orig.character_updates)
  if (!stableJsonArrayEqual(nextChars, origChars)) {
    suggestions.push({
      target: 'character_updates',
      op: 'set',
      value: nextChars,
      reason: '中间栏手动编辑',
    })
  }

  const nextResolved = linesToResolvedEntities(draft.resolved_entities_lines)
  const origResolved = linesToResolvedEntities(orig.resolved_entities_lines)
  if (!stableJsonArrayEqual(nextResolved, origResolved)) {
    suggestions.push({
      target: 'resolved_entities',
      op: 'set',
      value: nextResolved,
      reason: '中间栏手动编辑',
    })
  }

  [
    ['foreshadow_新增', 'foreshadow_changes.legacy.新增'],
    ['foreshadow_激活', 'foreshadow_changes.legacy.激活'],
    ['foreshadow_回收', 'foreshadow_changes.legacy.回收'],
  ].forEach(([draftKey, target]) => {
    const lines = String(draft[draftKey] || '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const origLines = String(orig[draftKey] || '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const changed = lines.length !== origLines.length
      || lines.some((line, i) => line !== origLines[i])
    if (changed) {
      suggestions.push({
        target,
        op: 'set',
        value: lines,
        reason: '中间栏手动编辑',
      })
    }
  })

  return suggestions
}

/** 状态追踪 · 单条角色变更编辑卡片 */
function StateTraceCharEditCard({ row, onChange, onRemove, canRemove = true }) {
  const update = (key, value) => onChange?.({ ...row, [key]: value })
  return (
    <article className="st-trace-char-edit-card">
      <header className="st-trace-char-edit-card__head">
        <input
          className="st-trace-edit-field__input st-trace-edit-field__input--single st-trace-char-edit-card__name"
          type="text"
          value={row.name}
          onChange={(e) => update('name', e.target.value)}
          placeholder="角色名（必填）"
        />
        <select
          className="st-trace-char-edit-card__importance"
          value={row.importance}
          onChange={(e) => update('importance', e.target.value)}
        >
          {TRACE_CHAR_IMPORTANCE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
        {canRemove && (
          <button
            type="button"
            className="st-trace-row__head-btn st-trace-char-edit-card__remove"
            onClick={() => onRemove?.(row.uid)}
          >
            删除
          </button>
        )}
      </header>
      <div className="st-trace-char-edit-card__grid">
        <label className="st-trace-edit-field">
          <span className="st-trace-edit-field__label">本章事件</span>
          <input
            className="st-trace-edit-field__input st-trace-edit-field__input--single"
            type="text"
            value={row.event}
            onChange={(e) => update('event', e.target.value)}
            placeholder="40 字以内"
          />
        </label>
        <label className="st-trace-edit-field">
          <span className="st-trace-edit-field__label">地点</span>
          <input
            className="st-trace-edit-field__input st-trace-edit-field__input--single"
            type="text"
            value={row.location}
            onChange={(e) => update('location', e.target.value)}
          />
        </label>
        <label className="st-trace-edit-field">
          <span className="st-trace-edit-field__label">状态</span>
          <input
            className="st-trace-edit-field__input st-trace-edit-field__input--single"
            type="text"
            value={row.status}
            onChange={(e) => update('status', e.target.value)}
          />
        </label>
        <label className="st-trace-edit-field">
          <span className="st-trace-edit-field__label">修为</span>
          <input
            className="st-trace-edit-field__input st-trace-edit-field__input--single"
            type="text"
            value={row.power_level}
            onChange={(e) => update('power_level', e.target.value)}
          />
        </label>
        <label className="st-trace-edit-field st-trace-char-edit-card__wide">
          <span className="st-trace-edit-field__label">身体状态</span>
          <input
            className="st-trace-edit-field__input st-trace-edit-field__input--single"
            type="text"
            value={row.body_state}
            onChange={(e) => update('body_state', e.target.value)}
          />
        </label>
        <label className="st-trace-edit-field st-trace-char-edit-card__wide">
          <span className="st-trace-edit-field__label">关系变化</span>
          <textarea
            className="st-trace-edit-field__input"
            rows={2}
            value={row.relationships_text}
            onChange={(e) => update('relationships_text', e.target.value)}
            placeholder="每行一条，如：林父 → 丈夫"
          />
        </label>
      </div>
    </article>
  )
}

/** 状态追踪页：本章是否可审阅/补录（须已写正文且已状态更新） */
function resolveStateTraceChapterGate(chapter, writtenChapters, tracedChapterSet) {
  const ch = Number(chapter)
  if (!ch || ch < 1) {
    return { ready: false, reason: '请先从中间栏或左侧选择章节' }
  }
  const written = Array.isArray(writtenChapters) ? writtenChapters : []
  if (!written.includes(ch)) {
    return { ready: false, reason: `第 ${ch} 章尚未撰写正文，请先在正文创作页完成写作` }
  }
  const traced = tracedChapterSet instanceof Set ? tracedChapterSet : new Set()
  if (!traced.has(ch)) {
    return {
      ready: false,
      reason: `第 ${ch} 章尚未执行状态更新，请先在正文页对本章执行「状态更新」后再来审阅或补录`,
    }
  }
  return { ready: true, reason: '' }
}

function renderTraceFieldValue(value) {
  if (value == null || value === '') return null
  if (Array.isArray(value)) {
    const items = value.map((x) => String(x ?? '').trim()).filter(Boolean)
    if (!items.length) return null
    return (
      <ul className="st-detail-list">
        {items.map((line, i) => <li key={i}>{line}</li>)}
      </ul>
    )
  }
  if (typeof value === 'object') {
    return (
      <pre className="st-detail-pre">{JSON.stringify(value, null, 2)}</pre>
    )
  }
  const text = String(value).trim()
  if (!text) return null
  return <p className="st-detail-text">{text}</p>
}

/** 状态追踪 · 单章手动编辑（覆盖详情区） */
function StateTraceEditOverlay({
  trace,
  chapter,
  saving = false,
  onSave,
  onCancel,
}) {
  const ch = chapter ?? trace?.chapter
  const [draft, setDraft] = useState(() => traceToEditDraft(trace))
  const [error, setError] = useState('')

  useEffect(() => {
    setDraft(traceToEditDraft(trace))
    setError('')
  }, [trace, ch])

  const updateField = (key, value) => {
    setDraft((prev) => ({ ...prev, [key]: value }))
    setError('')
  }

  const updateCharRow = (uid, nextRow) => {
    setDraft((prev) => ({
      ...prev,
      character_updates: (prev.character_updates || []).map((row) => (
        row.uid === uid ? nextRow : row
      )),
    }))
    setError('')
  }

  const removeCharRow = (uid) => {
    setDraft((prev) => ({
      ...prev,
      character_updates: (prev.character_updates || []).filter((row) => row.uid !== uid),
    }))
    setError('')
  }

  const addCharRow = () => {
    setDraft((prev) => ({
      ...prev,
      character_updates: [...(prev.character_updates || []), emptyCharEditRow()],
    }))
    setError('')
  }

  const handleSave = async () => {
    const unnamed = (draft.character_updates || []).filter((row) => !String(row.name || '').trim())
    if (unnamed.length) {
      setError('角色变更中有未填写姓名的条目，请补全或删除')
      return
    }
    let suggestions = []
    try {
      suggestions = buildTraceSuggestionsFromDraft(draft, trace)
    } catch (err) {
      setError(String(err?.message || err || '格式错误'))
      return
    }
    if (!suggestions.length) {
      setError('没有检测到修改')
      return
    }
    const result = await onSave?.(Number(ch), suggestions)
    if (result?.ok) {
      onCancel?.()
      return
    }
    setError(String(result?.message || '保存失败'))
  }

  return (
    <div className="st-trace-edit-overlay" role="dialog" aria-label={`第 ${ch} 章追踪编辑`}>
      <div className="st-trace-edit-overlay__panel">
        <header className="st-trace-edit-overlay__head">
          <h4 className="st-trace-edit-overlay__title">编辑第 {ch} 章状态追踪</h4>
          <div className="st-trace-edit-overlay__head-actions">
            <button
              type="button"
              className="st-trace-row__head-btn"
              disabled={saving}
              onClick={onCancel}
            >
              取消
            </button>
            <button
              type="button"
              className="st-trace-row__head-btn st-trace-row__head-btn--primary"
              disabled={saving}
              onClick={handleSave}
            >
              {saving ? '保存中…' : '保存'}
            </button>
          </div>
        </header>
        <div className="st-trace-edit-overlay__body">
          <label className="st-trace-edit-field">
            <span className="st-trace-edit-field__label">本章剧情摘要</span>
            <textarea
              className="st-trace-edit-field__input"
              rows={5}
              value={draft.chapter_synopsis}
              onChange={(e) => updateField('chapter_synopsis', e.target.value)}
              placeholder="180–250 字本章叙事记忆"
            />
          </label>
          <label className="st-trace-edit-field">
            <span className="st-trace-edit-field__label">章末态势</span>
            <textarea
              className="st-trace-edit-field__input"
              rows={3}
              value={draft.ending_stance}
              onChange={(e) => updateField('ending_stance', e.target.value)}
              placeholder="本章结束时的局势与走向"
            />
          </label>
          <label className="st-trace-edit-field">
            <span className="st-trace-edit-field__label">章末地点</span>
            <input
              className="st-trace-edit-field__input st-trace-edit-field__input--single"
              type="text"
              value={draft.location}
              onChange={(e) => updateField('location', e.target.value)}
              placeholder="例：林家土墙屋"
            />
          </label>
          <label className="st-trace-edit-field">
            <span className="st-trace-edit-field__label">遗留钩子</span>
            <textarea
              className="st-trace-edit-field__input"
              rows={4}
              value={draft.legacy_hooks}
              onChange={(e) => updateField('legacy_hooks', e.target.value)}
              placeholder="每行一条遗留钩子"
            />
          </label>
          <section className="st-trace-edit-section">
            <div className="st-trace-edit-section__head">
              <h5 className="st-trace-edit-section__title">角色变更</h5>
              <button
                type="button"
                className="st-trace-row__head-btn st-trace-row__head-btn--primary"
                onClick={addCharRow}
              >
                + 添加角色
              </button>
            </div>
            {(draft.character_updates || []).length === 0 ? (
              <p className="st-trace-edit-section__hint">暂无角色变更。点击「添加角色」录入本章涉及的角色变化。</p>
            ) : (
              <div className="st-trace-char-edit-list">
                {(draft.character_updates || []).map((row) => (
                  <StateTraceCharEditCard
                    key={row.uid}
                    row={row}
                    onChange={(next) => updateCharRow(row.uid, next)}
                    onRemove={removeCharRow}
                    canRemove={(draft.character_updates || []).length > 0}
                  />
                ))}
              </div>
            )}
          </section>
          <label className="st-trace-edit-field">
            <span className="st-trace-edit-field__label">已回收实体</span>
            <textarea
              className="st-trace-edit-field__input"
              rows={3}
              value={draft.resolved_entities_lines}
              onChange={(e) => updateField('resolved_entities_lines', e.target.value)}
              placeholder="每行一个实体名称"
            />
          </label>
          <label className="st-trace-edit-field">
            <span className="st-trace-edit-field__label">伏笔 · 新增</span>
            <textarea
              className="st-trace-edit-field__input"
              rows={3}
              value={draft.foreshadow_新增}
              onChange={(e) => updateField('foreshadow_新增', e.target.value)}
              placeholder="每行一条新增伏笔"
            />
          </label>
          <label className="st-trace-edit-field">
            <span className="st-trace-edit-field__label">伏笔 · 激活</span>
            <textarea
              className="st-trace-edit-field__input"
              rows={2}
              value={draft.foreshadow_激活}
              onChange={(e) => updateField('foreshadow_激活', e.target.value)}
              placeholder="每行一条激活伏笔"
            />
          </label>
          <label className="st-trace-edit-field">
            <span className="st-trace-edit-field__label">伏笔 · 回收</span>
            <textarea
              className="st-trace-edit-field__input"
              rows={2}
              value={draft.foreshadow_回收}
              onChange={(e) => updateField('foreshadow_回收', e.target.value)}
              placeholder="每行一条回收伏笔"
            />
          </label>
          {error && <p className="st-trace-edit-overlay__error">{error}</p>}
        </div>
      </div>
    </div>
  )
}

/** 状态追踪 · 单章完整详情（中间栏展开） */
function StateTraceDetailPanel({ trace, chapter }) {
  const ch = chapter ?? trace?.chapter
  if (!trace) {
    return (
      <div className="st-detail-panel st-detail-panel--empty">
        <p>第 {ch} 章暂无状态追踪记录。请先在正文页完成写作并执行「状态更新」。</p>
      </div>
    )
  }
  const summary = trace.trace_summary && typeof trace.trace_summary === 'object' ? trace.trace_summary : {}
  const plot = trace.current_plot && typeof trace.current_plot === 'object' ? trace.current_plot : {}
  const charUpdates = Array.isArray(trace.character_updates) ? trace.character_updates : []
  const resolved = Array.isArray(trace.resolved_entities) ? trace.resolved_entities : []
  const foreshadow = trace.foreshadow_changes && typeof trace.foreshadow_changes === 'object'
    ? trace.foreshadow_changes
    : {}
  const legacyFs = foreshadow.legacy && typeof foreshadow.legacy === 'object' ? foreshadow.legacy : {}
  const title = String(trace.chapter_title || '').trim()
  // 本章剧情摘要：新字段 chapter_synopsis 优先；兼容旧数据从 trace_summary.本章情节 / current_plot.本章情节 退化
  const chapterSynopsis = String(
    trace.chapter_synopsis
      ?? summary.本章情节
      ?? plot.本章情节
      ?? '',
  ).trim()
  // 章末态势：新 trace_summary.章末态势 优先；兼容旧 trace_summary.主线 / current_plot.故事走向
  const endingStance = String(
    summary.章末态势 ?? summary.主线 ?? plot.故事走向 ?? '',
  ).trim()

  return (
    <div className="st-detail-panel">
      <header className="st-detail-panel__head">
        <h3 className="st-detail-panel__title">
          第 {ch} 章{title ? ` · ${title}` : ''} · 状态追踪详情
        </h3>
        {trace.created_at && (
          <span className="st-detail-panel__meta">生成于 {String(trace.created_at).slice(0, 19).replace('T', ' ')}</span>
        )}
        {trace.patched_at && (
          <span className="st-detail-panel__meta">补录于 {String(trace.patched_at).slice(0, 19).replace('T', ' ')}</span>
        )}
      </header>
      <p className="st-detail-panel__desc">
        本章剧情变化与事件摘要，供后续章节写作时作为上下文参考。
      </p>

      {chapterSynopsis ? (
        <section className="st-detail-section st-detail-section--synopsis">
          <h4>本章剧情摘要</h4>
          <p className="st-detail-synopsis">{chapterSynopsis}</p>
        </section>
      ) : (
        <section className="st-detail-section st-detail-section--synopsis st-detail-section--empty">
          <h4>本章剧情摘要</h4>
          <p className="st-detail-hint">尚未生成。可让 Agent 重跑状态更新，本字段为后续章节写作提供 180–250 字本章叙事记忆。</p>
        </section>
      )}

      <section className="st-detail-section">
        <h4>追踪摘要</h4>
        {endingStance && (
          <div className="st-detail-kv st-detail-kv--stance">
            <span>章末态势</span><p>{endingStance}</p>
          </div>
        )}
        {summary.地点 && <div className="st-detail-kv"><span>章末地点</span><p>{summary.地点}</p></div>}
        {summary.角色变更数 && (
          <div className="st-detail-kv">
            <span>角色变更</span>
            <p>核{summary.角色变更数.core || 0} · 重{summary.角色变更数.major || 0} · 次{summary.角色变更数.minor || 0}</p>
          </div>
        )}
        {Array.isArray(summary.高优先角色) && summary.高优先角色.length > 0 && (
          <div className="st-detail-kv">
            <span>高优先角色</span>
            <div className="st-trace-row__chars">
              {summary.高优先角色.map((name) => (
                <span key={name} className="st-char-chip">{name}</span>
              ))}
            </div>
          </div>
        )}
        {normalizeTraceHooks(summary.遗留钩子).length > 0 && (
          <div className="st-detail-kv">
            <span>遗留钩子</span>
            <ul className="st-detail-list">
              {normalizeTraceHooks(summary.遗留钩子).map((line, i) => <li key={i}>{line}</li>)}
            </ul>
          </div>
        )}
      </section>

      {charUpdates.length > 0 && (
        <section className="st-detail-section">
          <h4>角色变更（{charUpdates.length}）</h4>
          <div className="st-detail-char-grid">
            {charUpdates.map((cu, i) => (
              <article key={`${cu?.name || 'char'}-${i}`} className="st-detail-char-card">
                <header>
                  <strong>{cu?.name || '未命名'}</strong>
                  {cu?.importance && <span className="st-badge st-badge--stat">{cu.importance}</span>}
                </header>
                {cu?.event && <p><em>事件</em>{cu.event}</p>}
                {cu?.location && <p><em>地点</em>{cu.location}</p>}
                {cu?.status && <p><em>状态</em>{cu.status}</p>}
                {cu?.power_level && <p><em>修为</em>{cu.power_level}</p>}
                {cu?.body_state && <p><em>身体</em>{cu.body_state}</p>}
                {Array.isArray(cu?.relationships) && cu.relationships.length > 0 && (
                  <p><em>关系</em>{cu.relationships.join('、')}</p>
                )}
              </article>
            ))}
          </div>
        </section>
      )}

      {resolved.length > 0 && (
        <section className="st-detail-section">
          <h4>已回收实体</h4>
          {renderTraceFieldValue(resolved)}
        </section>
      )}

      {(legacyFs.新增?.length || legacyFs.激活?.length || legacyFs.回收?.length || foreshadow.outline_ops?.length) ? (
        <section className="st-detail-section">
          <h4>伏笔变更</h4>
          {['新增', '激活', '回收'].map((k) => (
            Array.isArray(legacyFs[k]) && legacyFs[k].length > 0 ? (
              <div key={k} className="st-detail-kv">
                <span>{k}</span>
                {renderTraceFieldValue(legacyFs[k])}
              </div>
            ) : null
          ))}
          {Array.isArray(foreshadow.outline_ops) && foreshadow.outline_ops.length > 0 && (
            <div className="st-detail-kv">
              <span>大纲操作</span>
              {renderTraceFieldValue(foreshadow.outline_ops)}
            </div>
          )}
        </section>
      ) : null}
    </div>
  )
}

/** 状态追踪 · 单章账本行（状态追踪页 / 块纲时间线共用） */
function StateTraceChapterRow({
  chapter,
  trace,
  active = false,
  onSelect,
  detailOpen = false,
  onOpenDetail,
  onCloseDetail,
  onSaveTrace,
  savingTrace = false,
}) {
  const ch = chapter ?? trace?.chapter
  const [editOpen, setEditOpen] = useState(false)
  const raw = trace?.trace_summary
  const summary = raw && typeof raw === 'object' ? raw : {}
  const plotObj = trace?.current_plot && typeof trace.current_plot === 'object' ? trace.current_plot : {}
  const chapterPlot = String(summary.本章情节 ?? plotObj.本章情节 ?? '').trim()
  const mainline = chapterPlot || (typeof raw === 'string' ? raw.trim() : String(summary.主线 ?? plotObj.故事走向 ?? '').trim())
  const location = String(summary.地点 ?? '').trim()
  const chars = Array.isArray(summary.高优先角色)
    ? summary.高优先角色.map(x => String(x ?? '').trim()).filter(Boolean)
    : []
  const hooks = normalizeTraceHooks(summary.遗留钩子)
  const count = summary.角色变更数 || {}
  const hasStat = (count.core || 0) + (count.major || 0) + (count.minor || 0) > 0
  const title = String(trace?.chapter_title ?? '').trim()
  const hasBody = Boolean(mainline || location || chars.length || hooks.length)

  const selectable = typeof onSelect === 'function' && ch != null
  const canDetail = Boolean(trace && hasBody)
  const canOpenDetail = typeof onOpenDetail === 'function' && canDetail
  const canCloseDetail = typeof onCloseDetail === 'function'

  useEffect(() => {
    if (!detailOpen) setEditOpen(false)
  }, [detailOpen])

  const handleRowClick = (e) => {
    if (e.target.closest('.st-trace-row__head-btn')) return
    if (!selectable) return
    const num = Number(ch)
    if (!active) onSelect(num)
    if (!detailOpen && canOpenDetail) onOpenDetail(num)
  }

  const handleOpenEdit = (e) => {
    e.stopPropagation()
    if (!detailOpen && canOpenDetail) onOpenDetail(Number(ch))
    setEditOpen(true)
  }

  return (
    <article
      className={`st-trace-row${hasBody ? '' : ' st-trace-row--empty'}${active ? ' st-trace-row--active' : ''}${selectable ? ' st-trace-row--selectable' : ''}${detailOpen ? ' st-trace-row--expanded' : ''}${editOpen ? ' st-trace-row--editing' : ''}`}
      role={selectable ? 'button' : undefined}
      tabIndex={selectable ? 0 : undefined}
      onClick={selectable ? handleRowClick : undefined}
      onKeyDown={selectable ? (e) => {
        if (e.target.closest('.st-trace-row__head-btn')) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          const num = Number(ch)
          if (!active) onSelect(num)
          if (!detailOpen && canOpenDetail) onOpenDetail(num)
        }
      } : undefined}
    >
      <div className="st-trace-row__rail" aria-hidden>
        <span className="st-trace-row__num">{ch}</span>
      </div>
      <div className="st-trace-row__content">
        <header className="st-trace-row__head">
          {title ? (
            <span className="st-trace-row__title">{title}</span>
          ) : (
            <span className="st-trace-row__title st-trace-row__title--muted">第 {ch} 章</span>
          )}
          <div className="st-trace-row__head-actions">
            {(location || hasStat) && (
              <div className="st-trace-row__badges">
                {location && (
                  <span className="st-badge st-badge--loc" title={location}>{location}</span>
                )}
                {hasStat && (
                  <span className="st-badge st-badge--stat" title="本章角色变更">
                    核{count.core || 0}·重{count.major || 0}·次{count.minor || 0}
                  </span>
                )}
              </div>
            )}
            {canDetail && (
              <div className="st-trace-row__toolbar">
                {!detailOpen && canOpenDetail && (
                  <button
                    type="button"
                    className="st-trace-row__head-btn"
                    onClick={(e) => {
                      e.stopPropagation()
                      const num = Number(ch)
                      if (!active) onSelect(num)
                      onOpenDetail(num)
                    }}
                  >
                    展开
                  </button>
                )}
                {detailOpen && canCloseDetail && (
                  <>
                    {typeof onSaveTrace === 'function' && (
                      <button
                        type="button"
                        className="st-trace-row__head-btn st-trace-row__head-btn--accent"
                        disabled={editOpen || savingTrace}
                        onClick={handleOpenEdit}
                      >
                        编辑
                      </button>
                    )}
                    <button
                      type="button"
                      className="st-trace-row__head-btn st-trace-row__head-btn--primary"
                      onClick={(e) => {
                        e.stopPropagation()
                        setEditOpen(false)
                        onCloseDetail()
                      }}
                    >
                      折叠
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </header>
        {!hasBody ? (
          <p className="st-trace-row__empty">无追踪详情</p>
        ) : (
          <>
            {mainline && <p className="st-trace-row__plot">{mainline}</p>}
            {chars.length > 0 && (
              <div className="st-trace-row__chars">
                {chars.map(name => (
                  <span key={name} className="st-char-chip">{name}</span>
                ))}
              </div>
            )}
            {hooks.length > 0 && (
              <ul className="st-trace-row__hooks">
                {hooks.map((line, i) => {
                  const parts = line.split(/\s*\+\s*/).map(s => s.trim()).filter(Boolean)
                  return (
                    <li key={i}>
                      {parts.length > 1 ? (
                        <span className="st-hook-parts">
                          {parts.map((part, j) => (
                            <span key={j}>
                              {j > 0 && <span className="st-hook-sep">→</span>}
                              {part}
                            </span>
                          ))}
                        </span>
                      ) : line}
                    </li>
                  )
                })}
              </ul>
            )}
          </>
        )}
      </div>
      {detailOpen && canDetail && (
        <div className="st-trace-row__detail">
          <StateTraceDetailPanel trace={trace} chapter={ch} />
          {editOpen && typeof onSaveTrace === 'function' && (
            <StateTraceEditOverlay
              trace={trace}
              chapter={ch}
              saving={savingTrace}
              onSave={onSaveTrace}
              onCancel={() => setEditOpen(false)}
            />
          )}
        </div>
      )}
    </article>
  )
}

function _StateTraceLedgerList({ traces }) {
  if (!traces?.length) return null
  return (
    <div className="st-trace-list st-trace-list--scroll block-timeline-traces-inner">
      {traces.map((trace, i) => (
        <StateTraceChapterRow key={`${trace.chapter}-${i}`} trace={trace} />
      ))}
    </div>
  )
}

/**
 * 双击进入编辑，失焦自动保存，Escape 取消。
 * onCommit 未传时退化为纯展示。
 */
function InlineEditCell({ value, placeholder = '暂无记录', onCommit, multiline = false }) {
  const [editing, setEditing] = useState(false)
  const [local, setLocal] = useState('')
  const taRef = useRef(null)

  useEffect(() => { if (!editing) setLocal(String(value ?? '')) }, [value, editing])
  useEffect(() => {
    if (editing && taRef.current) {
      taRef.current.focus()
      try { taRef.current.select() } catch { /* ignore */ }
    }
  }, [editing])

  if (!onCommit) {
    return <span className={!String(value ?? '').trim() ? 'is-placeholder-text' : ''}>{String(value ?? '') || placeholder}</span>
  }

  if (!editing) {
    return (
      <span
        className={`entity-inline-edit-target${!String(value ?? '').trim() ? ' is-placeholder-text' : ''}`}
        onDoubleClick={(e) => { e.preventDefault(); setLocal(String(value ?? '')); setEditing(true) }}
        title="双击编辑"
      >
        {String(value ?? '') || placeholder}
      </span>
    )
  }

  const rows = multiline ? Math.min(10, Math.max(2, Math.ceil((local.length || 0) / 36))) : 2
  return (
    <textarea
      ref={taRef}
      className="entity-inline-edit-active"
      rows={rows}
      value={local}
      spellCheck={false}
      onChange={(e) => setLocal(e.target.value)}
      onBlur={() => {
        setEditing(false)
        if (local !== String(value ?? '')) onCommit(local)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.preventDefault(); setLocal(String(value ?? '')); setEditing(false) }
      }}
    />
  )
}

function CollapsibleBlock({ title, meta, defaultOpen = true, className = '', children }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className={`entity-collapsible ${open ? 'open' : ''} ${className}`.trim()}>
      <button
        type="button"
        className="entity-collapsible-header"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="entity-collapsible-title">{title}</span>
        {meta != null && meta !== '' && (
          <span className="entity-collapsible-meta">{meta}</span>
        )}
        <span className="entity-collapsible-arrow" aria-hidden>{open ? '▼' : '▶'}</span>
      </button>
      {open && <div className="entity-collapsible-body">{children}</div>}
    </div>
  )
}

function DetailsBlock({ defaultOpen = false, className = '', summary, children }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <details
      className={className}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      {summary}
      {children}
    </details>
  )
}

function RelationGraph({ relationships, onRelationshipsChange }) {
  const rels = (relationships && typeof relationships === 'object' && !Array.isArray(relationships))
    ? relationships
    : {}
  const entries = Object.entries(rels)
  const editable = !!onRelationshipsChange
  const [newName, setNewName] = useState('')
  const [newRel, setNewRel] = useState('')

  const apply = (next) => {
    if (onRelationshipsChange) onRelationshipsChange(next)
  }

  const handleNameChange = (oldName, newName) => {
    const trimmed = newName.trim()
    if (!trimmed || trimmed === oldName) return
    const next = { ...rels }
    const val = next[oldName]
    delete next[oldName]
    next[trimmed] = val
    apply(next)
  }

  const handleRelChange = (name, newRel) => {
    apply({ ...rels, [name]: newRel })
  }

  const handleDelete = (name) => {
    if (!window.confirm(`确定删除与「${name}」的关系？`)) return
    const next = { ...rels }
    delete next[name]
    apply(next)
  }

  const handleAdd = () => {
    const n = newName.trim()
    if (!n) return
    if (rels[n] != null && !window.confirm(`已存在与「${n}」的关系，是否覆盖？`)) return
    apply({ ...rels, [n]: newRel.trim() })
    setNewName('')
    setNewRel('')
  }

  if (!entries.length && !editable) return null

  return (
    <div className="rel-editable-wrap">
      <div className="rel-editable-list">
        <table className="ability-table rel-flat-table">
          <thead>
            <tr>
              <th>对象</th>
              <th>关系</th>
              {editable && <th className="rel-actions-th">操作</th>}
            </tr>
          </thead>
          <tbody>
            {entries.map(([name, rel]) => (
              <tr key={name}>
                <td className="ability-table-name">
                  {editable
                    ? <InlineEditCell
                        value={name}
                        placeholder="对象名"
                        onCommit={(v) => handleNameChange(name, v)}
                      />
                    : name}
                </td>
                <td className="ability-table-level">
                  {editable
                    ? <InlineEditCell
                        value={rel}
                        placeholder="关系描述"
                        onCommit={(v) => handleRelChange(name, v)}
                      />
                    : (rel || '—')}
                </td>
                {editable && (
                  <td className="rel-actions-cell">
                    <button
                      type="button"
                      className="btn-ghost btn-sm rel-delete-btn"
                      onClick={() => handleDelete(name)}
                      title="删除此关系"
                    >
                      删除
                    </button>
                  </td>
                )}
              </tr>
            ))}
            {!entries.length && editable && (
              <tr>
                <td colSpan={3} className="rel-empty-hint">暂无关系，可在下方添加</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {editable && (
        <div className="rel-add-row">
          <input
            type="text"
            className="rel-add-input"
            placeholder="对象名"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleAdd() }}
          />
          <input
            type="text"
            className="rel-add-input"
            placeholder="关系"
            value={newRel}
            onChange={(e) => setNewRel(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleAdd() }}
          />
          <button type="button" className="btn-ghost btn-sm" onClick={handleAdd} disabled={!newName.trim()}>
            + 添加
          </button>
        </div>
      )}
    </div>
  )
}

function formatEntityAttrText(value) {
  if (value == null || value === '') return ''
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  if (Array.isArray(value)) {
    return value.map((item) => formatEntityAttrText(item)).filter(Boolean).join(' / ')
  }
  if (typeof value === 'object') {
    const preferred = [value.name, value.label, value.title, value.description, value.summary, value.text]
      .filter((part) => part != null && String(part).trim())
      .map((part) => String(part).trim())
    if (preferred.length) return [...new Set(preferred)].join(' · ')
    try {
      return Object.entries(value)
        .filter(([, v]) => v != null && v !== '')
        .map(([k, v]) => `${k}: ${formatEntityAttrText(v)}`)
        .join('；')
    } catch {
      return JSON.stringify(value)
    }
  }
  return String(value)
}

function StateFieldCard({ label, value, placeholder, multiline = false, onCommit }) {
  return (
    <div className="dossier-field">
      <div className="dossier-field-label">{label}</div>
      <div className="dossier-field-value">
        {onCommit
          ? (
            <InlineEditCell
              value={value}
              placeholder={placeholder}
              multiline={multiline}
              onCommit={onCommit}
            />
          )
          : <span>{value || placeholder}</span>}
      </div>
    </div>
  )
}

function EntityStateView({ state, onSave }) {
  if (!state || !Object.keys(state).length) return null
  const {
    location, status, emotional_state,
    current_goal, current_action,
    power_level, abilities, holdings, resources, body_state,
    relationships: _relationships,
    ...rest
  } = state
  const restFiltered = Object.fromEntries(
    Object.entries(rest).filter(([k, v]) =>
      v !== '' && v !== null && v !== undefined &&
      !(typeof v === 'object' && !Object.keys(v).length) &&
      !['cultivation_system', 'cultivation', 'body_condition', 'combat_profile',
        'resource_state', 'action_phase', 'busy_until', 'with_whom', 'follow_target',
        'default_station', 'can_independent_move', 'location_transition_verified',
        'transition_note', 'relations', 'equipment', 'emotional_state'].includes(k)
    )
  )
  const save = onSave ? (key) => (val) => onSave(key, val) : () => undefined
  const fields = [
    ['位置', location, '暂无位置', false, 'location'],
    ['境界', power_level, '暂无记录', false, 'power_level'],
    ['情绪', emotional_state, '暂无情绪', false, 'emotional_state'],
    ['状态', status, '暂无记录', false, 'status'],
    ['身体', body_state, '正常', false, 'body_state'],
    ['短期目标', current_goal, '暂无目标', true, 'current_goal'],
    ['当前行动', current_action, '暂无行动', true, 'current_action'],
    ['能力', abilities, '暂无记录', true, 'abilities'],
    ['持有物', holdings, '暂无记录', true, 'holdings'],
    ['资源', resources, '暂无记录', true, 'resources'],
  ]

  return (
    <div className="entity-state-view dossier-field-list">
      {fields.map(([label, value, placeholder, multiline, key]) => (
        <StateFieldCard
          key={key}
          label={label}
          value={value}
          placeholder={placeholder}
          multiline={multiline}
          onCommit={save(key)}
        />
      ))}
      {Object.entries(restFiltered).map(([k, v]) => (
        <StateFieldCard
          key={k}
          label={k}
          value={typeof v === 'object' ? formatEntityAttrText(v) : String(v)}
          placeholder="暂无记录"
          multiline
          onCommit={typeof v === 'object' ? undefined : save(k)}
        />
      ))}
    </div>
  )
}

function ExpandableCardContent({ children, maxHeight = 260 }) {
  const [expanded, setExpanded] = useState(false)
  const [overflow, setOverflow] = useState(false)
  const contentRef = useRef(null)

  useEffect(() => {
    const el = contentRef.current
    if (!el) return
    const checkOverflow = () => {
      setOverflow(el.scrollHeight > maxHeight + 2)
    }
    checkOverflow()

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(checkOverflow)
      ro.observe(el)
      return () => ro.disconnect()
    }

    window.addEventListener('resize', checkOverflow)
    return () => window.removeEventListener('resize', checkOverflow)
  }, [children, maxHeight])

  return (
    <>
      <div
        ref={contentRef}
        className={`expandable-card-content ${expanded ? 'expanded' : ''}`}
        style={{ maxHeight: expanded ? 'none' : `${maxHeight}px` }}
      >
        {children}
      </div>
      {overflow && (
        <div className="expandable-toggle-wrap">
          <button
            className="expandable-toggle"
            onClick={() => setExpanded(v => !v)}
          >
            {expanded ? '收起' : '展开更多'}
          </button>
        </div>
      )}
    </>
  )
}

function NonCharacterStateView({ state, entityType, keyAttributes, onSaveCurrentState, onSaveKeyAttr }) {
  const currentState = state && typeof state === 'object' ? state : {}
  const attrs = keyAttributes && typeof keyAttributes === 'object' ? keyAttributes : {}

  // rows: [label, value, placeholder, saveCallback]
  const rows = []
  if (entityType === 'locations') {
    rows.push(['当前状态', currentState.status, '暂无记录', onSaveCurrentState ? (v) => onSaveCurrentState('status', v) : null])
    rows.push(['描述', attrs.description, '暂无描述', onSaveKeyAttr ? (v) => onSaveKeyAttr('description', v) : null])
    rows.push(['危险/特殊', attrs.hazard, '暂无记录', onSaveKeyAttr ? (v) => onSaveKeyAttr('hazard', v) : null])
  } else if (entityType === 'items') {
    rows.push(['持有者', currentState.owner, '暂无持有者', onSaveCurrentState ? (v) => onSaveCurrentState('owner', v) : null])
    rows.push(['当前状态', currentState.status, '暂无记录', onSaveCurrentState ? (v) => onSaveCurrentState('status', v) : null])
    rows.push(['描述', attrs.description, '暂无描述', onSaveKeyAttr ? (v) => onSaveKeyAttr('description', v) : null])
    rows.push(['类别', attrs.category, '暂无类别', onSaveKeyAttr ? (v) => onSaveKeyAttr('category', v) : null])
    rows.push(['效果', attrs.effect, '暂无记录', onSaveKeyAttr ? (v) => onSaveKeyAttr('effect', v) : null])
  } else if (entityType === 'factions') {
    rows.push(['当前状态', currentState.status, '暂无记录', onSaveCurrentState ? (v) => onSaveCurrentState('status', v) : null])
    rows.push(['立场', attrs.stance, '暂无立场', onSaveKeyAttr ? (v) => onSaveKeyAttr('stance', v) : null])
    rows.push(['目标', attrs.goal, '暂无目标', onSaveKeyAttr ? (v) => onSaveKeyAttr('goal', v) : null])
    rows.push(['主要冲突', attrs.conflict_with, '暂无记录', onSaveKeyAttr ? (v) => onSaveKeyAttr('conflict_with', v) : null])
  } else {
    Object.entries(currentState).forEach(([k, v]) => {
      rows.push([k, v, '暂无记录', onSaveCurrentState ? (val) => onSaveCurrentState(k, val) : null])
    })
  }

  return (
    <div className="dossier-field-list">
      {rows.map(([label, value, placeholder, onCommit]) => {
        if (typeof value === 'object' && value !== null) {
          return (
            <StateFieldCard
              key={label}
              label={label}
              value={formatEntityAttrText(value)}
              placeholder={placeholder}
            />
          )
        }
        return (
          <StateFieldCard
            key={label}
            label={label}
            value={value}
            placeholder={placeholder}
            multiline
            onCommit={onCommit || undefined}
          />
        )
      })}
    </div>
  )
}

function formatNonCharacterPreview(entity) {
  const currentState = entity?.current_state || {}
  const keyAttributes = entity?.key_attributes || {}
  if (entity?.type === 'locations') {
    return [
      currentState.status ? `状态:${currentState.status}` : '',
      keyAttributes.description ? `描述:${keyAttributes.description}` : '',
      keyAttributes.hazard ? `危险:${keyAttributes.hazard}` : ''
    ].filter(Boolean).join(' · ')
  }
  if (entity?.type === 'items') {
    return [
      currentState.owner ? `持有者:${currentState.owner}` : '',
      currentState.status ? `状态:${currentState.status}` : '',
      keyAttributes.category ? `类别:${keyAttributes.category}` : '',
      keyAttributes.effect ? `效果:${keyAttributes.effect}` : ''
    ].filter(Boolean).join(' · ')
  }
  if (entity?.type === 'factions') {
    return [
      currentState.status ? `状态:${currentState.status}` : '',
      keyAttributes.stance ? `立场:${keyAttributes.stance}` : '',
      keyAttributes.goal ? `目标:${keyAttributes.goal}` : ''
    ].filter(Boolean).join(' · ')
  }
  return Object.entries(currentState).filter(([, v]) => v).map(([k, v]) => `${k}:${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ')
}

const LOGIC_VERDICT_CLS = {
  pass: 'logic-verdict-pass',
  rewrite: 'logic-verdict-rewrite',
  regenerate: 'logic-verdict-regenerate',
}

function _ChapterLogicSidebar({
  novelName,
  chapter,
  review,
  loading,
  onRefresh,
  onRefineWithIssues,
  onRegenerateChapter,
  onRecheckLogic,
  refineBusy = false,
  recheckBusy = false,
  recheckStatus = '',
  canRegenerateChapter = false,
  canRefineFromIssues = false,
  latestChapterNumber = null,
  pendingRefinedIssueCount = 0,
  importMode = 'all',
  onImportModeChange,
  onRequestConfirm,
  onShowAlert,
}) {
  const [selectedIndices, setSelectedIndices] = useState(() => new Set())
  const [resolvingAll, setResolvingAll] = useState(false)

  useEffect(() => {
    if (!review) {
      setSelectedIndices(new Set())
      return
    }
    setSelectedIndices(new Set(getOpenIssueIndices(review)))
  }, [chapter, review])

  if (!chapter) {
    return <p className="chapter-logic-empty">选择章节后显示该章质量评估</p>
  }
  if (loading) {
    return <p className="chapter-logic-empty">加载评估记录…</p>
  }
  if (!review) {
    return (
      <div className="chapter-logic-empty-block">
        <p className="chapter-logic-empty">本章暂无保存的质量评估记录。</p>
        <p className="chapter-logic-hint">生成章节并通过逻辑检查后会自动写入；若当时判定 pass 且问题为空，此处也可能无列表。</p>
      </div>
    )
  }
  const issues = Array.isArray(review.问题列表) ? review.问题列表 : []
  const verdict = review.verdict || '—'
  const vcls = LOGIC_VERDICT_CLS[verdict] || 'logic-verdict-other'
  const openIndices = getOpenIssueIndices(review)
  const openCount = openIndices.length
  const selectedOpen = [...selectedIndices].filter((idx) => getIssueUserStatus(review, idx) === 'open')
  const selectedCount = selectedOpen.length
  const importPreview = formatLogicIssuesForRefine(review, { mode: importMode, openOnly: true })
  const selectedPreview = formatLogicIssuesForRefine(review, {
    indices: selectedOpen,
    mode: importMode,
    openOnly: true,
  })
  const showRegenerateHeader = verdict === 'regenerate' || reviewHasStructuralOpenIssues(review)
  const canRecheck = issues.length > 0 && canRefineFromIssues
  const recheckDisabledReason = !canRefineFromIssues
    ? `重新检验仅支持最后一章${latestChapterNumber ? `（当前最新：第${latestChapterNumber}章）` : ''}`
    : !issues.length
      ? '暂无问题条目，无需重新检验'
      : '对当前正文验证上轮问题是否已修复（不更新世界状态）'

  const setStatus = async (idx, status) => {
    try {
      await patchChapterLogicIssue(novelName, chapter, idx, status)
      onRefresh && onRefresh()
    } catch (e) {
      onShowAlert?.({
        title: '更新失败',
        message: formatApiErrorMessage(e, '更新失败'),
      })
    }
  }

  const resolveAllOpen = async () => {
    if (!openCount || resolvingAll) return
    const ok = onRequestConfirm
      ? await onRequestConfirm({
          title: '全部标记已解决',
          message: `将 ${openCount} 条待处理意见全部标记为「已解决」？`,
          confirmLabel: '确认标记',
        })
      : window.confirm(`将 ${openCount} 条待处理意见全部标记为「已解决」？`)
    if (!ok) return
    setResolvingAll(true)
    try {
      for (const idx of openIndices) {
        await patchChapterLogicIssue(novelName, chapter, idx, 'resolved')
      }
      onRefresh && onRefresh()
    } catch (e) {
      onShowAlert?.({
        title: '批量更新失败',
        message: formatApiErrorMessage(e, '批量更新失败'),
      })
    } finally {
      setResolvingAll(false)
    }
  }

  const toggleSelected = (idx, checked) => {
    setSelectedIndices((prev) => {
      const next = new Set(prev)
      if (checked) next.add(idx)
      else next.delete(idx)
      return next
    })
  }

  const selectAllOpen = () => setSelectedIndices(new Set(openIndices))
  const clearSelection = () => setSelectedIndices(new Set())

  const statusLabel = (s) =>
    ({ open: '待处理', resolved: '已解决', false_positive: '误判' })[s] || s

  return (
    <div className={`chapter-logic-inner${recheckBusy ? ' chapter-logic-inner--busy' : ''}`}>
      {recheckBusy && (
        <div className="chapter-logic-busy-overlay" aria-live="polite">
          <span className="gen-spinner logic-recheck-btn-spinner" />
          <span>{recheckStatus || '逻辑检验中…'}</span>
        </div>
      )}
      <div className="chapter-logic-title-row">
        <h4 className="chapter-logic-title">质量评估</h4>
        {onRecheckLogic && (
          <button
            type="button"
            className={`btn-small btn-ghost logic-recheck-btn${recheckBusy ? ' logic-recheck-btn--busy' : ''}`}
            disabled={refineBusy || recheckBusy || !canRecheck}
            onClick={() => onRecheckLogic()}
            title={recheckDisabledReason}
          >
            {recheckBusy ? (
              <>
                <span className="gen-spinner logic-recheck-btn-spinner" />
                检验中…
              </>
            ) : '重新检验'}
          </button>
        )}
      </div>
      <div className={`logic-verdict-badge ${vcls}`}>{verdict}</div>
      {review.updated_at && (
        <div className="chapter-logic-meta">更新：{review.updated_at}</div>
      )}
      {review.修复策略 && String(review.修复策略).trim() && (
        <div className="chapter-logic-strategy">
          <span className="vol-detail-label">策略</span>
          <span>{review.修复策略}</span>
        </div>
      )}
      {review.重写原因 && String(review.重写原因).trim() && (
        <div className="chapter-logic-strategy">
          <span className="vol-detail-label">重因</span>
          <span>{review.重写原因}</span>
        </div>
      )}

      {pendingRefinedIssueCount > 0 && canRefineFromIssues && (
        <p className="chapter-logic-pending-refine-hint" role="note">
          已按 {pendingRefinedIssueCount} 条意见润色并采用，请点击「重新检验」确认是否已修复。
        </p>
      )}

      {showRegenerateHeader && onRegenerateChapter && (
        <div className="chapter-logic-toolbar chapter-logic-toolbar--regen">
          {canRegenerateChapter ? (
            <button
              type="button"
              className="btn-small btn-danger-sm logic-refine-regen-btn"
              disabled={refineBusy || recheckBusy}
              onClick={() => onRegenerateChapter()}
              title="结构级问题建议重新生成本章正文（仅最后一章可用）"
            >
              重新生成本章
            </button>
          ) : (
            <p className="chapter-logic-regen-disabled-hint">
              重新生成仅支持最后一章
              {latestChapterNumber ? `（当前最新：第${latestChapterNumber}章）` : ''}
            </p>
          )}
        </div>
      )}

      {openCount > 0 && onRefineWithIssues && canRefineFromIssues && (
        <div className="chapter-logic-refine-panel">
          <div className="chapter-logic-import-mode">
            <span className="chapter-logic-import-label">导入范围</span>
            <div className="chapter-logic-import-toggle" role="group" aria-label="润色意见导入范围">
              <button
                type="button"
                className={importMode === 'all' ? 'active' : ''}
                onClick={() => onImportModeChange?.('all')}
              >
                全部待处理
              </button>
              <button
                type="button"
                className={importMode === 'text_only' ? 'active' : ''}
                onClick={() => onImportModeChange?.('text_only')}
              >
                仅文字优化
              </button>
            </div>
          </div>
          <div className="chapter-logic-toolbar">
            <button
              type="button"
              className="btn-small btn-primary logic-refine-main-btn"
              disabled={refineBusy || !importPreview.issueCount}
              onClick={() => onRefineWithIssues({ mode: importMode })}
              title="打开润色视图并导入待处理意见，确认后发送"
            >
              按意见润色{importPreview.issueCount ? ` (${importPreview.issueCount})` : ''}
            </button>
            <button
              type="button"
              className="btn-small btn-refine logic-refine-selected-btn"
              disabled={refineBusy || !selectedPreview.issueCount}
              onClick={() => onRefineWithIssues({ indices: selectedOpen, mode: importMode })}
              title="仅导入选中的待处理意见"
            >
              润色选中{selectedCount ? ` (${selectedPreview.issueCount})` : ''}
            </button>
          </div>
          <div className="chapter-logic-selection-bar">
            <button type="button" className="logic-selection-link" onClick={selectAllOpen}>全选</button>
            <span className="logic-selection-sep">·</span>
            <button type="button" className="logic-selection-link" onClick={clearSelection}>清空</button>
            <span className="logic-selection-count">{selectedCount}/{openCount} 已选</span>
          </div>
          <button
            type="button"
            className="btn-small btn-ghost logic-resolve-all-btn"
            disabled={resolvingAll}
            onClick={resolveAllOpen}
          >
            {resolvingAll ? '处理中…' : '全部标记已解决'}
          </button>
          {importPreview.hasStructural && canRegenerateChapter && (
            <p className="chapter-logic-structural-hint">
              含结构级问题，润色可能无法完全修复；可考虑「重新生成本章」。
            </p>
          )}
          {importPreview.hasStructural && !canRegenerateChapter && (
            <p className="chapter-logic-structural-hint">
              含结构级问题；重新生成仅支持最后一章，历史章节请手改或回退后重写。
            </p>
          )}
        </div>
      )}

      {openCount > 0 && onRefineWithIssues && !canRefineFromIssues && (
        <p className="chapter-logic-regen-disabled-hint">
          按意见润色仅支持最后一章
          {latestChapterNumber ? `（当前最新：第${latestChapterNumber}章）` : ''}
        </p>
      )}

      {issues.length === 0 ? (
        <p className="chapter-logic-hint">无问题条目（可能判 pass 且无列表）。</p>
      ) : (
        <ul className="chapter-logic-issue-list">
          {issues.map((item, idx) => {
            const st = getIssueUserStatus(review, idx)
            const sev = item?.严重程度 || ''
            const typ = item?.问题类型 || ''
            const desc = item?.具体描述 || item?.描述 || JSON.stringify(item)
            const isOpen = st === 'open'
            const structural = isStructuralLogicIssue(item)
            const textOpt = isTextOptimizationIssue(item)
            return (
              <li key={idx} className={`chapter-logic-issue chapter-logic-issue--${st}`}>
                <div className="logic-issue-head">
                  {isOpen ? (
                    <label className="logic-issue-check">
                      <input
                        type="checkbox"
                        checked={selectedIndices.has(idx)}
                        onChange={(e) => toggleSelected(idx, e.target.checked)}
                      />
                    </label>
                  ) : (
                    <span className="logic-issue-check-placeholder" aria-hidden />
                  )}
                  <span className="logic-issue-idx">#{idx + 1}</span>
                  {sev && <span className="logic-issue-sev">{sev}</span>}
                  {typ && <span className="logic-issue-type">{typ}</span>}
                  {structural && <span className="logic-issue-structural-tag">结构</span>}
                  {!textOpt && isOpen && importMode === 'text_only' && (
                    <span className="logic-issue-skip-tag">非文字类</span>
                  )}
                  <span className={`logic-issue-user-st logic-st-${st}`}>{statusLabel(st)}</span>
                </div>
                <p className="logic-issue-desc">{desc}</p>
                {item?.修改建议 && (
                  <p className="logic-issue-suggest">建议：{item.修改建议}</p>
                )}
                {isOpen && onRefineWithIssues && canRefineFromIssues && (
                  <div className="logic-issue-quick-actions">
                    <button
                      type="button"
                      className="btn-small btn-refine"
                      disabled={refineBusy}
                      onClick={() => onRefineWithIssues({ indices: [idx], mode: 'all' })}
                    >
                      润色本条
                    </button>
                    {structural && onRegenerateChapter && canRegenerateChapter && (
                      <button
                        type="button"
                        className="btn-small btn-danger-sm"
                        disabled={refineBusy || recheckBusy}
                        onClick={() => onRegenerateChapter({ issueIndex: idx })}
                      >
                        重新生成
                      </button>
                    )}
                  </div>
                )}
                <div className="logic-issue-actions">
                  <button type="button" className={st === 'open' ? 'active' : ''} onClick={() => setStatus(idx, 'open')}>仍待处理</button>
                  <button type="button" className={st === 'resolved' ? 'active' : ''} onClick={() => setStatus(idx, 'resolved')}>已解决</button>
                  <button type="button" className={st === 'false_positive' ? 'active' : ''} onClick={() => setStatus(idx, 'false_positive')}>误判</button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export default function NovelDetail({
  novel,
  onOpenPrompts,
  onOpenWorkflowStudio,
  embedded = false,
  leaveGuardRef,
}) {
  const [chapters, setChapters] = useState([])
  const [pendingChapter, setPendingChapter] = useState(null)
  const [nextWritableChapter, setNextWritableChapter] = useState(1)
  const [aiChapterHint, setAiChapterHint] = useState('')
  const [isFinalizingChapter, setIsFinalizingChapter] = useState(false)
  const [isRefreshingStateMemory, setIsRefreshingStateMemory] = useState(false)
  const [refreshStateMemoryConfirm, setRefreshStateMemoryConfirm] = useState(null)
  const [isRecheckingLogic, setIsRecheckingLogic] = useState(false)
  const isStateUpdateBusy = isRefreshingStateMemory || isFinalizingChapter
  const isLogicRecheckBusy = isRecheckingLogic
  const isChapterAgentBusy = isStateUpdateBusy || isLogicRecheckBusy
  const [writerPromptPickerOpen, setWriterPromptPickerOpen] = useState(false)
  const [chapterExportOpen, setChapterExportOpen] = useState(false)
  const [writerPromptActiveLabel, setWriterPromptActiveLabel] = useState('')
  const writerPromptPickerWrapRef = useRef(null)
  const [selectedChapter, setSelectedChapter] = useState(null)
  const [chapterContent, setChapterContent] = useState('')
  const [editingText, setEditingText] = useState('')
  const [chapterEditorSyncVersion, setChapterEditorSyncVersion] = useState(0)
  /** 工作流运行面板：各节点流式输出（来自 generation.node_streams，delta 不落日志） */
  const [liveNodeStreams, setLiveNodeStreams] = useState({})
  const [hasUnsavedChange, setHasUnsavedChange] = useState(false)
  const [savingContent, setSavingContent] = useState(false)
  const [saveMsg, setSaveMsg] = useState('')
  const [logicReview, setLogicReview] = useState(null)
  const [_logicReviewLoading, setLogicReviewLoading] = useState(false)
  /** 按章记录：润色并采用后待重新检验的意见条数 { [chapterNum]: number[] } */
  const [pendingRefinedIssues, setPendingRefinedIssues] = useState({})
  const [confirmDialog, setConfirmDialog] = useState(null)
  const [alertDialog, setAlertDialog] = useState(null)
  const [worldState, setWorldState] = useState(null)
  const [volumeOutlines, setVolumeOutlines] = useState({})
  const [blockOutlines, setBlockOutlines] = useState({})
  const [navVolKey, setNavVolKey] = useState('')
  const [navBlockIndex, setNavBlockIndex] = useState(0)
  // 故事规划 tab 的独立选择（左栏点击章节只在中间显示规划，不联动正文）
  const [planNavVolKey, setPlanNavVolKey] = useState('')
  const [planNavBlockIndex, setPlanNavBlockIndex] = useState(null)
  const [planSelectedChapter, setPlanSelectedChapter] = useState(null)
  // 状态追踪 / 记忆系统的独立筛选章节
  const [traceFilterChapter, setTraceFilterChapter] = useState(null)
  const [expandedTraceChapter, setExpandedTraceChapter] = useState(null)
  const [traceManualSaving, setTraceManualSaving] = useState(null)
  const [_memoryFilterChapter, _setMemoryFilterChapter] = useState(null)
  const [plotPlanPanelOpen, setPlotPlanPanelOpen] = useState(false)
  const [refineCompareOpen, setRefineCompareOpen] = useState(false)
  const [aiGenerateHintOpen, setAiGenerateHintOpen] = useState(false)
  const [aiGenerateHintDraft, setAiGenerateHintDraft] = useState('')
  const [foreshadows, setForeshadows] = useState({ pending: [], resolved: [] })
  const [tab, setTab] = useState('chapters')
  const [running, setRunning] = useState(false)
  /** Agent/AI 直连 SSE 写作进行中（含准备阶段），驱动顶部生成按钮运行时态 */
  const [chapterWriteBusy, setChapterWriteBusy] = useState(false)
  const [logs, setLogs] = useState([])
  const [genError, setGenError] = useState('')
  const [batchTarget, setBatchTarget] = useState('')
  const [genStage, setGenStage] = useState('')
  const [_batchRange, setBatchRange] = useState(null) // { start, end } | null

  // 记忆系统
  const [entityIndex, setEntityIndex] = useState({})
  const [selectedEntity, setSelectedEntity] = useState(null)
  const [entityCard, setEntityCard] = useState(null)
  const [_snapshots, setSnapshots] = useState([])
  const [stateTraces, setStateTraces] = useState([])
  const [memEntityType, setMemEntityType] = useState('characters')
  const [lcFilter, setLcFilter] = useState('all')
  const [lifecycleSaving, setLifecycleSaving] = useState(false)
  const [resolveForm, setResolveForm] = useState(null)

  // 配置
  const [_novelConfig, setNovelConfig] = useState(null)
  const [configDraft, setConfigDraft] = useState(null)
  const [configSaving, setConfigSaving] = useState(false)
  const [configMsg, setConfigMsg] = useState('')
  const [chapterWorkflow, setChapterWorkflow] = useState(null)
  const [workflowPickerOpen, setWorkflowPickerOpen] = useState(false)
  const [chapterWriteMode, setChapterWriteMode] = useState(() => readChapterWriteMode(novel?.name))
  const [chapterWriteModeSaving, setChapterWriteModeSaving] = useState(false)
  const [workflowExecutionLocked, setWorkflowExecutionLocked] = useState(false)
  const [_workflowRunPanelOpen, setWorkflowRunPanelOpen] = useState(false)
  const [workflowRunPanelMode, setWorkflowRunPanelMode] = useState('minimized')
  const [workflowRunFocusNodeId, setWorkflowRunFocusNodeId] = useState('')
  /** 关闭画板后顶栏展示：第 x 章成功/失败等 */
  const [workflowRunSummary, setWorkflowRunSummary] = useState(null)
  const [workflowRunSessionNonce, setWorkflowRunSessionNonce] = useState(0)
  const [workflowResumeRun, setWorkflowResumeRun] = useState(null)
  const [workflowRunActionBusy, setWorkflowRunActionBusy] = useState(false)
  /** 应用工作流后按钮切换反馈 */
  const [workflowSwitchPulse, setWorkflowSwitchPulse] = useState(false)
  const workflowSwitchTimerRef = useRef(null)
  /** 默认右下角最小化，避免遮挡写作；用户主动展开后记住偏好 */
  const workflowRunPreferMinimizedRef = useRef(true)
  const prevWorkflowRunningRef = useRef(false)
  const chapterWorkflowRequestRef = useRef(0)
  const chapterWriteModeMutationRef = useRef(0)
  const chapterWriteModeSavingRef = useRef(false)
  const workflowExecutionLockedRef = useRef(false)

  const [agentConfigAlert, setAgentConfigAlert] = useState(null) // { missing, invalid, summary } | null
  const [agentMaps, setAgentMaps] = useState({
    novel: {},
    global: {},
    continue: {},
    validModelIds: [],
    catalogLoaded: false,
  })
  const [aiConfigModalOpen, setAiConfigModalOpen] = useState(false)
  const [aiConfigGatewayInfo, setAiConfigGatewayInfo] = useState(null)
  const [catalogGatewayInfo, setCatalogGatewayInfo] = useState(null)
  const [aiConfigModelDraft, setAiConfigModelDraft] = useState('')
  const [aiConfigSaving, setAiConfigSaving] = useState(false)
  const [aiConfigLoading, setAiConfigLoading] = useState(false)
  const [aiConfigMsg, setAiConfigMsg] = useState('')

  const [refineMode, setRefineMode] = useState(false)
  const [refineText, setRefineText] = useState('')
  const [refineRunning, setRefineRunning] = useState(false)
  const [refineError, setRefineError] = useState('')
  const [refineDone, setRefineDone] = useState(false)
  const [refineRequirement, setRefineRequirement] = useState('')
  const [logicRefineImportMode, setLogicRefineImportMode] = useState(readLogicRefineImportMode)
  const [originalSnapshot, setOriginalSnapshot] = useState('')
  const [activeRefineChapter, setActiveRefineChapter] = useState(null)
  const [refinePromptMeta, setRefinePromptMeta] = useState({ label: '', source: '' })
  const [writerPromptMeta, setWriterPromptMeta] = useState({ label: '', source: '' })
  const [promptSidebarWidth, setPromptSidebarWidth] = useState(readPromptSidebarWidth)

  // 当前状态 tab：注入上下文预览
  const [contextPreview, setContextPreview] = useState(null)
  const [_cpLoading, setCpLoading] = useState(false)
  const [_cpError, setCpError] = useState('')
  const [expandCoolingInjection, setExpandCoolingInjection] = useState(false)

  const logBoxRef = useRef(null)
  const contentRef = useRef(null)
  const textareaRef = useRef(null)
  const refineTextareaRef = useRef(null)
  const refineRequirementInputRef = useRef(null)
  const selectedChapterRef = useRef(null)
  const generatedChapterRefreshRequestRef = useRef(0)
  const chapterOpenRequestRef = useRef(0)
  const pollRef = useRef(null)
  const pageActionsRef = useRef({})
  const logTotalLinesRef = useRef(0)
  const logFetchRequestRef = useRef(0)
  const writerRawRef = useRef('')
  const writerChapterTitleRef = useRef('')
  const pendingStreamTextRef = useRef(null)
  const streamTextFrameRef = useRef(null)
  /** 与中间编辑区 localText 同步，切换章节前保存用 */
  const chapterEditorDraftRef = useRef('')
  const hasUnsavedChangeRef = useRef(false)
  const persistChapterContentRef = useRef(null)
  /** 前端直连 SSE 写作/生成进行中：轮询 logs 不得把 running 提前置 false */
  const sseChapterActiveRef = useRef(false)
  const chapterWriteBusyRef = useRef(false)
  const isRecheckingLogicRef = useRef(false)
  const isRefreshingStateMemoryRef = useRef(false)
  const isFinalizingChapterRef = useRef(false)
  const backendRunningRef = useRef(false)
  const refineRawRef = useRef('')
  /** 跨章节切换时保持润色 SSE 与结果，避免切走再回来双栏消失 */
  const refineSessionRef = useRef(null)
  const chapterEditorLayoutRef = useRef(null)
  const promptSidebarWidthRef = useRef(promptSidebarWidth)
  useEffect(() => {
    promptSidebarWidthRef.current = promptSidebarWidth
  }, [promptSidebarWidth])

  const _handlePromptResizeStart = useCallback((e) => {
    if (e.button !== 0) return
    e.preventDefault()
    const layout = chapterEditorLayoutRef.current
    if (!layout) return

    const onMove = (ev) => {
      const rect = layout.getBoundingClientRect()
      const maxW = Math.min(rect.width * 0.65, rect.width - 320 - 8)
      const next = Math.round(rect.right - ev.clientX)
      const clamped = Math.max(PROMPT_SIDEBAR_WIDTH_MIN, Math.min(maxW, next))
      promptSidebarWidthRef.current = clamped
      setPromptSidebarWidth(clamped)
    }
    const onUp = () => {
      document.body.classList.remove('chapter-prompt-resizing')
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      try {
        localStorage.setItem(PROMPT_SIDEBAR_WIDTH_KEY, String(promptSidebarWidthRef.current))
      } catch { /* ignore */ }
    }

    document.body.classList.add('chapter-prompt-resizing')
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }, [])

  const clearRefineView = useCallback(() => {
    setRefineMode(false)
    setRefineText('')
    setRefineRunning(false)
    setRefineError('')
    setRefineDone(false)
    setRefineRequirement('')
    setOriginalSnapshot('')
    refineRawRef.current = ''
  }, [])
  const abortRefineSession = useCallback(() => {
    refineSessionRef.current = null
    setActiveRefineChapter(null)
    clearRefineView()
  }, [clearRefineView])
  const syncRefineUiFromSession = useCallback((chapterNum) => {
    const s = refineSessionRef.current
    if (!s || s.chapter !== chapterNum) {
      setRefineMode(false)
      return false
    }
    setOriginalSnapshot(s.originalSnapshot || '')
    setRefineText(s.refineText || '')
    setRefineRunning(!!s.running)
    setRefineDone(!!s.done)
    setRefineError(s.error || '')
    setRefineRequirement(s.requirement || '')
    setRefineMode(true)
    refineRawRef.current = s.refineRaw || ''
    setActiveRefineChapter(s.running || s.done ? s.chapter : null)
    return true
  }, [])
  const patchRefineSession = useCallback((patch) => {
    const prev = refineSessionRef.current
    if (!prev) return
    refineSessionRef.current = { ...prev, ...patch }
    const s = refineSessionRef.current
    setActiveRefineChapter(s.running || s.done ? s.chapter : null)
    setRefineRunning(!!s.running)
    setRefineDone(!!s.done)
    if (s.error) setRefineError(s.error)
    const viewingChapter = selectedChapterRef.current
    if (viewingChapter === s.chapter) {
      if ('originalSnapshot' in patch) setOriginalSnapshot(patch.originalSnapshot ?? '')
      if ('refineRaw' in patch) refineRawRef.current = patch.refineRaw ?? ''
      if ('requirement' in patch) setRefineRequirement(patch.requirement ?? '')
      setRefineText(s.refineText ?? '')
      if (s.running || s.done || s.refineText) setRefineMode(true)
    }
  }, [])
  const batchRangeRef = useRef(null)
  const stoppingRef = useRef(false)
  const interruptFinalizeRef = useRef(false)
  const ignoreGenerateEventsRef = useRef(false)
  const [isStopping, setIsStopping] = useState(false)
  const [isInterruptFinalizing, setIsInterruptFinalizing] = useState(false)
  useAppNotice(isInterruptFinalizing ? '' : genError, {
    id: 'novel-detail-operation-error',
    title: '创作操作未完成',
  })
  const lastCompletedChapterRef = useRef(0)
  const trackedChapterRef = useRef(null)
  const trackedWritePassRef = useRef(0)
  const name = novel.name
  const displayName = String(novel.display_name || name).trim() || name
  const isContinueNovel = novel?.source === 'deconstruct_continue'

  useEffect(() => {
    selectedChapterRef.current = selectedChapter
  }, [selectedChapter])
  useEffect(() => {
    hasUnsavedChangeRef.current = hasUnsavedChange
  }, [hasUnsavedChange])
  useEffect(() => {
    if (!hasUnsavedChange) return undefined
    const onBeforeUnload = (event) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [hasUnsavedChange])

  useEffect(() => { chapterWriteBusyRef.current = chapterWriteBusy }, [chapterWriteBusy])
  useEffect(() => { isRecheckingLogicRef.current = isRecheckingLogic }, [isRecheckingLogic])
  useEffect(() => { isRefreshingStateMemoryRef.current = isRefreshingStateMemory }, [isRefreshingStateMemory])
  useEffect(() => { isFinalizingChapterRef.current = isFinalizingChapter }, [isFinalizingChapter])

  const loadRefinePromptMeta = useCallback(async () => {
    if (!name) return
    try {
      const r = await listRefinePromptPresets(name)
      const active = String(r?.data?.active || '').replace(/\.md$/i, '')
      const srcRaw = String(r?.data?.effective_source || '')
      const source = srcRaw === 'novel' ? '本书' : srcRaw === 'global' ? '全局' : ''
      setRefinePromptMeta({ label: active || '未配置', source })
    } catch {
      setRefinePromptMeta({ label: '未配置', source: '' })
    }
  }, [name])

  const loadWriterPromptMeta = useCallback(async () => {
    if (!name) return
    try {
      const r = await listWriterPromptPresets(name)
      const novelActive = Array.isArray(r?.data?.novel_active_presets)
        ? r.data.novel_active_presets
        : (r?.data?.novel_active ? [r.data.novel_active] : [])
      const effective = Array.isArray(r?.data?.active_presets)
        ? r.data.active_presets
        : (r?.data?.active ? [r.data.active] : [])
      const displayList = novelActive.length > 0 ? novelActive : effective
      const labels = displayList.map((fn) => String(fn || '').replace(/\.md$/i, '')).filter(Boolean)
      let label = ''
      if (labels.length === 0) label = ''
      else if (labels.length === 1) label = labels[0]
      else if (labels.length <= 2) label = labels.join('、')
      else label = `已选 ${labels.length} 项`
      const srcRaw = String(r?.data?.effective_source || '')
      const source = srcRaw === 'novel' ? '本书' : srcRaw === 'global' ? '全局' : ''
      setWriterPromptMeta({ label: label || '未配置', source })
      setWriterPromptActiveLabel(label || '')
    } catch {
      setWriterPromptMeta({ label: '未配置', source: '' })
      setWriterPromptActiveLabel('')
    }
  }, [name])

  useEffect(() => {
    if (tab === 'chapters') {
      loadRefinePromptMeta()
      loadWriterPromptMeta()
    }
  }, [tab, loadRefinePromptMeta, loadWriterPromptMeta])

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        if (isContinueNovel) {
          const [cfgRes, globalRes, gatewayRes] = await Promise.all([
            getContinueAgentModels(name),
            getGlobalAgentModels(),
            getGatewayInfo(),
          ])
          if (cancelled) return
          const continueMap = normalizeContinueAgentModels(cfgRes?.data?.agent_models || {})
          const globalMap = globalRes?.data?.agent_models || {}
          const gateway = gatewayRes?.data || {}
          const { ids: validModelIds } = buildCatalogMaps(gateway)
          setCatalogGatewayInfo(gateway)
          setAgentMaps({
            novel: {},
            global: globalMap,
            continue: continueMap,
            validModelIds,
            catalogLoaded: true,
          })
          if (!cfgRes?.data?.configured) {
            setAgentConfigAlert({ kind: 'continue', summary: cfgRes?.data || {} })
          } else {
            setAgentConfigAlert(null)
          }
          return
        }
        const [globalRes, gatewayRes] = await Promise.all([
          getGlobalAgentModels(),
          getGatewayInfo(),
        ])
        if (cancelled) return
        const globalMap = globalRes?.data?.agent_models || {}
        const gateway = gatewayRes?.data || {}
        const { ids: validModelIds } = buildCatalogMaps(gateway)
        setCatalogGatewayInfo(gateway)
        setAgentMaps((prev) => ({
          ...prev,
          novel: {},
          global: globalMap,
          validModelIds,
          catalogLoaded: true,
        }))
        const summary = getBookAgentConfigSummary({}, globalMap, validModelIds)
        if (!summary.complete) {
          setAgentConfigAlert({ kind: 'book', missing: summary.missing, invalid: summary.invalid, summary })
        } else {
          setAgentConfigAlert(null)
        }
      } catch {
        if (!cancelled) setAgentConfigAlert(null)
      }
    }
    run()
    return () => { cancelled = true }
  }, [name, isContinueNovel])

  const loadLogicReview = useCallback(async (num) => {
    if (!num) {
      setLogicReview(null)
      return
    }
    setLogicReviewLoading(true)
    try {
      const r = await getChapterLogicReview(name, num)
      setLogicReview(r.data.review || null)
    } catch {
      setLogicReview(null)
    } finally {
      setLogicReviewLoading(false)
    }
  }, [name])

  const closeConfirmDialog = useCallback((result) => {
    setConfirmDialog((prev) => {
      prev?.resolve?.(result)
      return null
    })
  }, [])

  const closeAlertDialog = useCallback(() => {
    setAlertDialog((prev) => {
      prev?.resolve?.()
      return null
    })
  }, [])

  const requestConfirm = useCallback(({
    title = '确认',
    message = '',
    confirmLabel = '确定',
    cancelLabel = '取消',
    danger = false,
  } = {}) => new Promise((resolve) => {
    setConfirmDialog({
      title,
      message,
      confirmLabel,
      cancelLabel,
      danger,
      resolve,
    })
  }), [])

  const showAlert = useCallback(({
    title = '提示',
    message = '',
    confirmLabel = '知道了',
  } = {}) => new Promise((resolve) => {
    setAlertDialog({
      title,
      message,
      confirmLabel,
      resolve,
    })
  }), [])

  const loadChapterWorkflow = useCallback(async () => {
    const requestId = ++chapterWorkflowRequestRef.current
    const modeMutationAtStart = chapterWriteModeMutationRef.current
    try {
      const r = await getChapterWorkflow(name)
      if (requestId !== chapterWorkflowRequestRef.current) return
      const loadedWorkflow = r.data?.workflow || null
      setChapterWorkflow((previous) => (
        workflowExecutionLockedRef.current && previous
          ? previous
          : loadedWorkflow
      ))
      if (
        r.data?.write_mode
        && modeMutationAtStart === chapterWriteModeMutationRef.current
        && !chapterWriteModeSavingRef.current
        && !workflowExecutionLockedRef.current
      ) {
        const serverMode = parseChapterWriteMode(r.data.write_mode)
        setChapterWriteMode(serverMode)
        try { window.localStorage.setItem(`wink.chapterWriteMode.${name}`, serverMode) } catch { /* cache is optional */ }
      }
    } catch {
      // 窗口聚焦刷新属于后台校准；短暂网络失败不能清空已经加载且可能
      // 正在运行的工作流，否则运行面板会失去画布。
    }
  }, [name])

  const chapterWorkflowLabel = chapterWorkflow?.name || chapterWorkflow?.id || '未选择工作流'
  const hasWorkflowExecutionSignal = useMemo(
    () => hasActiveWorkflowRunSignal(running || chapterWriteBusy, logs),
    [running, chapterWriteBusy, logs],
  )
  // 仅正文生成会话驱动工作流画布/桌宠；逻辑检验、状态更新、定稿也会把 running 置 true，必须排除
  const isChapterGenerationActive = chapterWriteBusy || Boolean(_batchRange)
  // 刷新/重连后 _batchRange 可能丢失，但后端仍在跑且日志带工作流身份 → 继续同步画布
  const isWorkflowCanvasSyncActive = (
    isChapterGenerationActive
    || (Boolean(running) && hasWorkflowExecutionSignal)
  )
  const isWorkflowWriteMode = (
    chapterWriteMode === CHAPTER_WRITE_MODES.workflow
    || workflowExecutionLocked
  )
  const workflowRun = useNovelWorkflowRunSync({
    enabled: isWorkflowWriteMode,
    running: isWorkflowCanvasSyncActive,
    logs,
    sessionNonce: workflowRunSessionNonce,
  })
  const showWorkflowRunUi = isWorkflowWriteMode
  const activeWorkflowId = useMemo(
    () => resolveChapterWriteWorkflowId(chapterWriteMode, chapterWorkflow),
    [chapterWriteMode, chapterWorkflow],
  )
  const workflowCapabilities = useMemo(
    () => (isWorkflowWriteMode ? getWorkflowCapabilities(chapterWorkflow) : null),
    [isWorkflowWriteMode, chapterWorkflow],
  )
  const workflowApiOpts = useCallback(
    (extra = {}) => buildChapterWriteWorkflowApiOptions(chapterWriteMode, chapterWorkflow, extra),
    [chapterWriteMode, chapterWorkflow],
  )
  const refreshWorkflowResumeRun = useCallback(async () => {
    if (!isWorkflowWriteMode) {
      setWorkflowResumeRun(null)
      return null
    }
    try {
      const response = await listWorkflowRuns({ novel_name: name, limit: 20 })
      const candidate = (response.data?.runs || []).find((item) => (
        item?.content_type === 'novel_chapter'
        && item?.run_kind !== 'test'
        && (!activeWorkflowId || String(item?.workflow_id || '') === String(activeWorkflowId))
        && item?.resumable === true
        && ['cancelled', 'error', 'interrupted'].includes(String(item?.status || ''))
      )) || null
      setWorkflowResumeRun(candidate)
      return candidate
    } catch {
      return null
    }
  }, [activeWorkflowId, isWorkflowWriteMode, name])
  const handleChapterWriteModeChange = useCallback(async (nextMode) => {
    if (chapterWriteModeSavingRef.current) return
    const mode = parseChapterWriteMode(nextMode)
    if (mode === chapterWriteMode && !workflowExecutionLockedRef.current) return
    const mutationId = ++chapterWriteModeMutationRef.current
    chapterWriteModeSavingRef.current = true
    setChapterWriteModeSaving(true)
    try {
      const confirmedMode = await writeChapterWriteMode(name, mode)
      if (mutationId !== chapterWriteModeMutationRef.current) return
      setChapterWriteMode(confirmedMode)
    } catch (error) {
      if (mutationId !== chapterWriteModeMutationRef.current) return
      await showAlert({
        title: '写作模式切换失败',
        message: formatApiErrorMessage(error, '服务端未能保存写作模式，请稍后重试'),
      })
    } finally {
      if (mutationId === chapterWriteModeMutationRef.current) {
        chapterWriteModeSavingRef.current = false
        setChapterWriteModeSaving(false)
      }
    }
  }, [chapterWriteMode, name, showAlert])
  const _openWorkflowRunPanel = useCallback((nodeId = '') => {
    setWorkflowRunFocusNodeId(String(nodeId || ''))
    setWorkflowRunPanelMode('expanded')
    setWorkflowRunPanelOpen(true)
    workflowRunPreferMinimizedRef.current = false
  }, [])
  const handleWorkflowRunPanelModeChange = useCallback((nextMode) => {
    const mode = nextMode === 'minimized' ? 'minimized' : 'expanded'
    setWorkflowRunPanelMode(mode)
    setWorkflowRunPanelOpen(true)
    workflowRunPreferMinimizedRef.current = mode === 'minimized'
  }, [])
  const handleChapterWorkflowApplied = useCallback((wf) => {
    chapterWorkflowRequestRef.current += 1
    setChapterWorkflow(wf)
    setWorkflowSwitchPulse(true)
    if (workflowSwitchTimerRef.current) clearTimeout(workflowSwitchTimerRef.current)
    workflowSwitchTimerRef.current = setTimeout(() => {
      setWorkflowSwitchPulse(false)
      workflowSwitchTimerRef.current = null
    }, 1600)
  }, [])
  const closeWorkflowRunPanel = useCallback(() => {
    setWorkflowRunPanelOpen(true)
    setWorkflowRunPanelMode('minimized')
    workflowRunPreferMinimizedRef.current = true
    setWorkflowRunFocusNodeId('')
  }, [])

  useEffect(() => {
    // 仅正文生成会话可锁定工作流 UI；逻辑检验/状态更新也会把 running 置 true，不能据此误切模式
    const generationActive = isWorkflowCanvasSyncActive
    if (generationActive && hasWorkflowExecutionSignal) {
      if (!workflowExecutionLockedRef.current) {
        workflowExecutionLockedRef.current = true
        setWorkflowExecutionLocked(true)
      }
      return
    }
    if (!generationActive && !running && workflowExecutionLockedRef.current) {
      workflowExecutionLockedRef.current = false
      setWorkflowExecutionLocked(false)
    }
  }, [running, isWorkflowCanvasSyncActive, hasWorkflowExecutionSignal])

  useEffect(() => {
    if (!isWorkflowWriteMode) {
      setWorkflowRunPanelOpen(false)
      setWorkflowRunFocusNodeId('')
      setWorkflowResumeRun(null)
      return
    }
    if (isChapterGenerationActive) {
      setWorkflowRunPanelOpen(true)
      // 尊重用户展开偏好：生成中途不要把已打开的画布强行收成桌宠
      if (workflowRunPreferMinimizedRef.current) {
        setWorkflowRunPanelMode('minimized')
      }
    }
  }, [isWorkflowWriteMode, isChapterGenerationActive])

  useEffect(() => {
    if (!isWorkflowWriteMode || isChapterGenerationActive) return
    refreshWorkflowResumeRun()
  }, [isWorkflowWriteMode, isChapterGenerationActive, refreshWorkflowResumeRun])

  useEffect(() => {
    if (!isWorkflowWriteMode || !isChapterGenerationActive) return
    const chapter = Number(trackedChapterRef.current || selectedChapter || 0) || null
    if (!chapter) return
    setWorkflowRunSummary({
      chapter,
      status: 'running',
      title: `第 ${chapter} 章生成中`,
      detail: genStage || '工作流执行中',
    })
  }, [isWorkflowWriteMode, isChapterGenerationActive, selectedChapter, genStage])

  useEffect(() => {
    if (!isWorkflowWriteMode) {
      prevWorkflowRunningRef.current = isChapterGenerationActive
      return
    }
    if (prevWorkflowRunningRef.current && !isChapterGenerationActive) {
      const chapter = Number(
        lastCompletedChapterRef.current
        || trackedChapterRef.current
        || selectedChapter
        || 0,
      ) || null
      const err = String(genError || workflowRun.lastErrorMessage || '').trim()
      if (err) {
        setWorkflowRunSummary({
          chapter,
          status: 'error',
          title: chapter ? `第 ${chapter} 章运行失败` : '工作流运行失败',
          detail: err,
        })
      } else {
        setWorkflowRunSummary({
          chapter,
          status: 'success',
          title: chapter ? `第 ${chapter} 章运行成功` : '工作流运行成功',
          detail: '点击打开画布可回看节点进度与输出',
        })
      }
    }
    prevWorkflowRunningRef.current = isChapterGenerationActive
  }, [
    isWorkflowWriteMode,
    isChapterGenerationActive,
    selectedChapter,
    genError,
    workflowRun.lastErrorMessage,
  ])
  const requestConfirmRef = useRef(requestConfirm)
  requestConfirmRef.current = requestConfirm
  const openPlotPlanRef = useRef(null)

  useEffect(() => {
    generatedChapterRefreshRequestRef.current += 1
    chapterOpenRequestRef.current += 1
    chapterWorkflowRequestRef.current += 1
    chapterWriteModeMutationRef.current += 1
    chapterWriteModeSavingRef.current = false
    workflowExecutionLockedRef.current = false
    isRefreshingStateMemoryRef.current = false
    isFinalizingChapterRef.current = false
    setChapterWriteModeSaving(false)
    setWorkflowExecutionLocked(false)
    setIsRefreshingStateMemory(false)
    setIsFinalizingChapter(false)
    setChapterWriteMode(readChapterWriteMode(name))
    setWorkflowRunSessionNonce((value) => value + 1)
    setWorkflowRunSummary(null)
    setWorkflowResumeRun(null)
    setWorkflowRunPanelOpen(false)
    setWorkflowRunPanelMode('minimized')
    setWorkflowRunFocusNodeId('')
    workflowRunPreferMinimizedRef.current = true
    prevWorkflowRunningRef.current = false
  }, [name])

  /** 返回尚未填写「本章剧情」且未完成状态更新的章号 */
  const getChaptersMissingPlotPlan = useCallback((chapterNumbers, outlines = blockOutlines) => {
    const nums = [...new Set((chapterNumbers || []).map((x) => Number(x)).filter((n) => n > 0))]
    return nums.filter((n) => {
      const row = chapters.find((c) => Number(c?.chapter_number) === Number(n))
      const stateUpdated = row ? row.state_updated !== false : false
      return !stateUpdated && !chapterHasPlotPlan(outlines, n)
    })
  }, [blockOutlines, chapters])

  /** 生成前检查剧情规划；未规划则拦截（可选跳转剧情规划 tab） */
  const ensurePlotPlanBeforeGenerate = useCallback(async (chapterNumbers) => {
    const nums = [...new Set((chapterNumbers || []).map((x) => Number(x)).filter((n) => n > 0))]
    if (!nums.length) return true

    let outlines = blockOutlines
    try {
      const r = await getBlockOutlines(name)
      outlines = r.data?.block_outlines || {}
      setBlockOutlines(outlines)
    } catch {
      /* 沿用内存中的 blockOutlines */
    }

    const missing = getChaptersMissingPlotPlan(nums, outlines)
    if (!missing.length) return true

    const label = missing.length === 1
      ? `第 ${missing[0]} 章`
      : `第 ${missing.join('、')} 章`
    const goPlan = await requestConfirm({
      title: '请先完成剧情规划',
      message: (
        `${label} 在「剧情规划」中尚未填写「本章剧情」。\n\n`
        + '正文生成需先有章节规划。请先补全剧情规划，再使用生成或批量功能。'
      ),
      confirmLabel: '去剧情规划',
      cancelLabel: '取消',
    })
    if (goPlan) openPlotPlanRef.current?.(null, null, missing[0])
    return false
  }, [name, blockOutlines, getChaptersMissingPlotPlan, requestConfirm])

  const commitPendingStreamText = useCallback(() => {
    streamTextFrameRef.current = null
    const next = pendingStreamTextRef.current
    pendingStreamTextRef.current = null
    if (next === null) return
    setChapterContent(next)
    setEditingText(next)
  }, [])

  const flushPendingStreamText = useCallback(() => {
    if (streamTextFrameRef.current !== null) {
      cancelAnimationFrame(streamTextFrameRef.current)
      streamTextFrameRef.current = null
    }
    commitPendingStreamText()
  }, [commitPendingStreamText])

  const discardPendingStreamText = useCallback(() => {
    if (streamTextFrameRef.current !== null) {
      cancelAnimationFrame(streamTextFrameRef.current)
      streamTextFrameRef.current = null
    }
    pendingStreamTextRef.current = null
  }, [])

  const pushStreamText = useCallback((body) => {
    const next = normalizeChapterBodyText(body)
    chapterEditorDraftRef.current = next
    pendingStreamTextRef.current = next
    if (streamTextFrameRef.current === null) {
      streamTextFrameRef.current = requestAnimationFrame(commitPendingStreamText)
    }
  }, [commitPendingStreamText])

  useEffect(() => discardPendingStreamText, [discardPendingStreamText])

  const refreshGeneratedChapterContent = useCallback(async (chapterNum) => {
    const target = Number(chapterNum || 0)
    if (!target) return false
    const requestId = ++generatedChapterRefreshRequestRef.current
    const requestedViewChapter = Number(selectedChapterRef.current || 0)
    let response
    try {
      response = await getChapter(name, target)
    } catch {
      return false
    }
    if (!shouldApplyGeneratedChapterRefresh({
      chapterNumber: target,
      requestedViewChapter,
      currentViewChapter: selectedChapterRef.current,
      requestId,
      latestRequestId: generatedChapterRefreshRequestRef.current,
    })) {
      return false
    }
    const content = normalizeChapterBodyText(
      typeof response.data?.content === 'string'
        ? response.data.content
        : String(response.data?.content ?? ''),
    )
    if (!content.trim()) return false
    chapterOpenRequestRef.current += 1
    abortRefineSession()
    selectedChapterRef.current = target
    setSelectedChapter(target)
    chapterEditorDraftRef.current = content
    setChapterContent(content)
    setEditingText(content)
    setOriginalSnapshot(content)
    setHasUnsavedChange(false)
    setChapterEditorSyncVersion((version) => version + 1)
    setLogicReview(null)
    loadLogicReview(target)
    return true
  }, [name, abortRefineSession, loadLogicReview])

  const applyGenerationProgress = useCallback(async (gen, isRunningNow) => {
    if (ignoreGenerateEventsRef.current) return
    if (!gen) return

    // 节点实时输出：与 batchRange 解耦，写作/工作流轮询都能刷新运行面板
    const streams = gen.node_streams && typeof gen.node_streams === 'object'
      ? gen.node_streams
      : null
    if (streams) {
      setLiveNodeStreams((prev) => {
        const prevKeys = Object.keys(prev || {})
        const nextKeys = Object.keys(streams)
        if (prevKeys.length === nextKeys.length
          && nextKeys.every((key) => String(prev[key] || '') === String(streams[key] || ''))) {
          return prev
        }
        return { ...streams }
      })
    } else if (!isRunningNow) {
      setLiveNodeStreams((prev) => (Object.keys(prev || {}).length ? {} : prev))
    }

    if (!batchRangeRef.current) return
    const { start, end } = batchRangeRef.current
    const cur = gen.current_chapter
    const step = gen.current_step || ''
    const streamBody = normalizeChapterBodyText(gen.streaming_body || '')
    const writePass = Number(gen.write_pass || 0)
    const cancelPending = !!(gen.cancel_requested || stoppingRef.current) && !interruptFinalizeRef.current

    if (gen.last_error && !cancelPending && !interruptFinalizeRef.current) {
      setGenError(gen.last_error)
    }

    if (cur && isRunningNow) {
      const chapterSwitched = cur !== trackedChapterRef.current
      if (chapterSwitched) {
        trackedChapterRef.current = cur
        trackedWritePassRef.current = 0
        abortRefineSession()
        // 切章时只刷新章节列表一次；避免每轮轮询 listChapters 造成页面闪白
        try {
          const lr = await listChapters(name)
          setChapters(lr.data.chapters || [])
        } catch { /* ignore */ }
      }
      if (writePass > 0 && writePass !== trackedWritePassRef.current) {
        trackedWritePassRef.current = writePass
        abortRefineSession()
        // 重写开始时再清空；首次进入写作步若尚无流式正文则保留原画面，避免闪白
        if (writePass > 1 || streamBody) {
          setChapterContent(streamBody || '')
          setEditingText(streamBody || '')
        }
      }

      if (!cancelPending) {
        selectedChapterRef.current = cur
        setSelectedChapter(cur)
      }

      if (cancelPending) {
        setGenStage(gen.stage_message || '正在停止并回退本章…')
        if (String(gen.stage_message || '').includes('回退')) {
          try {
            const lr = await listChapters(name)
            setChapters(lr.data.chapters || [])
          } catch { /* ignore */ }
        }
      } else if (step === 'write') {
        if (streamBody) {
          pushStreamText(streamBody)
        }
        setGenStage(gen.stage_message || `正在生成第 ${cur} 章正文…`)
      } else if (step === 'chapter_rewrite') {
        if (streamBody) {
          pushStreamText(streamBody)
        } else {
          setChapterContent('')
          setEditingText('')
        }
        setGenStage(gen.stage_message || '正在按审稿意见重写正文…')
      } else if (gen.stage_message) {
        setGenStage(gen.stage_message)
      } else if (start === end) {
        setGenStage(`正在生成第 ${cur} 章…`)
      } else {
        setGenStage(`批量生成中：第 ${cur} / ${end} 章`)
      }
    }

    const doneCh = gen.last_completed_chapter
    if (doneCh != null && doneCh > (lastCompletedChapterRef.current || 0)) {
      lastCompletedChapterRef.current = doneCh
      try {
        const r = await listChapters(name)
        setChapters(r.data.chapters || [])
      } catch { /* ignore */ }
      // 若已开始下一章，不要把编辑器切回刚完成的章，避免挡住后续流式正文
      if (!cur || cur <= doneCh) {
        selectedChapterRef.current = doneCh
        setSelectedChapter(doneCh)
        await refreshGeneratedChapterContent(doneCh)
      }
    }
  }, [name, abortRefineSession, pushStreamText, refreshGeneratedChapterContent])

  const fetchLogs = useCallback(async (opts = {}) => {
    const requestId = ++logFetchRequestRef.current
    try {
      const sinceLine = opts.full ? 0 : logTotalLinesRef.current
      const r = await getNovelLogs(name, { sinceLine, tail: LOG_DISPLAY_TAIL })
      if (requestId !== logFetchRequestRef.current) return
      const incoming = r.data.logs || []
      const totalLines = Number(r.data.total_lines ?? incoming.length)
      const shouldReset = opts.full || sinceLine === 0 || r.data.reset || r.data.truncated
      logTotalLinesRef.current = totalLines
      if (shouldReset) {
        setLogs(incoming)
      } else if (incoming.length) {
        setLogs((prev) => {
          const merged = [...prev, ...incoming]
          return merged.length > LOG_DISPLAY_TAIL ? merged.slice(-LOG_DISPLAY_TAIL) : merged
        })
      }
      const backendRunning = !!r.data.running
      backendRunningRef.current = backendRunning
      const localWriteActive = sseChapterActiveRef.current || chapterWriteBusyRef.current
      const agentOpsActive = isRecheckingLogicRef.current
        || isRefreshingStateMemoryRef.current
        || isFinalizingChapterRef.current
      const isRunningNow = backendRunning || localWriteActive || agentOpsActive
      // 后台线程结束时 generation 状态可能已被回收；增量日志才是失败原因的可靠来源。
      // 仅在当前页面主动发起的生成会话中提示，避免打开小说时弹出历史错误。
      if (batchRangeRef.current && !stoppingRef.current && !interruptFinalizeRef.current) {
        const loggedError = findLatestGenerationError(incoming)
        if (loggedError) setGenError(loggedError)
      }
      setRunning((prev) => (prev === isRunningNow ? prev : isRunningNow))
      await applyGenerationProgress(r.data.generation, isRunningNow)
    } catch (error) {
      if (requestId !== logFetchRequestRef.current) return
      if (batchRangeRef.current && !stoppingRef.current && !interruptFinalizeRef.current) {
        setGenError(formatApiErrorMessage(error, '无法获取生成进度'))
      }
    }
  }, [name, applyGenerationProgress])

  const beginChapterWriteSession = useCallback((stage = 'AI 写作准备中…') => {
    if (isWorkflowWriteMode) {
      workflowExecutionLockedRef.current = true
      setWorkflowExecutionLocked(true)
      setWorkflowRunSessionNonce((value) => value + 1)
      setWorkflowRunSummary(null)
      setLiveNodeStreams({})
      setWorkflowRunFocusNodeId('')
    } else {
      workflowExecutionLockedRef.current = false
      setWorkflowExecutionLocked(false)
    }
    sseChapterActiveRef.current = true
    chapterWriteBusyRef.current = true
    setChapterWriteBusy(true)
    setRunning(true)
    setGenStage(stage)
    setTab('chapters')
  }, [isWorkflowWriteMode])

  const endChapterWriteSession = useCallback(() => {
    sseChapterActiveRef.current = false
    chapterWriteBusyRef.current = false
    setChapterWriteBusy(false)
    fetchLogs().catch(() => {})
  }, [fetchLogs])

  const stopPoll = useCallback(() => {
    if (pollRef.current) {
      pollRef.current()
      pollRef.current = null
    }
  }, [])

  const startPoll = useCallback(() => {
    if (pollRef.current) {
      pollRef.current()
      pollRef.current = null
    }
    let lastFetch = 0
    let rafId = null
    let requestInFlight = false
    const runFetch = () => {
      requestInFlight = true
      Promise.resolve(fetchLogs()).finally(() => {
        requestInFlight = false
      })
    }
    const tick = (now) => {
      const interval = isWorkflowWriteMode
        ? WORKFLOW_STREAM_POLL_INTERVAL
        : (batchRangeRef.current ? BATCH_POLL_INTERVAL : POLL_INTERVAL)
      if ((!lastFetch || now - lastFetch >= interval) && !requestInFlight) {
        lastFetch = now
        runFetch()
      }
      rafId = requestAnimationFrame(tick)
    }
    lastFetch = performance.now()
    runFetch()
    rafId = requestAnimationFrame(tick)
    pollRef.current = () => {
      if (rafId) cancelAnimationFrame(rafId)
      rafId = null
    }
  }, [fetchLogs, isWorkflowWriteMode])

  const restartPoll = useCallback(() => {
    stopPoll()
    startPoll()
  }, [startPoll, stopPoll])

  useEffect(() => {
    const actions = pageActionsRef.current
    setSelectedChapter(null)
    setChapterContent('')
    setEditingText('')
    logTotalLinesRef.current = 0
    actions.loadChapters?.()
    actions.loadWorldState?.()
    fetchLogs({ full: true })
    loadChapterWorkflow()
    loadWriterPromptMeta()
    return () => stopPoll()
  }, [name, fetchLogs, loadChapterWorkflow, loadWriterPromptMeta, stopPoll])

  // 从工作流工作室返回时，重新拉取本书绑定，避免仍缓存已删除的工作流 id
  useEffect(() => {
    const refreshBoundWorkflow = () => {
      if (document.visibilityState === 'hidden') return
      loadChapterWorkflow()
    }
    const onFocus = () => loadChapterWorkflow()
    document.addEventListener('visibilitychange', refreshBoundWorkflow)
    window.addEventListener('focus', onFocus)
    return () => {
      document.removeEventListener('visibilitychange', refreshBoundWorkflow)
      window.removeEventListener('focus', onFocus)
    }
  }, [loadChapterWorkflow])

  useEffect(() => {
    const shouldPoll = running
      || chapterWriteBusy
      || isRecheckingLogic
      || isRefreshingStateMemory
      || isFinalizingChapter
      || backendRunningRef.current
    if (shouldPoll) {
      startPoll()
    } else {
      stopPoll()
    }
    return () => stopPoll()
  }, [running, chapterWriteBusy, isRecheckingLogic, isRefreshingStateMemory, isFinalizingChapter, startPoll, stopPoll])

  useEffect(() => {
    if (!writerPromptPickerOpen) return undefined
    const onDocMouseDown = (e) => {
      if (writerPromptPickerWrapRef.current?.contains(e.target)) return
      setWriterPromptPickerOpen(false)
    }
    document.addEventListener('mousedown', onDocMouseDown)
    return () => document.removeEventListener('mousedown', onDocMouseDown)
  }, [writerPromptPickerOpen])

  const prevRunning = useRef(false)
  useEffect(() => {
    if (prevRunning.current && !running) {
      const actions = pageActionsRef.current
      stoppingRef.current = false
      setIsStopping(false)
      const finishedChapter = selectedChapter || trackedChapterRef.current
      Promise.resolve().then(async () => {
        await Promise.allSettled([
          actions.loadChapters?.(),
          actions.loadWorldState?.(),
          actions.loadMemory?.(),
        ])
        if (finishedChapter) loadLogicReview(finishedChapter)
        if (finishedChapter && tab === 'chapters') {
          // 直接读取已落盘终稿，不依赖尚未提交到 React state 的章节列表。
          await actions.refreshGeneratedChapterContent?.(finishedChapter)
        }
        if (batchRangeRef.current) {
          batchRangeRef.current = null
          setBatchRange(null)
          setGenStage('')
          trackedChapterRef.current = null
          trackedWritePassRef.current = 0
          restartPoll()
        }
      })
    }
    prevRunning.current = running
  }, [running, selectedChapter, tab, loadLogicReview, restartPoll])

  // 日志 tab 默认定位到最新记录（仅滚动日志容器，避免 scrollIntoView 带动整页）
  useEffect(() => {
    if (tab !== 'logs') return
    const timer = setTimeout(() => {
      logBoxRef.current?.scrollToBottom?.()
    }, 0)
    return () => clearTimeout(timer)
  }, [tab, logs.length])

  // 单章 / 批量生成时，正文区自动跟随到最新位置
  useEffect(() => {
    if (!running || tab !== 'chapters' || !selectedChapter) return
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.scrollTop = textarea.scrollHeight
  }, [chapterContent, editingText, running, tab, selectedChapter])

  // 润色流式输出时，右侧润色区自动滚到底部（依赖 refineMode / running，与 showRefineSplit 一致）
  useLayoutEffect(() => {
    if (tab !== 'chapters' || !refineMode || running) return
    const el = refineTextareaRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [refineText, tab, refineMode, running, refineRunning])

  const loadContextPreview = async ({ refreshLifecycle = false } = {}) => {
    setCpLoading(true); setCpError('')
    try {
      const r = await getContextPreview(name, { refreshLifecycle })
      setContextPreview(r.data)
    }
    catch (e) { setCpError(formatApiErrorMessage(e, '加载失败')) }
    finally { setCpLoading(false) }
  }


  const loadChapters = async () => {
    try {
      const r = await listChapters(name)
      const data = r.data || {}
      setChapters(data.chapters || [])
      setPendingChapter(data.pending_chapter ?? null)
      setNextWritableChapter(Number(data.next_chapter) || 1)
      return data
    } catch {
      return null
    }
  }

  const getChapterRow = useCallback(
    (num) => chapters.find((c) => Number(c?.chapter_number) === Number(num)),
    [chapters],
  )

  const isChapterStateUpdated = useCallback((num) => {
    const row = getChapterRow(num)
    if (!row) return false
    return row.state_updated !== false
  }, [getChapterRow])

  const chapterRowHasContent = (row) => Number(row?.size) > 0

  const pendingChapterRow = pendingChapter ? getChapterRow(pendingChapter) : null
  const pendingChapterNeedsFinalize = Boolean(
    pendingChapter
    && pendingChapterRow
    && !isChapterStateUpdated(pendingChapter)
    && chapterRowHasContent(pendingChapterRow),
  )

  const isChapterReadyToGenerate = useCallback((chapterNum) => {
    const num = Number(chapterNum)
    if (!num || isChapterStateUpdated(num)) return false
    if (!chapterHasPlotPlan(blockOutlines, num)) return false
    if (num !== Number(nextWritableChapter)) return false
    const row = getChapterRow(num)
    if (row && chapterRowHasContent(row)) return false
    return true
  }, [nextWritableChapter, blockOutlines, getChapterRow, isChapterStateUpdated])

  const selectedChapterRow = selectedChapter ? getChapterRow(selectedChapter) : null
  const latestChapterNumber = useMemo(() => {
    if (!chapters.length) return 0
    return Math.max(...chapters.map((c) => Number(c.chapter_number) || 0))
  }, [chapters])
  const deletableChapterSet = useMemo(() => {
    if (!latestChapterNumber) return new Set()
    const minAllowed = Math.max(1, latestChapterNumber - 4)
    const set = new Set()
    for (let n = minAllowed; n <= latestChapterNumber; n += 1) set.add(n)
    return set
  }, [latestChapterNumber])
  const canDeleteChapter = useCallback(
    (chapterNum) => deletableChapterSet.has(Number(chapterNum)) && !running,
    [deletableChapterSet, running],
  )
  const selectedChapterNeedsFinalize = selectedChapter
    ? !isChapterStateUpdated(selectedChapter)
    : false
  /** 当前章尚未后处理：覆盖空白待写、待生成，以及工作流已写入正文三种状态。 */
  const showChapterFinalizePrompt = shouldShowChapterFinalizePrompt({
    hasSelection: Boolean(selectedChapter),
    needsFinalize: selectedChapterNeedsFinalize,
    isBlankChapter: Boolean(selectedChapterRow?.is_blank_chapter),
    isReadyToGenerate: isChapterReadyToGenerate(selectedChapter),
    hasContent: chapterRowHasContent(selectedChapterRow)
      || Boolean(String(editingText || chapterContent || '').trim()),
  })
  const showRefreshStateMemoryBtn = Boolean(
    selectedChapter
    && selectedChapter === latestChapterNumber
    && String(editingText || chapterContent || '').trim()
    && !running
    && !showChapterFinalizePrompt
  )
  const loadWorldState = async () => {
    try {
      const [stateRes, volRes, fsRes, boRes] = await Promise.all([
        getWorldState(name), getVolumeOutlines(name), getForeshadows(name), getBlockOutlines(name),
      ])
      const raw = stateRes.data || {}
      setWorldState({
        ...raw,
        大纲: normalizeNovelOutline(raw.大纲, { novelName: name }),
      })
      setVolumeOutlines(volRes.data.volume_outlines || {})
      setBlockOutlines(boRes.data.block_outlines || {})
      setForeshadows({ pending: fsRes.data.pending || [], resolved: fsRes.data.resolved || [] })
    } catch (e) {
      showAppError(e, '世界状态加载失败，现有内容未被修改', {
        id: `world-state-load-${name}`,
        title: '世界状态未加载',
        actionLabel: '重试',
        onAction: loadWorldState,
      })
    }
  }
  const handleBlockOutlineUpdate = useCallback((outline, storageKey) => {
    if (outline && storageKey) {
      setBlockOutlines((prev) => ({ ...prev, [storageKey]: outline }))
    }
    getBlockOutlines(name).then((r) => {
      setBlockOutlines(r.data?.block_outlines || {})
    }).catch(() => {})
  }, [name])

  const handleVolumeOutlineFromPlan = useCallback((volKey, newVo) => {
    setVolumeOutlines((prev) => ({ ...prev, [volKey]: newVo }))
  }, [])

  const handleVolumesRemovedFromPlan = useCallback((removedKeys) => {
    const keys = (removedKeys || []).map((k) => String(k || '').trim()).filter(Boolean)
    if (!keys.length) return
    setVolumeOutlines((prev) => {
      const next = { ...prev }
      keys.forEach((k) => { delete next[k] })
      return next
    })
    setPlanNavVolKey((cur) => (keys.includes(cur) ? '' : cur))
    setNavVolKey((cur) => (keys.includes(cur) ? '' : cur))
  }, [])

  const handleOutlineFromPlan = useCallback((newOutline) => {
    setWorldState((prev) => (prev ? { ...prev, 大纲: newOutline } : prev))
  }, [])

  const _handleSaveOutlineField = useCallback(async (path, value) => {
    const prevOutline = worldState?.大纲
    if (!prevOutline || !path) return
    const nextOutline = JSON.parse(JSON.stringify(prevOutline))
    setOutlineByPath(nextOutline, path, value)
    setWorldState((prev) => (prev ? { ...prev, 大纲: nextOutline } : prev))
    try {
      const r = await patchOutlineField(name, { path, value })
      if (r.data?.outline) {
        setWorldState((prev) => (prev ? { ...prev, 大纲: r.data.outline } : prev))
      }
    } catch (e) {
      setWorldState((prev) => (prev ? { ...prev, 大纲: prevOutline } : prev))
      showAppError(e, '保存失败', { title: '世界状态未保存' })
    }
  }, [name, worldState?.大纲])

  const novelOutlineSaveTimerRef = useRef(null)
  const handleNovelOutlinePreviewChange = useCallback((nextOutline) => {
    if (!nextOutline) return
    const prevOutline = normalizeNovelOutline(worldState?.大纲, { novelName: name })
    const normalizedNext = normalizeNovelOutline(nextOutline, { novelName: name })
    setWorldState((prev) => (prev ? { ...prev, 大纲: normalizedNext } : { 大纲: normalizedNext }))
    const patch = {}
    NOVEL_OUTLINE_MERGE_KEYS.forEach((k) => {
      if (JSON.stringify(prevOutline[k]) !== JSON.stringify(normalizedNext[k])) {
        patch[k] = normalizedNext[k]
      }
    })
    if (!Object.keys(patch).length) return
    if (novelOutlineSaveTimerRef.current) clearTimeout(novelOutlineSaveTimerRef.current)
    novelOutlineSaveTimerRef.current = setTimeout(async () => {
      novelOutlineSaveTimerRef.current = null
      try {
        const r = await mergeNovelOutline(name, { patch })
        if (r?.data?.outline) {
          setWorldState((prev) => (prev ? { ...prev, 大纲: r.data.outline } : prev))
        }
      } catch (e) {
        setWorldState((prev) => (prev ? { ...prev, 大纲: prevOutline } : prev))
        showAppError(e, '保存大纲失败', { title: '大纲未保存' })
      }
    }, 550)
  }, [name, worldState?.大纲])

  const resolveGlobalAgentModel = useCallback((map = {}) => {
    const keys = ['*', 'global_agent', 'WriterAgent', 'OutlineAgent', 'RefineAgent', 'BlockOutlineAgent', 'VolumeOutlineAgent']
    return keys.map((key) => String(map?.[key] || '').trim()).find(Boolean) || ''
  }, [])

  useEffect(() => subscribeLlmConfigChanged(async (detail) => {
    if (detail?.source === 'novel-detail') return
    try {
      const [globalRes, gatewayRes] = await Promise.all([
        getGlobalAgentModels(),
        getGatewayInfo(),
      ])
      const globalMap = globalRes?.data?.agent_models || {}
      const gateway = gatewayRes?.data || {}
      const { ids: validModelIds } = buildCatalogMaps(gateway)
      setCatalogGatewayInfo(gateway)
      setAiConfigGatewayInfo(gateway)
      setAgentMaps((prev) => ({
        ...prev,
        global: globalMap,
        validModelIds,
        catalogLoaded: true,
      }))
      if (aiConfigModalOpen && detail?.reason === 'global-agent-models') {
        setAiConfigModelDraft(resolveGlobalAgentModel(globalMap))
      }
    } catch {
      /* ignore background refresh errors */
    }
  }), [aiConfigModalOpen, resolveGlobalAgentModel])

  const aiConfigGlance = useMemo(() => {
    const modelId = resolveGlobalAgentModel(agentMaps.global || {})
    const gateway = catalogGatewayInfo || aiConfigGatewayInfo || {}
    const { byId } = buildCatalogMaps(gateway)
    if (!modelId) {
      return { configured: false, primary: '未配置', detail: `尚未配置` }
    }
    const opt = byId?.[modelId]
    const shortLabel = opt?.label || opt?.model || modelId
    const fullLabel = opt
      ? [opt._groupLabel, opt.label || opt.model || opt.id].filter(Boolean).join(' · ')
      : modelId
    return {
      configured: true,
      primary: shortLabel,
      detail: fullLabel,
    }
  }, [
    agentMaps.global,
    catalogGatewayInfo,
    aiConfigGatewayInfo,
    resolveGlobalAgentModel,
  ])

  const openAiConfigModal = useCallback(async () => {
    setAiConfigModalOpen(true)
    setAiConfigLoading(true)
    setAiConfigMsg('')
    try {
      const [globalRes, gatewayRes] = await Promise.all([
        getGlobalAgentModels(),
        getGatewayInfo(),
      ])
      const globalMap = globalRes?.data?.agent_models || {}
      const gateway = gatewayRes?.data || {}
      const { ids: validModelIds } = buildCatalogMaps(gateway)
      setAiConfigModelDraft(resolveGlobalAgentModel(globalMap))
      setAiConfigGatewayInfo(gateway)
      setCatalogGatewayInfo(gateway)
      setAgentMaps((prev) => ({
        ...prev,
        global: globalMap,
        validModelIds,
        catalogLoaded: true,
      }))
    } catch (e) {
      setAiConfigMsg(formatApiErrorMessage(e, '加载 AI 配置失败'))
    } finally {
      setAiConfigLoading(false)
    }
  }, [resolveGlobalAgentModel])

  const saveAiConfigModal = useCallback(async () => {
    setAiConfigSaving(true)
    setAiConfigMsg('正在保存…')
    try {
      const modelId = String(aiConfigModelDraft || '').trim()
      const payload = modelId ? { '*': modelId } : {}
      const r = await updateGlobalAgentModels(payload)
      const globalMap = r?.data?.agent_models || payload
      setAgentMaps((prev) => ({ ...prev, global: globalMap }))
      setAiConfigModelDraft(resolveGlobalAgentModel(globalMap))
      setAiConfigMsg('已保存')
      setAgentConfigAlert(null)
      notifyLlmConfigChanged({
        reason: 'global-agent-models',
        source: 'novel-detail',
        agentModels: globalMap,
      })
      try { setTimeout(() => setAiConfigModalOpen(false), 450) } catch { /* ignore */ }
    } catch (e) {
      setAiConfigMsg(formatApiErrorMessage(e, '保存失败'))
    } finally {
      setAiConfigSaving(false)
    }
  }, [aiConfigModelDraft, resolveGlobalAgentModel])

  const handleTabChange = useCallback((nextTab) => {
    if (agentConfigAlert) {
      setAgentConfigAlert(null)
    }
    setTab(nextTab)
  }, [agentConfigAlert])

  const openBookAgentConfigTab = useCallback(() => {
    setAgentConfigAlert(null)
    openAiConfigModal()
  }, [openAiConfigModal])

  const writtenChapterNumbers = useMemo(
    () => (chapters || []).map((c) => Number(c.chapter_number)).filter((n) => n > 0),
    [chapters],
  )

  const exportableChapterCount = useMemo(
    () => (chapters || []).filter((row) => Number(row?.size) > 0).length,
    [chapters],
  )

  const handleOpenChapterExport = useCallback(async () => {
    if (!exportableChapterCount) {
      await showAlert({
        title: '暂无可导出章节',
        message: '当前还没有写入正文的章节，完成写作后再导出。',
      })
      return
    }
    if (hasUnsavedChange) {
      const proceed = await requestConfirm({
        title: '导出已保存内容',
        message: '当前章节有未保存修改。导出的是已保存到磁盘的内容，是否继续？',
        confirmLabel: '继续导出',
      })
      if (!proceed) return
    }
    setChapterExportOpen(true)
  }, [exportableChapterCount, hasUnsavedChange, requestConfirm, showAlert])

  const tracedChapterSet = useMemo(
    () => new Set(
      (stateTraces || [])
        .map((t) => Number(t?.chapter))
        .filter((n) => n > 0),
    ),
    [stateTraces],
  )

  const traceChapterGate = useMemo(
    () => resolveStateTraceChapterGate(traceFilterChapter, writtenChapterNumbers, tracedChapterSet),
    [traceFilterChapter, writtenChapterNumbers, tracedChapterSet],
  )

  const outlineVolumes = useMemo(
    () => worldState?.大纲?.卷结构 || {},
    [worldState?.大纲?.卷结构],
  )
  const navTree = useMemo(
    () => buildNovelStructureNav({
      outlineVolumes,
      volumeOutlines,
      blockOutlines,
      writtenChapters: writtenChapterNumbers,
    }),
    [outlineVolumes, volumeOutlines, blockOutlines, writtenChapterNumbers],
  )

  const reloadBlockOutlines = useCallback(async () => {
    try {
      const r = await getBlockOutlines(name)
      const next = r.data?.block_outlines || {}
      setBlockOutlines({ ...next })
      return next
    } catch {
      return null
    }
  }, [name])

  // 正文 tab 内「剧情规划」Agent 回填章节规划字段
  const handleApplyChapterPlanFields = useCallback(async (fields) => {
    if (!fields || typeof fields !== 'object') throw new Error('缺少可保存的章节规划字段')
    if (!name || !navVolKey || navBlockIndex == null || selectedChapter == null) {
      throw new Error('无法定位要更新的卷、剧情块或章节')
    }
    const patchFields = Object.fromEntries(
      CHAPTER_PLAN_PERSIST_KEYS
        .filter((key) => Object.prototype.hasOwnProperty.call(fields, key))
        .map((key) => [key, String(fields[key] ?? '').trim()]),
    )
    if (!Object.keys(patchFields).length) throw new Error('没有可保存的章节规划字段')
    const response = await patchChapterPlanField(name, {
      vol_key: navVolKey,
      block_index: navBlockIndex,
      scope: 'chapter',
      chapter_num: selectedChapter,
      fields: patchFields,
    })
    const saved = response?.data || {}
    if (saved.block_outline && saved.storage_key) {
      handleBlockOutlineUpdate(saved.block_outline, saved.storage_key)
    } else {
      await reloadBlockOutlines()
    }
    return saved
  }, [name, navVolKey, navBlockIndex, selectedChapter, reloadBlockOutlines, handleBlockOutlineUpdate])

  const handleApplyPlanTabChapterPlanFields = useCallback(async (fields) => {
    if (!fields || typeof fields !== 'object') throw new Error('缺少可保存的章节规划字段')
    if (!name || !planNavVolKey || planNavBlockIndex == null || planSelectedChapter == null) {
      throw new Error('无法定位要更新的卷、剧情块或章节')
    }
    const patchFields = Object.fromEntries(
      CHAPTER_PLAN_PERSIST_KEYS
        .filter((key) => Object.prototype.hasOwnProperty.call(fields, key))
        .map((key) => [key, String(fields[key] ?? '').trim()]),
    )
    if (!Object.keys(patchFields).length) throw new Error('没有可保存的章节规划字段')
    const response = await patchChapterPlanField(name, {
      vol_key: planNavVolKey,
      block_index: planNavBlockIndex,
      scope: 'chapter',
      chapter_num: planSelectedChapter,
      fields: patchFields,
    })
    const saved = response?.data || {}
    if (saved.block_outline && saved.storage_key) {
      handleBlockOutlineUpdate(saved.block_outline, saved.storage_key)
    } else {
      await reloadBlockOutlines()
    }
    return saved
  }, [
    name,
    planNavVolKey,
    planNavBlockIndex,
    planSelectedChapter,
    reloadBlockOutlines,
    handleBlockOutlineUpdate,
  ])

  const syncNavToChapter = useCallback((chapterNum) => {
    const n = Number(chapterNum)
    if (!n || n < 1) return
    const target = resolvePlotPlanTargetForChapter(
      n,
      volumeOutlines,
      outlineVolumes,
      navVolKey || null,
    )
    setNavVolKey(target.volKey)
    setNavBlockIndex(target.blockIndex)
  }, [volumeOutlines, outlineVolumes, navVolKey])

  const syncTraceNavToChapter = useCallback((chapterNum, preferredVolKey = null) => {
    const n = Number(chapterNum)
    if (!n || n < 1) return
    const target = resolvePlotPlanTargetForChapter(
      n,
      volumeOutlines,
      outlineVolumes,
      preferredVolKey || navVolKey || null,
    )
    if (target.volKey) setNavVolKey(target.volKey)
    if (target.blockIndex != null) setNavBlockIndex(target.blockIndex)
    setTraceFilterChapter(n)
  }, [volumeOutlines, outlineVolumes, navVolKey])

  const stateTraceVolKey = useMemo(() => {
    const direct = String(navVolKey || '').trim()
    if (direct) return direct
    if (!traceFilterChapter) return ''
    return String(resolvePlotPlanTargetForChapter(
      traceFilterChapter,
      volumeOutlines,
      outlineVolumes,
    ).volKey || '').trim()
  }, [navVolKey, traceFilterChapter, volumeOutlines, outlineVolumes])

  const handleNavSelectVolume = useCallback((volKey) => {
    setNavVolKey(volKey)
    setTab((t) => (WORKBENCH_TABS.has(t) ? t : 'volume_outline'))
  }, [])

  const handleNavSelectBlock = useCallback((volKey, blockIndex) => {
    setNavVolKey(volKey)
    setNavBlockIndex(blockIndex)
  }, [])

  const loadMemory = async ({ refreshLifecycle = false } = {}) => {
    try {
      const [entRes, snapRes, cfgRes, traceRes] = await Promise.all([
        getEntities(name, undefined, { refreshLifecycle }),
        getSnapshots(name),
        getNovelConfig(name),
        getStateTraces(name),
      ])
      const index = entRes.data.entities || {}
      setEntityIndex(index)
      setSnapshots(snapRes.data.snapshots || [])
      const cfg = normalizeNovelConfigDraft(cfgRes.data)
      setNovelConfig(cfg)
      setConfigDraft(cfg)
      setStateTraces(traceRes.data.traces || [])
    } catch (e) {
      showAppError(e, '记忆数据加载失败，现有内容未被修改', {
        id: `memory-load-${name}`,
        title: '记忆数据未加载',
        actionLabel: '重试',
        onAction: () => loadMemory({ refreshLifecycle }),
      })
    }
  }

  useEffect(() => {
    const actions = pageActionsRef.current
    if (tab === 'memory') actions.loadMemory?.({ refreshLifecycle: true })
    else if (tab === 'settings' || tab === 'state' || tab === 'state_traces' || tab === 'outline') actions.loadMemory?.()
    if (tab === 'state' || tab === 'state_traces') {
      actions.loadContextPreview?.({ refreshLifecycle: true })
      actions.loadWorldState?.()
    }
    if (tab === 'outline' || tab === 'volume_outline') actions.loadWorldState?.()
  }, [tab, name])

  useEffect(() => {
    if (!selectedChapter) return
    syncNavToChapter(selectedChapter)
  }, [selectedChapter, volumeOutlines, blockOutlines, syncNavToChapter])

  // 进入章节 tab 且尚未选中章节时，默认打开最新章
  useEffect(() => {
    if (tab !== 'chapters') return
    if (selectedChapter != null) return
    if (!latestChapterNumber) return
    if (running) return
    pageActionsRef.current.openChapter?.(latestChapterNumber)
  }, [tab, selectedChapter, latestChapterNumber, running, name])

  // 进入剧情规划 tab 时，默认定位到最新章节的规划
  const planTabInitRef = useRef(false)
  useEffect(() => {
    if (tab !== 'volume_outline') {
      planTabInitRef.current = false
      return
    }
    if (planTabInitRef.current) return
    if (!latestChapterNumber || !navTree.volumes.length) return
    planTabInitRef.current = true
    const { volKey, blockIndex } = findLatestLocation(navTree, latestChapterNumber)
    if (volKey) setPlanNavVolKey(volKey)
    if (blockIndex != null) setPlanNavBlockIndex(blockIndex)
    setPlanSelectedChapter(latestChapterNumber)
  }, [tab, latestChapterNumber, navTree, name])

  useEffect(() => {
    if (!WORKBENCH_TABS.has(tab)) return
    const focusChapter = tab === 'state_traces' ? traceFilterChapter : selectedChapter
    const fb = resolveFallbackSelection(navTree, {
      volKey: navVolKey || stateTraceVolKey,
      blockIndex: navBlockIndex,
      chapterNum: focusChapter,
    })
    if (fb.volKey && fb.volKey !== navVolKey) setNavVolKey(fb.volKey)
    if (fb.blockIndex != null && fb.blockIndex !== navBlockIndex) setNavBlockIndex(fb.blockIndex)
  }, [navTree, tab, navVolKey, navBlockIndex, selectedChapter, traceFilterChapter, stateTraceVolKey])

  useEffect(() => {
    if (tab !== 'state_traces') return
    if (traceFilterChapter) return
    if (!stateTraces?.length) return
    const hasVolContext = Boolean(
      Object.keys(volumeOutlines || {}).length
      || Object.keys(outlineVolumes?.卷结构 || outlineVolumes || {}).length,
    )
    if (!hasVolContext) return
    const chapters = stateTraces
      .map((t) => Number(t?.chapter))
      .filter((n) => n > 0)
      .sort((a, b) => a - b)
    const pick = chapters[chapters.length - 1]
    if (pick) syncTraceNavToChapter(pick)
  }, [tab, stateTraces, traceFilterChapter, volumeOutlines, outlineVolumes, syncTraceNavToChapter])

  useEffect(() => {
    if (tab !== 'state_traces' || !traceFilterChapter) return
    if (navVolKey) return
    syncTraceNavToChapter(traceFilterChapter)
  }, [tab, traceFilterChapter, navVolKey, syncTraceNavToChapter])

  // 工作台 tab 锁定整屏高度（各栏内部滚动）；非工作台 tab 恢复页面级滚动
  useLayoutEffect(() => {
    const isWorkbench = WORKBENCH_TABS.has(tab)
    const root = document.documentElement
    if (isWorkbench) {
      root.dataset.workbench = '1'
      delete root.dataset.novelPageScroll
      if (embedded) delete root.dataset.novelEmbedScroll
    } else {
      delete root.dataset.workbench
      root.dataset.novelPageScroll = '1'
      if (embedded) root.dataset.novelEmbedScroll = '1'
    }
    return () => {
      delete root.dataset.workbench
      delete root.dataset.novelPageScroll
      delete root.dataset.novelEmbedScroll
    }
  }, [tab, embedded])

  const openEntityCard = async (entityId) => {
    setSelectedEntity(entityId)
    setEntityCard(null)
    setResolveForm(null)
    try {
      const r = await getEntityCard(name, entityId)
      setEntityCard(r.data)
    } catch (e) {
      showAppError(e, '实体卡片加载失败', {
        id: `entity-card-load-${name}-${entityId}`,
        title: '实体卡片未加载',
        actionLabel: '重试',
        onAction: () => openEntityCard(entityId),
      })
    }
  }

  const handleSetImportance = async (entityId, importance) => {
    try {
      await setEntityImportance(name, entityId, importance)
      setEntityCard(prev => prev ? { ...prev, importance } : prev)
      // 同步更新索引中的 importance
      setEntityIndex(prev => {
        const updated = { ...prev }
        for (const etype of Object.keys(updated)) {
          if (updated[etype][entityId]) {
            updated[etype] = { ...updated[etype], [entityId]: { ...updated[etype][entityId], importance } }
          }
        }
        return updated
      })
    } catch (e) {
      showAppError(e, '重要程度保存失败', {
        id: `entity-importance-${name}-${entityId}`,
        title: '重要程度未更新',
        actionLabel: '重试',
        onAction: () => handleSetImportance(entityId, importance),
      })
    }
  }

  const syncEntityLifecycleInIndex = (entityId, patch) => {
    setEntityIndex(prev => {
      const next = { ...prev }
      for (const etype of Object.keys(next)) {
        if (next[etype]?.[entityId]) {
          next[etype] = {
            ...next[etype],
            [entityId]: { ...next[etype][entityId], ...patch },
          }
        }
      }
      return next
    })
  }

  const handleSetLifecycle = async (entityId, lifecycle_status, extra = {}) => {
    setLifecycleSaving(true)
    try {
      await setEntityLifecycle(name, entityId, { lifecycle_status, ...extra })
      const r = await getEntityCard(name, entityId)
      setEntityCard(r.data)
      syncEntityLifecycleInIndex(entityId, {
        lifecycle_status: r.data.lifecycle_status,
        ...(r.data.lifecycle_manual !== undefined && { lifecycle_manual: r.data.lifecycle_manual }),
      })
      setResolveForm(null)
    } catch (e) {
      showAppError(e, '保存失败', { title: '实体信息未保存' })
    } finally {
      setLifecycleSaving(false)
    }
  }

  const handleClearLifecycleManual = async (entityId) => {
    setLifecycleSaving(true)
    try {
      await setEntityLifecycle(name, entityId, { auto: true })
      await loadMemory()
      try {
        const r = await getEntityCard(name, entityId)
        setEntityCard(r.data)
      } catch {
        setEntityCard(null)
      }
    } catch (e) {
      showAppError(e, '操作失败', { title: '实体状态未更新' })
    } finally {
      setLifecycleSaving(false)
    }
  }

  /**
   * 乐观更新实体字段并持久化。
   * patch 结构同后端 patch_entity_fields：
   *   { name: '...' } | { summary: '...' }
   *   | { key_attributes: { personality: '...' } }
   *   | { current_state: { location: '...' } }
   */
  const handlePatchEntity = useCallback(async (patch) => {
    if (!entityCard) return
    const snapshot = entityCard
    // 乐观更新
    setEntityCard(cur => {
      if (!cur) return cur
      const next = { ...cur }
      for (const [k, v] of Object.entries(patch)) {
        if ((k === 'key_attributes' || k === 'current_state') && v && typeof v === 'object') {
          next[k] = { ...(cur[k] || {}), ...v }
        } else {
          next[k] = v
        }
      }
      return next
    })
    // 如果改了 name，同步更新左侧列表
    if ('name' in patch) {
      setEntityIndex(idx => {
        const next = { ...idx }
        for (const etype of Object.keys(next)) {
          if (next[etype]?.[snapshot.entity_id]) {
            next[etype] = {
              ...next[etype],
              [snapshot.entity_id]: { ...next[etype][snapshot.entity_id], name: patch.name }
            }
          }
        }
        return next
      })
    }
    try {
      await patchEntityFields(name, snapshot.entity_id, patch)
    } catch (e) {
      // 回滚
      setEntityCard(snapshot)
      showAppError(e, '保存失败', { title: '实体字段未保存' })
    }
  }, [entityCard, name])

  const handleMigrateImportance = async () => {
    try {
      await migrateImportance(name)
      await loadMemory()
    } catch (e) {
      showAppError(e, '重要程度迁移失败，原有数据未被修改', {
        id: `importance-migrate-${name}`,
        title: '重要程度未迁移',
        actionLabel: '重试',
        onAction: handleMigrateImportance,
      })
    }
  }

  const handleConfigChange = (section, key, value) => {
    setConfigDraft((prev) => {
      const base = prev && typeof prev === 'object' ? prev : {}
      return {
        ...base,
        [section]: {
          ...(base[section] && typeof base[section] === 'object' ? base[section] : {}),
          [key]: Number.isNaN(Number(value)) ? value : Number(value),
        },
      }
    })
  }

  const handleConfigSave = async () => {
    setConfigSaving(true); setConfigMsg('')
    try {
      const r = await updateNovelConfig(name, configDraft)
      const cfg = normalizeNovelConfigDraft(r.data.config)
      setNovelConfig(cfg)
      setConfigDraft(cfg)
      setConfigMsg('✓ 保存成功')
    } catch (e) {
      setConfigMsg('✗ 保存失败')
      showAppError(e, '参数配置保存失败', {
        id: `novel-config-save-${name}`,
        title: '参数配置未保存',
        actionLabel: '重试',
        onAction: handleConfigSave,
      })
    }
    finally { setConfigSaving(false); setTimeout(() => setConfigMsg(''), 2500) }
  }

  const persistChapterContent = async (chapterNum, text, { silent = false } = {}) => {
    if (!chapterNum || running || isRefreshingStateMemory) return false
    if (!silent) setSavingContent(true)
    try {
      await saveChapter(name, chapterNum, text)
      if (Number(selectedChapter) === Number(chapterNum)) {
        setChapterContent(text)
        setEditingText(text)
        chapterEditorDraftRef.current = text
        setHasUnsavedChange(false)
      }
      if (!silent) {
        setSaveMsg('已保存')
        setTimeout(() => setSaveMsg(''), 2000)
      }
      await loadChapters()
      return true
    } catch (e) {
      if (!silent) {
        showAppError(e, '保存失败', { title: '章节未保存' })
      }
      return false
    } finally {
      if (!silent) setSavingContent(false)
    }
  }

  const handleSaveContent = async (contentOverride) => {
    const hasOverride = contentOverride != null
    const text = hasOverride ? String(contentOverride) : editingText
    if (!selectedChapter) return
    if (!hasOverride && !hasUnsavedChange) return
    await persistChapterContent(selectedChapter, text)
  }

  persistChapterContentRef.current = persistChapterContent

  useEffect(() => {
    if (!leaveGuardRef) return undefined
    const guard = async () => {
      if (!hasUnsavedChangeRef.current) return true
      const chapterNum = selectedChapterRef.current
      if (!chapterNum) return true
      return persistChapterContentRef.current?.(
        chapterNum,
        chapterEditorDraftRef.current,
        { silent: false },
      )
    }
    leaveGuardRef.current = guard
    return () => {
      if (leaveGuardRef.current === guard) leaveGuardRef.current = null
    }
  }, [leaveGuardRef])

  const handleInjectionToggle = (agentKey, fieldKey, enabled) => {
    setConfigDraft((prev) => {
      const base = prev && typeof prev === 'object' ? prev : {}
      const inj = normalizeAgentInjectionConfig(base.agent_injection)
      const agentCfg = { ...(inj[agentKey] || {}) }
      agentCfg[fieldKey] = {
        ...normalizeInjectionFieldCfg(agentCfg[fieldKey]),
        enabled,
      }
      return {
        ...base,
        agent_injection: { ...inj, [agentKey]: agentCfg },
      }
    })
  }

  const handleInjectionCount = (agentKey, fieldKey, count) => {
    setConfigDraft((prev) => {
      const base = prev && typeof prev === 'object' ? prev : {}
      const inj = normalizeAgentInjectionConfig(base.agent_injection)
      const agentCfg = { ...(inj[agentKey] || {}) }
      agentCfg[fieldKey] = {
        ...normalizeInjectionFieldCfg(agentCfg[fieldKey]),
        count: Number(count),
      }
      return {
        ...base,
        agent_injection: { ...inj, [agentKey]: agentCfg },
      }
    })
  }

  const _applyConfigPreset = (mode) => {
    setConfigDraft(prev => {
      const ms = { ...(prev?.memory_system || {}) }
      const gen = { ...(prev?.generation || {}) }
      if (mode === 'balanced') {
        Object.assign(ms, {
          recent_full_chapters: 1,
          recent_summary_chapters: 2,
          recent_key_info_chapters: 3,
          max_entity_timeline_entries: 5,
          cooling_window: 8,
          cold_window: 24,
          max_active_foreshadows: 10
        })
      } else if (mode === 'coherence') {
        Object.assign(ms, {
          recent_full_chapters: 2,
          recent_summary_chapters: 4,
          recent_key_info_chapters: 6,
          max_entity_timeline_entries: 8,
          cooling_window: 12,
          cold_window: 36,
          max_active_foreshadows: 10
        })
      } else if (mode === 'speed') {
        Object.assign(ms, {
          recent_full_chapters: 1,
          recent_summary_chapters: 1,
          recent_key_info_chapters: 2,
          max_entity_timeline_entries: 3,
          cooling_window: 5,
          cold_window: 15,
          max_active_foreshadows: 10
        })
      }
      return { ...prev, memory_system: ms, generation: gen }
    })
    setConfigMsg('✓ 已应用预设，请记得保存')
    setTimeout(() => setConfigMsg(''), 2500)
  }

  const resolveChapterTitle = useCallback((chapterNum) => {
    const card = getChapterPlotPlanCard(blockOutlines, chapterNum)
    const fromPlan = String(card?.章节名称 || '').trim()
    if (fromPlan) return fromPlan
    const fromOutline = worldState?.细纲?.find((o) => o[`第${chapterNum}章`])?.[`第${chapterNum}章`]?.章节名称
    if (fromOutline) return String(fromOutline).trim()
    const row = chapters.find((c) => Number(c?.chapter_number) === Number(chapterNum))
    return String(row?.title || '').trim()
  }, [worldState?.细纲, blockOutlines, chapters])

  const loadChapterBody = async (num) => {
    const r = await getChapter(name, num)
    const raw = typeof r.data.content === 'string' ? r.data.content : String(r.data.content ?? '')
    return normalizeChapterBodyText(raw)
  }

  const openChapter = async (num, { restoreRefine = true } = {}) => {
    const prevChapter = selectedChapter
    if (
      prevChapter
      && prevChapter !== num
      && hasUnsavedChange
      && !running
      && !isRefreshingStateMemory
    ) {
      const draft = chapterEditorDraftRef.current
      const saved = await persistChapterContent(prevChapter, draft, { silent: true })
      if (!saved) return
    }

    const openRequestId = ++chapterOpenRequestRef.current
    generatedChapterRefreshRequestRef.current += 1
    selectedChapterRef.current = num
    setSelectedChapter(num)
    const row = chapters.find((c) => Number(c?.chapter_number) === Number(num))
    if (!row?.is_blank_chapter) setAiChapterHint('')
    setHasUnsavedChange(false)
    setRefineRequirement('')
    const session = refineSessionRef.current
    const sessionForChapter = session && session.chapter === num && (session.running || session.done)
    if (sessionForChapter) {
      syncRefineUiFromSession(num)
    } else if (session?.running || session?.done) {
      setRefineMode(false)
      setRefineRunning(!!session.running)
      setRefineDone(!!session.done)
      setActiveRefineChapter(session.chapter)
    } else {
      clearRefineView()
    }
    contentRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    setLogicReview(null)
    if (!row) {
      chapterEditorDraftRef.current = ''
      setChapterContent('')
      setEditingText('')
      setChapterEditorSyncVersion((version) => version + 1)
      if (!sessionForChapter) setOriginalSnapshot('')
      return
    }
    loadLogicReview(num)

    try {
      const [content, refineRes] = await Promise.all([
        loadChapterBody(num),
        getChapterRefine(name, num).catch(() => ({ data: { content: '', exists: false } })),
      ])
      if (
        openRequestId !== chapterOpenRequestRef.current
        || Number(selectedChapterRef.current) !== Number(num)
      ) return
      chapterEditorDraftRef.current = content
      setChapterContent(content)
      setEditingText(content)
      setChapterEditorSyncVersion((version) => version + 1)
      if (!sessionForChapter) {
        setOriginalSnapshot(content)
      }
      const refined = typeof refineRes?.data?.content === 'string' ? refineRes.data.content : ''
      if (restoreRefine && !session?.running && refined.trim() && refineRes?.data?.exists) {
        setRefineText(refined)
        setRefineMode(true)
        setRefineDone(true)
        refineSessionRef.current = {
          chapter: num,
          originalSnapshot: content,
          refineText: refined,
          requirement: '',
          refineRaw: '',
          running: false,
          done: true,
          error: '',
        }
        setActiveRefineChapter(num)
      }
    } catch (e) {
      if (
        openRequestId !== chapterOpenRequestRef.current
        || Number(selectedChapterRef.current) !== Number(num)
      ) return
      const detail = e?.response?.data?.detail
      const isNotFound = e?.response?.status === 404 || detail === '章节不存在'
      if (isNotFound && chapterHasPlotPlan(blockOutlines, num)) {
        chapterEditorDraftRef.current = ''
        setChapterContent('')
        setEditingText('')
        setChapterEditorSyncVersion((version) => version + 1)
        if (!sessionForChapter) setOriginalSnapshot('')
        return
      }
      const content = `（章节内容加载失败：${formatApiErrorMessage(e, '请稍后重试')}）`
      chapterEditorDraftRef.current = content
      setChapterContent(content)
      setEditingText(content)
      setChapterEditorSyncVersion((version) => version + 1)
      if (!sessionForChapter) setOriginalSnapshot(content)
    }
  }

  pageActionsRef.current = {
    loadChapters,
    loadWorldState,
    loadMemory,
    loadContextPreview,
    openChapter,
    refreshGeneratedChapterContent,
  }

  const _handleOpenRefineView = async () => {
    if (!selectedChapter || running || isStateUpdateBusy) return
    if (refineMode && !refineRunning) {
      setRefineMode(false)
      return
    }
    if (refineMode && refineRunning) return
    if (!editingText.trim() && !chapterContent.trim()) {
      showAppWarning('当前章节暂无正文，无法润色')
      return
    }
    await ensureRefineViewOpen()
  }

  const ensureRefineViewOpen = async () => {
    if (!selectedChapter || running || isStateUpdateBusy) return false
    if (!editingText.trim() && !chapterContent.trim()) {
      showAppWarning('当前章节暂无正文，无法润色')
      return false
    }
    const chap = selectedChapter
    const snapshot = editingText || chapterContent
    setRefineError('')
    if (!refineMode) {
      setOriginalSnapshot(snapshot)
    }
    const session = refineSessionRef.current
    if (session && session.chapter === chap && (session.running || session.done || session.refineText)) {
      syncRefineUiFromSession(chap)
      setRefineMode(true)
      return true
    }
    if (!refineMode) {
      setOriginalSnapshot(snapshot)
      try {
        const refineRes = await getChapterRefine(name, chap)
        const refined = typeof refineRes?.data?.content === 'string' ? refineRes.data.content : ''
        if (refined.trim() && refineRes?.data?.exists) {
          setRefineText(refined)
          setRefineDone(true)
          refineSessionRef.current = {
            chapter: chap,
            originalSnapshot: snapshot,
            refineText: refined,
            requirement: refineRequirement,
            refineRaw: '',
            running: false,
            done: true,
            error: '',
          }
        } else {
          setRefineText('')
          setRefineDone(false)
          refineRawRef.current = ''
        }
      } catch {
        setRefineText('')
        setRefineDone(false)
        refineRawRef.current = ''
      }
    }
    setRefineMode(true)
    return true
  }

  const handleRefineWithLogicIssues = async ({
    indices = null,
    mode = logicRefineImportMode,
    skipStructuralWarning = false,
  } = {}) => {
    if (!selectedChapter || running || isStateUpdateBusy || refineRunning) return
    if (selectedChapter !== latestChapterNumber) {
      await showAlert({
        title: '无法润色',
        message: `按意见润色仅支持最后一章（当前最新：第${latestChapterNumber}章）`,
      })
      return
    }
    if (!(editingText || chapterContent).trim()) {
      await showAlert({ title: '无法润色', message: '当前章节暂无正文，无法润色' })
      return
    }
    if (!logicReview) {
      await showAlert({ title: '无法润色', message: '本章暂无审稿意见' })
      return
    }
    const formatted = formatLogicIssuesForRefine(logicReview, {
      indices,
      mode,
      openOnly: true,
    })
    if (!formatted.text) {
      await showAlert({
        title: '无法润色',
        message: mode === 'text_only' ? '没有可润色的文字优化类意见' : '没有待处理的审稿意见',
      })
      return
    }
    if (!skipStructuralWarning && formatted.hasStructural) {
      const ok = await requestConfirm({
        title: '结构级问题',
        message: '所选意见含结构级问题（如跨章吞并、连续性错误等），润色可能无法完全修复。\n\n仍要导入润色吗？（也可考虑使用「重新生成本章」）',
        confirmLabel: '仍要润色',
        cancelLabel: '取消',
      })
      if (!ok) return
    }
    const opened = await ensureRefineViewOpen()
    if (!opened) return
    setRefineRequirement(formatted.text)
    setPendingRefinedIssues((prev) => ({
      ...prev,
      [selectedChapter]: formatted.indices,
    }))
    window.setTimeout(() => {
      refineRequirementInputRef.current?.focus()
      refineRequirementInputRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }, 80)
  }

  const handleRegenerateFromLogicReview = async ({ issueIndex = null } = {}) => {
    if (!selectedChapter || running || refineRunning) return
    if (selectedChapter !== latestChapterNumber) {
      await showAlert({
        title: '无法重新生成',
        message: `重新生成仅支持最后一章（当前最新：第${latestChapterNumber}章）`,
      })
      return
    }
    const chap = selectedChapter
    let msg = `将重新生成第 ${chap} 章正文，当前正文会被覆盖。是否继续？`
    if (issueIndex != null && logicReview?.问题列表?.[issueIndex]) {
      const item = logicReview.问题列表[issueIndex]
      const typ = String(item?.问题类型 || '').trim()
      msg = typ
        ? `将重新生成第 ${chap} 章以修复「${typ}」类结构问题，当前正文会被覆盖。是否继续？`
        : msg
    } else if (logicReview?.verdict === 'regenerate' && logicReview?.重写原因) {
      msg = `本章判定为 regenerate：${String(logicReview.重写原因).slice(0, 120)}…\n\n重新生成将覆盖当前正文，是否继续？`
    }
    const ok = await requestConfirm({
      title: '重新生成本章',
      message: msg,
      confirmLabel: '重新生成',
      danger: true,
    })
    if (!ok) return
    handleGenerate(chap, chap)
  }

  const _handleLogicRefineImportModeChange = (mode) => {
    const next = mode === 'text_only' ? 'text_only' : 'all'
    setLogicRefineImportMode(next)
    writeLogicRefineImportMode(next)
  }

  const handleRecheckChapterLogic = async () => {
    if (!selectedChapter || running || refineRunning || isRecheckingLogic || isStateUpdateBusy) return
    if (selectedChapter !== latestChapterNumber) {
      await showAlert({
        title: '无法重新检验',
        message: `重新检验仅支持最后一章（当前最新：第${latestChapterNumber}章）`,
      })
      return
    }
    const issueList = Array.isArray(logicReview?.问题列表) ? logicReview.问题列表 : []
    if (!issueList.length) return
    const snapshot = String(editingText || chapterContent || '').trim()
    const chapterNameSnapshot = String(
      writerChapterTitleRef.current
      || getChapterTitle(selectedChapter)
      || fallbackChapterTitleFromBody(snapshot)
      || ''
    ).trim()
    if (!snapshot) {
      await showAlert({ title: '无法重新检验', message: '当前章节暂无正文，无法重新检验' })
      return
    }
    isRecheckingLogicRef.current = true
    setIsRecheckingLogic(true)
    setGenError('')
    const pendingCount = Array.isArray(pendingRefinedIssues[selectedChapter])
      ? pendingRefinedIssues[selectedChapter].length
      : countOpenIssues(logicReview)
    setGenStage(
      pendingCount > 0
        ? `正在验证 ${pendingCount} 条审稿意见…`
        : '正在重新检验…'
    )
    fetchLogs().catch(() => {})
    try {
      if (hasUnsavedChange) {
        await saveChapter(name, selectedChapter, editingText || chapterContent)
        setChapterContent(editingText || chapterContent)
        setHasUnsavedChange(false)
      }
      const verifyIndices = pendingRefinedIssues[selectedChapter]
      const rr = await recheckChapterLogic(name, selectedChapter, snapshot, chapterNameSnapshot, workflowApiOpts({
        verifyIssueIndices: Array.isArray(verifyIndices) && verifyIndices.length ? verifyIndices : null,
      }))
      const verdict = rr?.data?.verdict || '—'
      const issueCount = Number(rr?.data?.issue_count || 0)
      setPendingRefinedIssues((prev) => {
        const next = { ...prev }
        delete next[selectedChapter]
        return next
      })
      setSaveMsg(
        rr?.data?.check_mode === 'verify'
          ? (issueCount > 0
            ? `验证完成：仍有 ${issueCount} 项未修复（${verdict}）`
            : `验证完成：待验证问题均已修复（${verdict}）`)
          : (issueCount > 0
            ? `重新检验完成：${verdict}，${issueCount} 项问题`
            : `重新检验完成：${verdict}，无问题`)
      )
      setTimeout(() => setSaveMsg(''), 2800)
      await loadLogicReview(selectedChapter)
      await fetchLogs()
    } catch (e) {
      await showAlert({
        title: '重新检验失败',
        message: formatApiErrorMessage(e, '重新检验失败'),
      })
    } finally {
      isRecheckingLogicRef.current = false
      setIsRecheckingLogic(false)
      setGenStage('')
      fetchLogs().catch(() => {})
    }
  }

  const handleNavSelectChapter = (volKey, blockIndex, chapterNum) => {
    setNavVolKey(volKey)
    setNavBlockIndex(blockIndex)
    setTab('chapters')
    openChapter(chapterNum)
  }

  const _handleAiPanelIconAction = async (key) => {
    if (key === 'refine') {
      await ensureRefineViewOpen()
      return
    }
    if (key === 'logic' && selectedChapter) {
      loadLogicReview(selectedChapter)
      return
    }
    if (key === 'retrackChapter') {
      handleRefreshStateMemory()
      return
    }
    if (key === 'maintainEntity') {
      await showAlert({
        title: '维护实体',
        message: selectedEntity && entityCard
          ? `当前选中：${entityCard.name}。请在中栏编辑字段，或使用「刷新小说状态」同步全书。`
          : '请先在中间区域选择一个实体。',
      })
    }
  }

  const _handleAiPanelPillAction = async (key) => {
    if (key === 'refineIssues') {
      await handleRefineWithLogicIssues({ mode: logicRefineImportMode })
    } else if (key === 'recheck') {
      await handleRecheckChapterLogic()
    } else if (key === 'regenerate') {
      await handleRegenerateFromLogicReview()
    } else if (key === 'retrackChapter' || key === 'retrackBlock' || key === 'refreshState') {
      handleRefreshStateMemory()
    } else if (key === 'maintainEntity') {
      await showAlert({
        title: '记忆维护',
        message: '请在中间区域选择实体；描述需要更新的字段后，可使用「刷新小说状态」同步全书状态。',
      })
    }
  }

  const handleCenterAiGenerate = async () => {
    if (!selectedChapter || isGenControlsDisabled) return
    try {
      assertChapterWritable(selectedChapter)
    } catch (e) {
      await showAlert({ title: 'AI 生成', message: e?.message || '当前章节不可写作' })
      return
    }
    setAiGenerateHintDraft(aiChapterHint || '')
    setAiGenerateHintOpen(true)
  }

  const confirmCenterAiGenerate = async () => {
    setAiGenerateHintOpen(false)
    setAiChapterHint(aiGenerateHintDraft)
    try {
      assertChapterWritable(selectedChapter)
    } catch (e) {
      await showAlert({ title: 'AI 生成', message: e?.message || '当前章节不可写作' })
      return
    }
    await handleAiFillChapter(aiGenerateHintDraft)
  }

  const handleStartRefine = async (requirementOverride = null) => {
    if (!selectedChapter || refineRunning || running) {
      throw new Error('当前无法启动润色')
    }
    const validSet = new Set((agentMaps.validModelIds || []).map((id) => String(id || '').trim()).filter(Boolean))
    const refineModelId = String(buildEffectiveAgentMapFromStore(agentMaps).RefineAgent || '').trim()
    if (!refineModelId || (validSet.size > 0 && !validSet.has(refineModelId))) {
      const go = window.confirm(
        '全局 Agent 尚未配置有效模型。是否打开顶部「AI 配置」？',
      )
      if (go) {
        if (isContinueNovel) {
          setAgentConfigAlert({ kind: 'continue', summary: {} })
        } else {
          openBookAgentConfigTab()
        }
      }
      throw new Error('全局 Agent 未配置有效模型')
    }
    if (!editingText.trim() && !chapterContent.trim()) {
      throw new Error('当前章节暂无正文，无法润色')
    }
    const chap = selectedChapter
    const snapshot = editingText || chapterContent
    setRefineError('')
    setRefineDone(false)
    setRefineRunning(true)
    setRefineMode(true)
    setTab('chapters')
    setOriginalSnapshot(snapshot)
    setRefineText('')
    refineRawRef.current = ''
    refineSessionRef.current = {
      chapter: chap,
      originalSnapshot: snapshot,
      refineText: '',
      requirement: (
        requirementOverride == null ? refineRequirement : String(requirementOverride || '')
      ),
      refineRaw: '',
      running: true,
      done: false,
      error: '',
    }
    setActiveRefineChapter(chap)
    let streamError = ''
    try {
      const stream = sseRefineChapter(
        name,
        chap,
        requirementOverride == null ? refineRequirement : String(requirementOverride || ''),
        async (event) => {
          const s = refineSessionRef.current
          if (!s || s.chapter !== chap) return
          if (event?.type === 'delta' && event?.step === 'refine') {
            const piece = String(event?.delta || '')
            if (piece) {
              const nextRaw = `${s.refineRaw || ''}${piece}`
              const body = normalizeStreamRefineBody(event?.body) || extractBodyFromWriterRaw(nextRaw)
              patchRefineSession({
                refineRaw: nextRaw,
                refineText: body || s.refineText || '',
              })
            }
          }
          if (event?.type === 'error') {
            streamError = event?.message || '润色失败'
            patchRefineSession({
              error: streamError,
              running: false,
            })
          }
          if (event?.type === 'done') {
            const cur = refineSessionRef.current
            const body = normalizeStreamRefineBody(event?.body) || extractBodyFromWriterRaw(cur?.refineRaw || refineRawRef.current)
            patchRefineSession({
              ...(body ? { refineText: body } : {}),
              done: true,
              running: false,
            })
          }
        },
        (err) => {
          streamError = err?.message || '润色失败'
          patchRefineSession({
            error: streamError,
            running: false,
          })
        }
      )
      await stream.promise
      const sessErr = refineSessionRef.current?.error || streamError
      if (sessErr) throw new Error(sessErr)
    } catch (e) {
      patchRefineSession({
        error: e?.message || '润色失败',
        running: false,
      })
      throw e
    }
  }

  const _handleSendRefine = async () => {
    if (refineRunning || running) return
    const requirement = String(refineRequirement || '')
    setRefineRequirement('')
    try {
      await handleStartRefine(requirement)
    } catch {
      /* 错误已写入 refineSession */
    }
  }

  const handleReplaceWithRefine = async (textOverride) => {
    const refined = String(textOverride || refineText || '').trim()
    if (!selectedChapter || !refined) return
    const chap = selectedChapter
    const pendingForChapter = pendingRefinedIssues[chap]
    setSavingContent(true)
    try {
      await saveChapter(name, selectedChapter, refined)
      await deleteChapterRefine(name, selectedChapter).catch(() => {})
      setChapterContent(refined)
      setEditingText(refined)
      setOriginalSnapshot(refined)
      setHasUnsavedChange(false)
      abortRefineSession()
      if (Array.isArray(pendingForChapter) && pendingForChapter.length > 0) {
        setSaveMsg(`已用润色稿替换原文，请在右侧点击「重新检验」确认 ${pendingForChapter.length} 条意见是否已修复`)
        setTimeout(() => setSaveMsg(''), 3200)
      } else {
        setSaveMsg('已用润色稿替换原文')
        setTimeout(() => setSaveMsg(''), 2000)
      }
    } catch (e) {
      showAppError(e, '替换失败', { title: '润色稿未替换' })
    } finally {
      setSavingContent(false)
    }
  }

  const handleGenerate = async (startChap, endChap) => {
    if (refineRunning) return
    if (agentMaps.catalogLoaded) {
      const readiness = getAgentReadiness(
        buildEffectiveAgentMapFromStore(agentMaps),
        'WriterAgent',
        agentMaps.validModelIds,
      )
      if (!readiness.ready) {
        const message = readiness.reason === 'invalid'
          ? `正文写作 Agent 调用未启动：绑定模型当前不可用（绑定模型 ID：${readiness.modelId}）。请在顶部「AI 配置」中重新选择标记为「可用」的模型。`
          : '正文写作 Agent 调用未启动：全局 Agent 尚未绑定可用模型。请先在顶部「AI 配置」中选择模型。'
        showAppError(message, message, {
          id: 'chapter-generation-model-preflight',
          title: '正文生成未启动',
          actionLabel: '检查 AI 配置',
          onAction: openAiConfigModal,
        })
        return
      }
    }
    const chapters = []
    for (let c = startChap; c <= endChap; c += 1) chapters.push(c)
    const plotOk = await ensurePlotPlanBeforeGenerate(chapters)
    if (!plotOk) return
    stoppingRef.current = false
    interruptFinalizeRef.current = false
    ignoreGenerateEventsRef.current = false
    writerChapterTitleRef.current = ''
    setIsStopping(false)
    setIsInterruptFinalizing(false)
    setGenError('')
    setGenStage('')
    abortRefineSession()
    setAiChapterHint('')
    const range = { start: startChap, end: endChap }
    batchRangeRef.current = range
    setBatchRange(range)
    lastCompletedChapterRef.current = Math.max(0, startChap - 1)
    trackedChapterRef.current = null
    trackedWritePassRef.current = 0
    setTab('chapters')
    if (Number(selectedChapterRef.current) !== Number(startChap)) {
      chapterEditorDraftRef.current = ''
      setChapterContent('')
      setEditingText('')
      setChapterEditorSyncVersion((version) => version + 1)
    }
    selectedChapterRef.current = startChap
    setSelectedChapter(startChap)
    writerRawRef.current = ''
    writerChapterTitleRef.current = ''
    setLiveNodeStreams({})
    if (isWorkflowWriteMode) {
      setWorkflowRunSessionNonce((value) => value + 1)
      setWorkflowRunSummary(null)
      setWorkflowRunFocusNodeId('')
    }
    // 重写当前章时保留旧稿；切到新章时显示“正在生成正文”占位，
    // 不能继续展示上一章内容造成章节与正文错配。
    setHasUnsavedChange(false)
    try {
      await startGenerateChapters(name, startChap, endChap, workflowApiOpts())
      setRunning(true)
      setGenStage(
        startChap === endChap
          ? `正在生成第 ${startChap} 章…`
          : `批量生成中：第 ${startChap} / ${endChap} 章`,
      )
      restartPoll()
      await fetchLogs()
    } catch (err) {
      batchRangeRef.current = null
      setBatchRange(null)
      setGenStage('')
      setRunning(false)
      setGenError(formatApiErrorMessage(err, '启动生成失败'))
    }
  }

  const getLatestStateUpdatedChapter = useCallback(() => {
    const done = chapters.filter((c) => c.state_updated !== false)
    if (!done.length) return 0
    return Math.max(...done.map((c) => c.chapter_number))
  }, [chapters])

  const getNextChapterNumber = useCallback(() => {
    if (pendingChapter) return Number(pendingChapter)
    return Number(nextWritableChapter) || (getLatestStateUpdatedChapter() + 1) || 1
  }, [pendingChapter, nextWritableChapter, getLatestStateUpdatedChapter])

  /** 添加空白章：落在所有已规划章节之后（与正文工作流「下一章」区分） */
  const getAddBlankChapterNumber = useCallback(() => {
    const lastPlanned = getLastPlannedChapterNumber(blockOutlines)
    if (lastPlanned > 0) return lastPlanned + 1
    return getNextChapterNumber()
  }, [blockOutlines, getNextChapterNumber])

  /** 剧情规划默认聚焦章：生成中 > 当前选中 > 待后处理 > 下一章 */
  const getPlotPlanFocusChapter = useCallback(() => {
    if (running && trackedChapterRef.current) return Number(trackedChapterRef.current)
    if (selectedChapter) return Number(selectedChapter)
    if (pendingChapter) return Number(pendingChapter)
    return getNextChapterNumber()
  }, [running, selectedChapter, pendingChapter, getNextChapterNumber])

  const openPlotPlan = useCallback((volKey, blockIndex, focusChapter) => {
    let vk = String(volKey || '').trim()
    let bi = blockIndex
    const focusCh = Number(focusChapter) > 0
      ? Number(focusChapter)
      : getPlotPlanFocusChapter()
    const needAutoBlock = bi === undefined || bi === null
    const needAutoVol = !vk

    if (needAutoVol || needAutoBlock) {
      const target = resolvePlotPlanTargetForChapter(
        focusCh,
        volumeOutlines,
        worldState?.大纲?.卷结构,
        needAutoVol ? null : vk,
      )
      if (needAutoVol) vk = target.volKey
      if (needAutoBlock) bi = target.blockIndex
    }

    setPlanNavVolKey(vk || '')
    setPlanNavBlockIndex(bi != null ? Number(bi) : null)
    setPlanSelectedChapter(focusCh != null && focusCh >= 1 ? Number(focusCh) : null)
    setTab('volume_outline')
  }, [volumeOutlines, worldState, getPlotPlanFocusChapter])
  openPlotPlanRef.current = openPlotPlan

  const nextGenerateChapter = useMemo(() => {
    if (pendingChapter) return Number(pendingChapter)
    return Number(nextWritableChapter) || 1
  }, [pendingChapter, nextWritableChapter])

  const nextChapterNeedsPlotPlan = useMemo(
    () => getChaptersMissingPlotPlan([nextGenerateChapter]).includes(nextGenerateChapter),
    [getChaptersMissingPlotPlan, nextGenerateChapter],
  )

  const batchMissingPlotChapters = useMemo(() => {
    const target = parseInt(batchTarget, 10)
    if (!target || Number.isNaN(target) || target < nextGenerateChapter) return []
    const nums = []
    for (let c = nextGenerateChapter; c <= target; c += 1) nums.push(c)
    return getChaptersMissingPlotPlan(nums)
  }, [batchTarget, nextGenerateChapter, getChaptersMissingPlotPlan])

  const canStartNextGeneration = !pendingChapterNeedsFinalize
    && !running
    && !isChapterAgentBusy
    && !nextChapterNeedsPlotPlan

  /** 自动生成/定稿不再内嵌逻辑检验，仅 Agent 或「重新检验」按需触发 */
  const logicCheckEnabled = false

  const handleAddBlankChapter = async () => {
    if (running || isRefineBusy || isRefreshingStateMemory || isFinalizingChapter) return
    if (pendingChapterNeedsFinalize) {
      showAppWarning(`请先完成第${pendingChapter}章的检验与状态更新`)
      return
    }
    const num = getAddBlankChapterNumber()
    const existingRow = getChapterRow(num)
    if (existingRow && !chapterRowHasContent(existingRow) && !isChapterStateUpdated(num)) {
      setTab('chapters')
      await openChapter(num, { restoreRefine: false })
      setAiChapterHint('')
      setSaveMsg(`已打开第 ${num} 章空白章`)
      setTimeout(() => setSaveMsg(''), 2200)
      return
    }
    try {
      await createBlankChapter(name, num, resolveChapterTitle(num))
      await loadChapters()
      setTab('chapters')
      await openChapter(num, { restoreRefine: false })
      setAiChapterHint('')
      setSaveMsg(`已创建第 ${num} 章空白章`)
      setTimeout(() => setSaveMsg(''), 2200)
    } catch (e) {
      const detail = formatApiErrorMessage(e, '')
      const row = getChapterRow(num)
      if (String(detail).includes('已存在') && row && !chapterRowHasContent(row) && !isChapterStateUpdated(num)) {
        await loadChapters()
        setTab('chapters')
        await openChapter(num, { restoreRefine: false })
        setAiChapterHint('')
        setSaveMsg(`已打开第 ${num} 章空白章`)
        setTimeout(() => setSaveMsg(''), 2200)
        return
      }
      showAppError(String(detail || '添加空白章失败'), '添加空白章失败', { title: '空白章未添加' })
    }
  }

  const assertChapterWritable = (chapterNum) => {
    const row = getChapterRow(chapterNum)
    if (!isChapterStateUpdated(chapterNum) && !chapterHasPlotPlan(blockOutlines, chapterNum)) {
      throw new Error(`第${chapterNum}章尚未规划剧情，请先到「剧情规划」填写「本章剧情」后再生成正文`)
    }
    if (row?.is_blank_chapter && !isChapterStateUpdated(chapterNum)) return
    if (isChapterReadyToGenerate(chapterNum)) return
    if (row && row.state_updated !== false) {
      throw new Error('本章已完成状态更新，请使用「生成下一章」或点击章节列表上的 X 回退本章重新编写正文。')
    }
    if (row && chapterRowHasContent(row) && !isChapterStateUpdated(chapterNum)) {
      throw new Error(`第${chapterNum}章正文已生成，请先点击「执行检验和状态更新」完成本章，再写下一章`)
    }
    if (!row) {
      throw new Error(`请先完成（第${nextWritableChapter}章）`)
    }
    throw new Error('当前章节不可写作，请添加空白章或选择未完成的章节')
  }

  const ensureBlankChapterForWrite = async (chapterNum) => {
    if (getChapterRow(chapterNum)) return
    await createBlankChapter(name, chapterNum, resolveChapterTitle(chapterNum))
    await loadChapters()
    if (Number(selectedChapter) === Number(chapterNum)) {
      await openChapter(chapterNum, { restoreRefine: false })
    }
  }

  /** write_only 工作流将正文写入 finals；完成后刷新当前章内容 */
  const applyWriteOnlyChapterResult = async (chapterNum) => {
    flushPendingStreamText()
    const streamedBody = extractBodyFromWriterRaw(writerRawRef.current)
      || String(editingText || chapterContent || '').trim()
    await loadChapters()
    let persistedBody = ''
    try {
      const r = await getChapter(name, chapterNum)
      persistedBody = normalizeChapterBodyText(
        typeof r.data.content === 'string'
          ? r.data.content
          : String(r.data.content ?? ''),
      )
    } catch { /* 流式正文仍可作为网络失败时的兜底 */ }
    const content = pickGeneratedChapterContent(persistedBody, streamedBody)
    if (content) {
      generatedChapterRefreshRequestRef.current += 1
      chapterOpenRequestRef.current += 1
      selectedChapterRef.current = chapterNum
      setSelectedChapter(chapterNum)
      chapterEditorDraftRef.current = content
      setChapterContent(content)
      setEditingText(content)
      setOriginalSnapshot(content)
      setHasUnsavedChange(false)
      setChapterEditorSyncVersion((version) => version + 1)
    }
    setLogicReview(null)
    loadLogicReview(chapterNum)
  }

  const handleAiFillChapter = async (hintOverride) => {
    if (!selectedChapter || isRefineBusy) {
      throw new Error('当前无法写作')
    }
    if (running && !chapterWriteBusyRef.current && !sseChapterActiveRef.current && batchRangeRef.current) {
      throw new Error('当前无法写作')
    }
    beginChapterWriteSession()
    assertChapterWritable(selectedChapter)
    await ensureBlankChapterForWrite(selectedChapter)
    const plotOk = await ensurePlotPlanBeforeGenerate([selectedChapter])
    if (!plotOk) {
      endChapterWriteSession()
      return { cancelled: true }
    }
    const fillHint = hintOverride != null ? String(hintOverride) : aiChapterHint
    setGenError('')
    writerRawRef.current = ''
    writerChapterTitleRef.current = ''
    discardPendingStreamText()
    let streamError = ''
    try {
      const stop = sseWriteChapter(
        name,
        selectedChapter,
        fillHint,
        async (event) => {
          if (event?.type === 'progress') {
            const step = String(event?.step || '')
            if (step === 'write') setGenStage('AI 正在填充正文…')
            else if (step === 'volume_outline') setGenStage('正在生成卷纲…')
            else if (step === 'block_outline') setGenStage('正在生成块纲…')
            else setGenStage('AI 写作准备中…')
          }
          if (event?.type === 'delta' && event?.step === 'write') {
            const piece = String(event?.delta || '')
            if (piece) {
              writerRawRef.current = `${writerRawRef.current}${piece}`
              const title = extractChapterTitleFromWriterRaw(writerRawRef.current)
              if (title) writerChapterTitleRef.current = title
              const body = String(event?.body || '').trim()
                || extractBodyFromWriterRaw(writerRawRef.current)
              if (body) {
                pushStreamText(body)
                setHasUnsavedChange(true)
              }
            }
          }
          if (event?.type === 'error') {
            streamError = event?.message || 'AI 填充失败'
            setGenError(streamError)
          }
          if (event?.type === 'done') {
            await applyWriteOnlyChapterResult(selectedChapter)
          }
        },
        (err) => {
          streamError = err?.message || 'AI 填充失败'
          setGenError(streamError)
        },
        workflowApiOpts(),
      )
      await stop.promise
      if (streamError) throw new Error(streamError)
    } catch (e) {
      const msg = formatApiErrorMessage(e, '启动 AI 填充失败')
      setGenError(msg)
      throw new Error(msg)
    } finally {
      endChapterWriteSession()
      if (!isRecheckingLogicRef.current
        && !isRefreshingStateMemoryRef.current
        && !isFinalizingChapterRef.current) {
        setGenStage('')
      }
    }
  }

  const reloadAfterStateMemoryUpdate = async (chapterNumber) => {
    setSaveMsg('状态记忆已更新')
    setTimeout(() => setSaveMsg(''), 2200)
    await Promise.allSettled([
      loadChapters(),
      loadWorldState(),
      loadMemory(),
      fetchLogs(),
      loadContextPreview(),
    ])
    await loadLogicReview(chapterNumber)
  }

  const runRefreshStateMemoryCore = async (chapterNumber, snapshot, chapterNameSnapshot) => {
    if (isRefreshingStateMemoryRef.current) throw new Error('状态更新进行中，请稍候')
    isRefreshingStateMemoryRef.current = true
    setIsRefreshingStateMemory(true)
    setGenError('')
    fetchLogs().catch(() => {})
    try {
      if (hasUnsavedChange) {
        await saveChapter(name, chapterNumber, editingText || chapterContent)
        setChapterContent(editingText || chapterContent)
        setHasUnsavedChange(false)
      }
      await refreshChapterStateMemory(
        name,
        chapterNumber,
        snapshot,
        chapterNameSnapshot,
        workflowApiOpts(),
      )
      await reloadAfterStateMemoryUpdate(chapterNumber)
    } catch (e) {
      const msg = formatApiErrorMessage(e, '更新状态记忆失败')
      setGenError(msg)
      throw new Error(msg)
    } finally {
      isRefreshingStateMemoryRef.current = false
      setIsRefreshingStateMemory(false)
      fetchLogs().catch(() => {})
    }
  }

  const buildChapterSnapshot = () => {
    const snapshot = String(editingText || chapterContent || '').trim()
    const chapterNameSnapshot = String(
      writerChapterTitleRef.current
      || getChapterTitle(selectedChapter)
      || fallbackChapterTitleFromBody(snapshot)
      || ''
    ).trim()
    return { snapshot, chapterNameSnapshot }
  }

  const handleRefreshStateMemory = () => {
    if (
      !selectedChapter
      || running
      || isRefreshingStateMemoryRef.current
      || isFinalizingChapterRef.current
    ) return
    if (selectedChapter !== latestChapterNumber) {
      setGenError(`仅支持对最后一章（第${latestChapterNumber}章）更新状态记忆`)
      return
    }
    const { snapshot, chapterNameSnapshot } = buildChapterSnapshot()
    if (!snapshot) {
      setGenError('当前章节暂无正文，无法更新状态记忆')
      return
    }
    setGenError('')
    setRefreshStateMemoryConfirm({
      chapterNumber: selectedChapter,
      snapshot,
      chapterNameSnapshot,
    })
  }

  /** Agent 调度：准备正文快照（流式状态更新由 ChapterAgentChat 触发） */
  const prepareAgentStateUpdate = async () => {
    if (!selectedChapter || isRefreshingStateMemory || isFinalizingChapter) {
      throw new Error('当前无法更新状态记忆')
    }
    if (sseChapterActiveRef.current || chapterWriteBusyRef.current) {
      throw new Error('正文写作进行中，请稍候')
    }
    if (running && batchRangeRef.current) {
      throw new Error('批量生成进行中，请稍候')
    }
    if (selectedChapter !== latestChapterNumber) {
      throw new Error(`仅支持对最后一章（第${latestChapterNumber}章）更新状态记忆`)
    }
    if (hasUnsavedChange) {
      await saveChapter(name, selectedChapter, editingText || chapterContent)
      setChapterContent(editingText || chapterContent)
      setHasUnsavedChange(false)
    }
    const { snapshot, chapterNameSnapshot } = buildChapterSnapshot()
    if (!snapshot) throw new Error('当前章节暂无正文，无法更新状态记忆')
    isRefreshingStateMemoryRef.current = true
    setIsRefreshingStateMemory(true)
    setGenError('')
    setGenStage('正在更新状态记忆…')
    fetchLogs().catch(() => {})
    return { content: snapshot, chapter_name: chapterNameSnapshot }
  }

  const finishAgentStateUpdate = async () => {
    try {
      await reloadAfterStateMemoryUpdate(selectedChapter)
    } finally {
      isRefreshingStateMemoryRef.current = false
      setIsRefreshingStateMemory(false)
      setGenStage('')
      fetchLogs().catch(() => {})
    }
  }

  const failAgentStateUpdate = async (e) => {
    const msg = formatApiErrorMessage(e, '更新状态记忆失败')
    setGenError(msg)
    isRefreshingStateMemoryRef.current = false
    setIsRefreshingStateMemory(false)
    setGenStage('')
    fetchLogs().catch(() => {})
  }

  /** 状态追踪页：将 trace_suggestions 落盘到指定章追踪记录 */
  const handleAgentTracePatch = async (params) => {
    const chapterNumber = Number(params?.chapter_num || traceFilterChapter)
    const suggestions = Array.isArray(params?.trace_suggestions) ? params.trace_suggestions : []
    if (!chapterNumber || chapterNumber < 1) {
      throw new Error('请先在左侧选择要补录的章节')
    }
    if (!suggestions.length) {
      throw new Error('缺少补录项')
    }
    setGenError('')
    try {
      const r = await applyTracePatch(name, {
        chapter_num: chapterNumber,
        trace_suggestions: suggestions,
        user_hint: String(params?.user_hint || '').trim(),
      })
      const traceRes = await getStateTraces(name)
      setStateTraces(traceRes.data?.traces || [])
      return r?.data || {}
    } catch (e) {
      const msg = formatApiErrorMessage(e, '追踪补录失败')
      setGenError(msg)
      throw new Error(msg)
    }
  }

  /** Agent 已确认后直接执行，不再弹二次确认框（非流式入口保留给其它调用方） */
  const handleAgentStateUpdate = async () => {
    const prep = await prepareAgentStateUpdate()
    try {
      await refreshChapterStateMemory(
        name,
        selectedChapter,
        prep.content,
        prep.chapter_name,
        workflowApiOpts(),
      )
      await reloadAfterStateMemoryUpdate(selectedChapter)
    } catch (e) {
      await failAgentStateUpdate(e)
      throw e
    } finally {
      isRefreshingStateMemoryRef.current = false
      setIsRefreshingStateMemory(false)
      setGenStage('')
      fetchLogs().catch(() => {})
    }
  }

  /** 状态追踪页：按焦点章准备正文（流式状态更新） */
  const prepareTraceChapterStateUpdate = async () => {
    const chapterNumber = traceFilterChapter
    if (!chapterNumber) throw new Error('请先在左侧选择章节')
    if (chapterNumber !== latestChapterNumber) {
      throw new Error(`仅支持对最后一章（第${latestChapterNumber}章）更新状态记忆`)
    }
    const cr = await getChapter(name, chapterNumber)
    const content = String(cr?.data?.content || '').trim()
    if (!content) throw new Error('当前章节暂无正文，无法更新状态记忆')
    const chapter_name = String(cr?.data?.chapter_name || getChapterTitle(chapterNumber) || '').trim()
    isRefreshingStateMemoryRef.current = true
    setIsRefreshingStateMemory(true)
    setGenError('')
    setGenStage('正在更新状态记忆…')
    fetchLogs().catch(() => {})
    return { content, chapter_name }
  }

  /** 状态追踪页：按焦点章准备正文（流式追踪审阅） */
  const prepareTraceChapterReview = async (chapterNumber) => {
    const chapterNum = Number(chapterNumber || traceFilterChapter)
    const gate = resolveStateTraceChapterGate(chapterNum, writtenChapterNumbers, tracedChapterSet)
    if (!gate.ready) throw new Error(gate.reason)
    const cr = await getChapter(name, chapterNum)
    const content = String(cr?.data?.content || '').trim()
    if (!content) throw new Error('当前章节暂无正文，无法审阅状态追踪')
    const chapter_name = String(cr?.data?.chapter_name || getChapterTitle(chapterNum) || '').trim()
    return { content, chapter_name }
  }

  const finishScopedStateUpdate = async (_result, chapterNumber) => {
    const ch = Number(chapterNumber || traceFilterChapter || selectedChapter || latestChapterNumber)
    try {
      await reloadAfterStateMemoryUpdate(ch)
      if (tab === 'state_traces') {
        const traceRes = await getStateTraces(name)
        setStateTraces(traceRes.data?.traces || [])
      }
    } finally {
      isRefreshingStateMemoryRef.current = false
      setIsRefreshingStateMemory(false)
      setGenStage('')
      fetchLogs().catch(() => {})
    }
  }

  /** 记忆页：按最新章准备正文（流式状态更新） */
  const prepareMemoryStateUpdate = async () => {
    const chapterNumber = latestChapterNumber
    if (!chapterNumber) throw new Error('暂无已写章节，无法刷新状态')
    const cr = await getChapter(name, chapterNumber)
    const content = String(cr?.data?.content || '').trim()
    if (!content) throw new Error('最新章暂无正文，无法更新状态记忆')
    const chapter_name = String(cr?.data?.chapter_name || getChapterTitle(chapterNumber) || '').trim()
    isRefreshingStateMemoryRef.current = true
    setIsRefreshingStateMemory(true)
    setGenError('')
    setGenStage('正在更新状态记忆…')
    fetchLogs().catch(() => {})
    return { content, chapter_name }
  }

  /** 记忆页：实体字段补全落盘
   *
   * 重要：以「界面选中的实体」为权威来源。Agent 在长对话里可能延用前一轮的 entity_id（已观察到的串号 bug），
   * 一律以 selectedEntity 为准。若 Agent 给的 entity_id 与界面选中不一致，抛错让用户重新选定。
   */
  const handleAgentEntityPatch = async (params) => {
    const uiEntityId = String(selectedEntity || '').trim()
    const agentEntityId = String(params?.entity_id || '').trim()
    if (!uiEntityId) throw new Error('请先在中间栏选择要补全的实体')
    if (agentEntityId && agentEntityId !== uiEntityId) {
      throw new Error(
        `Agent 给出的 entity_id（${agentEntityId}）与当前界面选中的实体（${uiEntityId}`
        + `${entityCard?.name ? ` · ${entityCard.name}` : ''}）不一致，已中止落盘。`
        + '请确认要补全的实体，或重新让 Agent 针对当前实体生成补全建议。',
      )
    }
    const entityFields = params?.entity_fields && typeof params.entity_fields === 'object'
      ? params.entity_fields
      : {}
    if (!Object.keys(entityFields).length) throw new Error('缺少 entity_fields')
    try {
      const r = await applyEntityPatch(name, {
        entity_id: uiEntityId,
        entity_type: params?.entity_type || memEntityType || 'characters',
        entity_fields: entityFields,
        user_hint: String(params?.user_hint || '').trim(),
      })
      const card = r?.data?.entity_card
      if (card && selectedEntity === uiEntityId) setEntityCard(card)
      await loadMemory()
      return r?.data || {}
    } catch (e) {
      const msg = formatApiErrorMessage(e, '实体补全失败')
      throw new Error(msg)
    }
  }

  /** 工作台系统动作完成后刷新展示 */
  const handleScopedDataRefresh = async (kind, payload = {}) => {
    if (kind === 'trace_patch' || kind === 'state_update') {
      try {
        const traceRes = await getStateTraces(name)
        setStateTraces(traceRes.data?.traces || [])
      } catch { /* noop */ }
    }
    if (kind === 'entity_patch') {
      await loadMemory()
      const eid = String(payload?.entityId || selectedEntity || '').trim()
      if (eid) {
        try {
          const r = await getEntityCard(name, eid)
          setEntityCard(r.data)
        } catch { /* noop */ }
      }
    }
  }

  const executeRefreshStateMemory = async () => {
    const payload = refreshStateMemoryConfirm
    if (!payload || isRefreshingStateMemoryRef.current) return
    const { chapterNumber, snapshot, chapterNameSnapshot } = payload
    setRefreshStateMemoryConfirm(null)
    await runRefreshStateMemoryCore(chapterNumber, snapshot, chapterNameSnapshot)
  }

  /** Agent 调度：准备正文快照（流式检验由 ChapterAgentChat 触发） */
  const prepareAgentLogicCheck = async () => {
    if (!selectedChapter || refineRunning || isRecheckingLogic || isStateUpdateBusy) {
      throw new Error('当前无法执行逻辑检验')
    }
    if (sseChapterActiveRef.current || chapterWriteBusyRef.current) {
      throw new Error('正文写作进行中，请稍候')
    }
    if (running && batchRangeRef.current) {
      throw new Error('批量生成进行中，请稍候')
    }
    if (selectedChapter !== latestChapterNumber) {
      throw new Error(`逻辑检验仅支持最后一章（第${latestChapterNumber}章）`)
    }
    if (hasUnsavedChange) {
      await saveChapter(name, selectedChapter, editingText || chapterContent)
      setChapterContent(editingText || chapterContent)
      setHasUnsavedChange(false)
    }
    const { snapshot, chapterNameSnapshot } = buildChapterSnapshot()
    if (!snapshot) throw new Error('当前章节暂无正文，无法检验')
    isRecheckingLogicRef.current = true
    setIsRecheckingLogic(true)
    setGenError('')
    setGenStage('正在逻辑检验…')
    fetchLogs().catch(() => {})
    return { content: snapshot, chapter_name: chapterNameSnapshot }
  }

  const finishAgentLogicCheck = async (review) => {
    if (review && typeof review === 'object') {
      setLogicReview(review)
    } else {
      await loadLogicReview(selectedChapter)
    }
    isRecheckingLogicRef.current = false
    setIsRecheckingLogic(false)
    setGenStage('')
    fetchLogs().catch(() => {})
  }

  const failAgentLogicCheck = async (e) => {
    const msg = formatApiErrorMessage(e, '逻辑检验失败')
    setGenError(msg)
    isRecheckingLogicRef.current = false
    setIsRecheckingLogic(false)
    setGenStage('')
    fetchLogs().catch(() => {})
  }

  const handleFinalizeChapter = async () => {
    if (!selectedChapter || running || isFinalizingChapterRef.current) return
    const snapshot = String(editingText || chapterContent || '').trim()
    const chapterNameSnapshot = String(
      writerChapterTitleRef.current
      || getChapterTitle(selectedChapter)
      || fallbackChapterTitleFromBody(snapshot)
      || ''
    ).trim()
    if (!snapshot) {
      showAppWarning('请先输入或生成章节正文')
      return
    }
    isFinalizingChapterRef.current = true
    setIsFinalizingChapter(true)
    setGenError('')
    setGenStage(logicCheckEnabled ? '正在检验并更新状态…' : '正在更新世界状态…')
    fetchLogs().catch(() => {})
    try {
      if (hasUnsavedChange) {
        await saveChapter(name, selectedChapter, snapshot)
        setChapterContent(snapshot)
        setHasUnsavedChange(false)
      }
      const rr = await finalizeChapter(name, selectedChapter, snapshot, chapterNameSnapshot, workflowApiOpts())
      const verdict = rr?.data?.verdict
      const issueCount = Number(rr?.data?.issue_count || 0)
      const msg = logicCheckEnabled && verdict && verdict !== 'skipped'
        ? `已完成（${verdict}${issueCount > 0 ? `，${issueCount}项问题` : ''}）`
        : '状态更新已完成'
      setSaveMsg(msg)
      setTimeout(() => setSaveMsg(''), 2200)
      await Promise.allSettled([
        loadChapters(),
        loadWorldState(),
        loadMemory(),
        fetchLogs(),
        loadContextPreview(),
      ])
      await openChapter(selectedChapter, { restoreRefine: true })
      await loadLogicReview(selectedChapter)
    } catch (e) {
      showAppError(e, '后处理失败', { title: '章节后处理未完成' })
    } finally {
      isFinalizingChapterRef.current = false
      setIsFinalizingChapter(false)
      setGenStage('')
      fetchLogs().catch(() => {})
    }
  }

  const handleGenerateNext = () => {
    if (!canStartNextGeneration) {
      if (nextChapterNeedsPlotPlan) {
        openPlotPlan(null, null, nextGenerateChapter)
        return
      }
      if (pendingChapterNeedsFinalize) {
        showAppWarning(`请先完成第${pendingChapter}章的检验与状态更新`)
      }
      return
    }
    const next = getNextChapterNumber()
    handleGenerate(next, next)
  }

  const handleDeleteChapter = async (chapterNum) => {
    if (running) return
    const latest = latestChapterNumber
    const minAllowed = Math.max(1, latest - 4)
    if (chapterNum < minAllowed) {
      await showAlert({
        title: '无法删除',
        message: `仅支持回退最近 5 章（第 ${minAllowed} 章至第 ${latest} 章）。`,
      })
      return
    }
    const rollbackTo = Math.max(0, chapterNum - 1)
    const ok = await requestConfirm({
      title: '回退并删除章节',
      message: rollbackTo <= 0
        ? `将回滚到第 1 章之前：删除第 ${chapterNum} 章及其后续章节的正文，并把实体/状态重置为仅保留大纲的初始状态。\n\n已填写的剧情规划（第 1 章及以后）会保留。是否继续？`
        : `将回滚到第 ${rollbackTo} 章：删除第 ${chapterNum} 章及其后续章节的正文，并把实体/状态恢复到第 ${rollbackTo} 章结束时。\n\n第 ${rollbackTo} 章及之后已填写的剧情规划会保留。是否继续？`,
      confirmLabel: '确认回退',
      danger: true,
    })
    if (!ok) return
    try {
      await deleteChapter(name, chapterNum)
      if (selectedChapter && selectedChapter >= chapterNum) {
        setSelectedChapter(null)
        setChapterContent('')
        setEditingText('')
      }
      await Promise.all([loadChapters(), loadWorldState(), loadMemory(), fetchLogs(), loadContextPreview()])
    } catch (e) {
      showAppError(e, '删除失败', { title: '章节未删除' })
    }
  }
  const handleGenerateBatch = () => {
    if (batchMissingPlotChapters.length > 0) {
      openPlotPlan(null, null, batchMissingPlotChapters[0])
      return
    }
    if (!canStartNextGeneration) {
      if (pendingChapterNeedsFinalize) showAppWarning(`请先完成第${pendingChapter}章的检验与状态更新`)
      return
    }
    const target = parseInt(batchTarget)
    const start = getNextChapterNumber()
    if (!target || isNaN(target) || target < start) return
    handleGenerate(start, target)
  }

  const handleStopGeneration = async () => {
    if (!running || stoppingRef.current) return
    interruptFinalizeRef.current = false
    writerChapterTitleRef.current = ''
    const label = batchRangeRef.current
      ? batchRangeRef.current.start === batchRangeRef.current.end
        ? `确定停止第 ${batchRangeRef.current.start} 章生成？\n将立即中止当前章，删除本章未完成内容，并回退到上一章结束时的状态。`
        : `确定停止批量生成（第 ${batchRangeRef.current.start}–${batchRangeRef.current.end} 章）？\n将立即中止当前章，删除本章未完成内容，并回退到上一章结束时的状态。`
      : '确定停止当前章节生成？\n将删除本章未完成内容，并回退到上一章结束时的状态。'
    const ok = await requestConfirm({
      title: '停止生成',
      message: label,
      confirmLabel: '确认停止',
      cancelLabel: '继续生成',
      danger: true,
    })
    if (!ok) return
    // 立刻切断前端对流式正文的接收，不再等当前 token 刷完
    stoppingRef.current = true
    ignoreGenerateEventsRef.current = true
    setIsStopping(true)
    setGenStage('正在停止并回退本章…')
    setGenError('')
    discardPendingStreamText()
    setChapterContent('')
    setEditingText('')
    writerRawRef.current = ''
    const prevDone = getLatestStateUpdatedChapter()
    if (prevDone > 0) {
      openChapter(prevDone).catch(() => {})
    }
    try {
      await cancelGeneration(name)
      let waited = 0
      while (waited < 180000) {
        try {
          const r = await getNovelLogs(name)
          setLogs(r.data.logs)
          logTotalLinesRef.current = Number(r.data.total_lines ?? r.data.logs?.length ?? 0)
          const stillRunning = !!r.data.running
          if (!stillRunning) {
            setRunning(false)
            break
          }
          // 停止过程中只更新阶段文案，不写回流式正文
          const stage = r.data?.generation?.stage_message
          if (stage) setGenStage(stage)
        } catch { /* ignore */ }
        await new Promise((resolve) => setTimeout(resolve, 400))
        waited += 400
      }
      const chData = await loadChapters()
      const latestFinalNum = Number(chData?.latest_state_updated) || 0
      writerRawRef.current = ''
      if (latestFinalNum > 0) {
        await openChapter(latestFinalNum)
      } else {
        setSelectedChapter(null)
        setChapterContent('')
        setEditingText('')
      }
      trackedChapterRef.current = null
      trackedWritePassRef.current = 0
      ignoreGenerateEventsRef.current = false
      setRunning(false)
      stoppingRef.current = false
      setIsStopping(false)
      setGenStage('')
      await Promise.all([loadWorldState(), loadMemory(), fetchLogs()])
    } catch (e) {
      stoppingRef.current = false
      ignoreGenerateEventsRef.current = false
      setIsStopping(false)
      setGenStage('')
      await showAlert({
        title: '停止失败',
        message: formatApiErrorMessage(e, '停止失败'),
      })
    }
  }

  const handleStopWorkflowRun = async () => {
    if (!isWorkflowWriteMode || !running || workflowRunActionBusy) return
    const chapterNum = Number(trackedChapterRef.current || selectedChapter || 0) || null
    const ok = await requestConfirm({
      title: '停止正文工作流',
      message: (
        `${chapterNum ? `第 ${chapterNum} 章` : '当前章节'}将停止在正在执行的节点。\n`
        + '已完成节点和输出会保存在 workspace；继续时从当前节点重新执行，不会重跑已完成的上游节点。'
      ),
      confirmLabel: '停止并保留进度',
      cancelLabel: '继续生成',
      danger: false,
    })
    if (!ok) return
    setWorkflowRunActionBusy(true)
    setGenError('')
    setGenStage('正在停止正文工作流并保存断点…')
    try {
      // 仅工作流宠物面板使用“保留断点”；传统协作的停止按钮仍调用原回退逻辑。
      await cancelGeneration(name, { skipRollback: true, runKind: 'live' })
      let waited = 0
      while (waited < 180000) {
        const response = await getNovelLogs(name).catch(() => null)
        if (response?.data) {
          setLogs(response.data.logs || [])
          logTotalLinesRef.current = Number(
            response.data.total_lines ?? response.data.logs?.length ?? 0,
          )
          if (!response.data.running) break
        }
        await new Promise((resolve) => setTimeout(resolve, 500))
        waited += 500
      }
      setRunning(false)
      batchRangeRef.current = null
      setBatchRange(null)
      const savedRun = await refreshWorkflowResumeRun()
      setWorkflowRunSummary({
        chapter: chapterNum,
        status: 'cancelled',
        title: chapterNum ? `第 ${chapterNum} 章已停止` : '正文工作流已停止',
        detail: savedRun?.resumable
          ? '断点已保存，可在宠物面板中从当前节点继续'
          : '运行已停止；当前节点没有可安全复用的断点',
      })
      setGenStage(savedRun?.resumable ? '已停止并保存断点' : '已停止')
    } catch (error) {
      setGenError(formatApiErrorMessage(error, '停止正文工作流失败'))
      setGenStage('')
    } finally {
      setWorkflowRunActionBusy(false)
    }
  }

  const handleResumeWorkflowRun = async () => {
    if (!isWorkflowWriteMode || running || workflowRunActionBusy) return
    const resumable = workflowResumeRun || await refreshWorkflowResumeRun()
    if (!resumable?.run_id) return
    setWorkflowRunActionBusy(true)
    setWorkflowRunSessionNonce((value) => value + 1)
    setWorkflowRunSummary(null)
    setLiveNodeStreams({})
    setGenError('')
    setGenStage('正在从保存的节点继续正文工作流…')
    try {
      const response = await startResumeWorkflowRun(resumable.run_id)
      const chapterNum = Number(response.data?.chapter_number || resumable.chapter_number || 0) || null
      if (chapterNum) {
        const range = { start: chapterNum, end: chapterNum }
        batchRangeRef.current = range
        setBatchRange(range)
        selectedChapterRef.current = chapterNum
        setSelectedChapter(chapterNum)
        trackedChapterRef.current = chapterNum
      }
      setWorkflowResumeRun(null)
      setRunning(true)
      setWorkflowRunPanelOpen(true)
      setWorkflowRunSummary({
        chapter: chapterNum,
        status: 'running',
        title: chapterNum ? `第 ${chapterNum} 章继续生成中` : '正文工作流继续运行中',
        detail: `从节点 ${response.data?.resume_node_id || resumable.resume_node_id || '断点'} 继续`,
      })
      restartPoll()
      await fetchLogs()
    } catch (error) {
      setGenError(formatApiErrorMessage(error, '断点续跑失败'))
      setGenStage('')
      await refreshWorkflowResumeRun()
    } finally {
      setWorkflowRunActionBusy(false)
    }
  }

  const handleInterruptAndFinalize = async () => {
    if (!running || stoppingRef.current || batchRangeRef.current) return
    const chapterNum = selectedChapter || trackedChapterRef.current
    const snapshot = String(editingText || chapterContent || '')
    const chapterNameSnapshot = String(
      writerChapterTitleRef.current
      || getChapterTitle(chapterNum)
      || fallbackChapterTitleFromBody(snapshot)
      || ''
    ).trim()
    if (!chapterNum || !snapshot.trim()) {
      showAppWarning('当前章节暂无可用正文，无法打断并继续后处理')
      return
    }

    ignoreGenerateEventsRef.current = true
    interruptFinalizeRef.current = true
    stoppingRef.current = true
    setIsStopping(true)
    setIsInterruptFinalizing(true)
    setGenError('')
    setGenStage('正在打断正文并执行后续检查与状态更新…')
    try {
      await cancelGeneration(name, { skipRollback: true })
      let waited = 0
      while (waited < 180000) {
        try {
          const r = await getNovelLogs(name)
          setLogs(r.data.logs)
          logTotalLinesRef.current = Number(r.data.total_lines ?? r.data.logs?.length ?? 0)
          const stillRunning = !!r.data.running
          setRunning(stillRunning)
          if (!stillRunning) break
        } catch { /* ignore */ }
        await new Promise((resolve) => setTimeout(resolve, 600))
        waited += 600
      }

      const rr = await finalizeInterruptedChapter(name, chapterNum, snapshot, chapterNameSnapshot, workflowApiOpts())
      const verdict = rr?.data?.verdict
      const issueCount = Number(rr?.data?.issue_count || 0)
      const msg = verdict && verdict !== 'skipped'
        ? `已打断并完成后处理（${verdict}${issueCount > 0 ? `，${issueCount}项问题` : ''}）`
        : '已打断并完成后处理'
      setSaveMsg(msg)
      setTimeout(() => setSaveMsg(''), 2200)

      setRunning(false)
      setGenStage('正在同步章节列表...')
      // 本地先把当前章补进列表，避免接口偶发延迟导致左栏不刷新
      setChapters((prev) => {
        const arr = Array.isArray(prev) ? [...prev] : []
        const idx = arr.findIndex((c) => Number(c?.chapter_number) === Number(chapterNum))
        const row = {
          chapter_number: Number(chapterNum),
          title: `第${chapterNum}章`,
          size: Math.max(1, String(snapshot || '').length),
          has_final: true,
          state_updated: true,
        }
        if (idx >= 0) arr[idx] = { ...arr[idx], ...row }
        else arr.push(row)
        arr.sort((a, b) => Number(a.chapter_number || 0) - Number(b.chapter_number || 0))
        return arr
      })
      await loadChapters()
      await Promise.all([loadWorldState(), loadMemory(), fetchLogs(), loadContextPreview()])
      await openChapter(chapterNum, { restoreRefine: true })
      await loadLogicReview(chapterNum)
      setGenStage('')
    } catch (e) {
      setGenError(formatApiErrorMessage(e, '打断后处理失败'))
      setGenStage('')
    } finally {
      stoppingRef.current = false
      interruptFinalizeRef.current = false
      ignoreGenerateEventsRef.current = false
      setIsStopping(false)
      setIsInterruptFinalizing(false)
      writerRawRef.current = ''
      writerChapterTitleRef.current = ''
    }
  }

  // 派生数据
  const outline = useMemo(
    () => normalizeNovelOutline(worldState?.大纲, { novelName: name }),
    [worldState?.大纲, name],
  )
  const info = outline.小说信息 || {}
  const targetChapters = info.总章节数 || novel.config?.chapters || 0
  const totalWords = chapters.reduce((s, c) => s + (c.size || 0), 0)
  const completedChapterCount = chapters.filter((chapter) => chapter.state_updated === true).length
  const progress = targetChapters > 0
    ? Math.min(100, Math.round(completedChapterCount / targetChapters * 100))
    : 0
  const currentChapterWordCount = useMemo(
    () => countChapterChars(editingText || chapterContent || ''),
    [editingText, chapterContent],
  )

  const _chapOutline = selectedChapter
    ? worldState?.细纲?.find(o => o[`第${selectedChapter}章`])?.[`第${selectedChapter}章`]
    : null

  const getChapterTitle = (num) => resolveChapterTitle(num)

  /** 润色流式输出在右侧 Agent 对话区展示 */
  const _showRefineSplit = false
  const _showPromptPanel = false
  /** 润色与生成正文互斥（任一方进行中则禁用另一方按钮） */
  const isRefineBusy = refineRunning
  const isWriteGenerateBusy = running || chapterWriteBusy || isInterruptFinalizing
  /** 顶部按钮：逻辑/状态更新优先于「生成中」文案，避免 running 与 agent 态叠加时显示错误 */
  const isGenerateBusy = isWriteGenerateBusy && !isLogicRecheckBusy && !isStateUpdateBusy
  const isGenControlsDisabled = (
    isWriteGenerateBusy
    || isRefineBusy
    || isChapterAgentBusy
    || chapterWriteModeSaving
  )
  const isLogsActivity = isWriteGenerateBusy || isChapterAgentBusy
  const canInterruptCurrentWrite =
    (running || chapterWriteBusy)
    && !batchRangeRef.current
    && !isStopping
    && !!selectedChapter
    && !!String(editingText || chapterContent || '').trim()

  // 按名字去重（active > cooling > cold > resolved），供列表和数字统计共用
  const dedupedEntities = useMemo(() => {
    const LC_PRIORITY = { active: 3, cooling: 2, cold: 1, resolved: 0 }
    const byName = {}
    for (const [id, info] of Object.entries(entityIndex[memEntityType] || {})) {
      const lc = info.lifecycle_status || 'active'
      const prev = byName[info.name]
      if (!prev || (LC_PRIORITY[lc] ?? 0) > (LC_PRIORITY[prev[1].lifecycle_status || 'active'] ?? 0)) {
        byName[info.name] = [id, info]
      }
    }
    return Object.values(byName)
  }, [entityIndex, memEntityType])

  const filteredEntities = useMemo(() => dedupedEntities.filter(([, info]) => {
    const lc = info.lifecycle_status || 'active'
    if (lcFilter !== 'all' && lc !== lcFilter) return false
    return true
  }), [dedupedEntities, lcFilter])

  const sortedEntities = useMemo(() => {
    const LC_ORDER = { active: 0, cooling: 1, cold: 2, resolved: 3 }
    const IMP_ORDER = { core: 0, major: 1, minor: 2 }
    return [...filteredEntities].sort((a, b) => {
      const ia = a[1] || {}
      const ib = b[1] || {}
      const lca = ia.lifecycle_status || 'active'
      const lcb = ib.lifecycle_status || 'active'
      const la = LC_ORDER[lca] ?? 99
      const lb = LC_ORDER[lcb] ?? 99
      if (la !== lb) return la - lb
      const pa = IMP_ORDER[ia.importance || 'minor'] ?? 99
      const pb = IMP_ORDER[ib.importance || 'minor'] ?? 99
      if (pa !== pb) return pa - pb
      const ca = Number(ia.last_chapter ?? -1)
      const cb = Number(ib.last_chapter ?? -1)
      if (ca !== cb) return cb - ca
      return String(ia.name || '').localeCompare(String(ib.name || ''), 'zh-Hans-CN')
    })
  }, [filteredEntities])

  return (
    <div className={`novel-detail${embedded ? ' novel-detail--embedded' : ''}${WORKBENCH_TABS.has(tab) ? ' novel-detail--workbench' : ' novel-detail--page-scroll'}${TOOLBAR_ALIGNED_TABS.has(tab) ? ' novel-detail--toolbar-aligned' : ''}`}>
      <RefineConfirmModal
        open={!!confirmDialog}
        title={confirmDialog?.title ?? ''}
        message={confirmDialog?.message ?? ''}
        confirmLabel={confirmDialog?.confirmLabel ?? '确定'}
        cancelLabel={confirmDialog?.cancelLabel ?? '取消'}
        danger={!!confirmDialog?.danger}
        onConfirm={() => closeConfirmDialog(true)}
        onClose={() => closeConfirmDialog(false)}
      />
      <RefineAlertModal
        open={!!alertDialog}
        title={alertDialog?.title ?? '提示'}
        message={alertDialog?.message ?? ''}
        confirmLabel={alertDialog?.confirmLabel ?? '知道了'}
        onClose={closeAlertDialog}
      />
      <ChapterExportModal
        open={chapterExportOpen}
        onClose={() => setChapterExportOpen(false)}
        novelName={name}
        displayName={displayName}
        chapters={chapters}
      />
      {refreshStateMemoryConfirm && (
        <div
          className="agent-config-alert-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="refresh-state-memory-title"
          onClick={() => setRefreshStateMemoryConfirm(null)}
        >
          <div
            className="agent-config-alert-dialog"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="refresh-state-memory-title" className="agent-config-alert-title">
              更新状态记忆
            </h3>
            <p className="agent-config-alert-desc">
              将根据第{refreshStateMemoryConfirm.chapterNumber}章当前正文重新执行「状态更新 Agent」，同步世界状态与记忆。
              {hasUnsavedChange ? ' 检测到未保存修改，确认后将先保存正文再更新。' : ' 若本章在润色/手改后有较大变动，建议先保存正文再执行。'}
            </p>
            <div className="agent-config-alert-actions">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setRefreshStateMemoryConfirm(null)}
                disabled={isRefreshingStateMemory}
              >
                取消
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={executeRefreshStateMemory}
                disabled={isRefreshingStateMemory}
              >
                {isRefreshingStateMemory ? '更新中…' : '确认更新'}
              </button>
            </div>
          </div>
        </div>
      )}
      {agentConfigAlert && (
        <div
          className="agent-config-alert-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="agent-config-alert-title"
        >
          <div
            className="agent-config-alert-dialog agent-config-alert-dialog--wide"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="agent-config-alert-title" className="agent-config-alert-title">
              {agentConfigAlert.kind === 'continue' ? '查看续写 AI 配置' : 'Agent 模型配置'}
            </h3>
            <p className="agent-config-alert-desc">
              {agentConfigAlert.kind === 'continue'
                ? `《${displayName}》的续写准备与创作阶段统一使用顶部「AI 配置」中的全局 Agent。`
                : `《${name}》统一使用顶部「AI 配置」中的全局 Agent（有效 ${agentConfigAlert.summary?.valid ?? 0}/${agentConfigAlert.summary?.total ?? 1}）。如模型未配置或失效，请前往顶部「AI 配置」修改。`}
            </p>
            <div className="agent-config-alert-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={openBookAgentConfigTab}
              >
                查看当前 AI 配置
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setAgentConfigAlert(null)}
              >
                稍后配置
              </button>
            </div>
          </div>
        </div>
      )}
      {aiConfigModalOpen && (
        <div
          className="agent-config-alert-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="quick-ai-config-title"
          onClick={() => !aiConfigSaving && setAiConfigModalOpen(false)}
        >
          <div
            className="agent-config-alert-dialog"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="quick-ai-config-title" className="agent-config-alert-title">AI 配置</h3>
            <p className="agent-config-alert-desc">
              所有书籍共用同一份全局 Agent 模型，在此修改会同步到各处。工作流节点仍可在节点内单独覆盖。
            </p>
            {aiConfigLoading ? (
              <p className="empty-hint">加载 AI 配置…</p>
            ) : (
              <div className="agent-config-view-body">
                <div className="agent-config-row">
                  <span className="agent-config-row-label">全局 Agent</span>
                  <ModelPickerField
                    id="quick-global-agent-model"
                    value={aiConfigModelDraft}
                    onChange={setAiConfigModelDraft}
                    gatewayInfo={aiConfigGatewayInfo}
                    clearable
                    placeholder="选择模型…"
                    title="选择全局 Agent 模型"
                  />
                  <span className="agent-config-row-hint">
                    保存后会作为写作、规划、续写、润色等默认模型。
                  </span>
                </div>
              </div>
            )}
            {aiConfigMsg ? (
              <p className={`continue-panel-msg${aiConfigMsg.includes('失败') ? ' is-error' : ''}`}>{aiConfigMsg}</p>
            ) : null}
            <div className="agent-config-alert-actions">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setAiConfigModalOpen(false)}
                disabled={aiConfigSaving}
              >
                取消
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={saveAiConfigModal}
                disabled={aiConfigSaving || aiConfigLoading}
              >
                {aiConfigSaving ? '保存中…' : '保存配置'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* ── 顶部标题 + 生成控件 ── */}
      <div className={`detail-header${embedded ? ' detail-header--embedded' : ''}`}>
        {!embedded && (
        <div className="detail-header-title" title={displayName}>
          <h2>{displayName}</h2>
          <div className="detail-meta-row">
            <span className="detail-meta">{info.类型 || novel.config?.type}</span>
            {info.主题 && <><span className="detail-meta-sep">·</span><span className="detail-meta" title={info.主题}>{info.主题}</span></>}
            {totalWords > 0 && <><span className="detail-meta-sep">·</span><span className="detail-meta">约 {Math.round(totalWords / 1024)} KB</span></>}
            {targetChapters > 0 && <><span className="detail-meta-sep">·</span><span className="detail-meta">{completedChapterCount} / {targetChapters} 章已完成</span></>}
          </div>
        </div>
        )}
        <div className={`gen-controls${embedded ? ' gen-controls--embedded' : ''}`}>
          <div className="gen-controls-cluster" role="group" aria-label="章节工具">
            <button
              className="btn-ghost"
              type="button"
              onClick={handleOpenChapterExport}
              disabled={!exportableChapterCount}
              title={
                exportableChapterCount
                  ? `导出 ${exportableChapterCount} 章已写正文（TXT / DOCX）`
                  : '暂无可导出的章节正文'
              }
            >
              导出章节
            </button>
            <button
              className="btn-ghost"
              type="button"
              onClick={handleAddBlankChapter}
              disabled={isGenControlsDisabled || !!pendingChapterNeedsFinalize}
              title={
                isStateUpdateBusy
                  ? '状态更新进行中，请等待完成'
                  : pendingChapterNeedsFinalize
                    ? `请先完成第${pendingChapter}章的后处理`
                    : `在所有已规划章节之后添加空白章（第 ${getAddBlankChapterNumber()} 章）`
              }
            >
              + 添加空白章
            </button>
            <div className="gen-writer-prompt-wrap" ref={writerPromptPickerWrapRef}>
              <button
                type="button"
                className={`btn-ghost gen-writer-prompt-btn${writerPromptPickerOpen ? ' is-active' : ''}`}
                onClick={() => setWriterPromptPickerOpen((v) => !v)}
                disabled={isGenControlsDisabled}
                title={
                  writerPromptActiveLabel
                    ? `当前写作提示词：${writerPromptActiveLabel}`
                    : '选择正文写作提示词（可多选）'
                }
                aria-expanded={writerPromptPickerOpen}
                aria-haspopup="dialog"
              >
                写作提示词
              </button>
              {writerPromptPickerOpen && (
                <div className="gen-writer-prompt-dropdown" role="dialog" aria-label="选择写作提示词">
                  <WriterPromptPicker
                    novelName={name}
                    pickerMode
                    onClose={() => setWriterPromptPickerOpen(false)}
                    onOpenPromptEditor={onOpenPrompts ? () => {
                      setWriterPromptPickerOpen(false)
                      onOpenPrompts()
                    } : undefined}
                    onActivated={() => loadWriterPromptMeta()}
                    onChanged={() => loadWriterPromptMeta()}
                  />
                </div>
              )}
            </div>
            <button
              className={`btn-ghost gen-ai-config-btn${aiConfigGlance.configured ? '' : ' is-unset'}`}
              type="button"
              onClick={openAiConfigModal}
              title={aiConfigGlance.detail || '尚未配置全局 Agent 模型'}
            >
              AI 配置
              <span className="gen-ai-config-btn-meta">{aiConfigGlance.primary}</span>
            </button>
          </div>
          <div className="gen-controls-divider" aria-hidden="true" />
          <div className="gen-controls-cluster" role="group" aria-label="写作模式">
            {isWorkflowWriteMode && (
              <button
                type="button"
                className={`btn-ghost gen-workflow-link-btn${workflowSwitchPulse ? ' is-switched' : ''}`}
                onClick={() => setWorkflowPickerOpen(true)}
                disabled={isGenControlsDisabled}
                title={`当前工作流：${chapterWorkflowLabel}（正文/检验/状态更新共用）`}
              >
                {chapterWorkflowLabel}
                {workflowCapabilities?.write && <span className="gen-workflow-cap">写</span>}
                {workflowCapabilities?.logic_check && <span className="gen-workflow-cap">检</span>}
                {workflowCapabilities?.state_update && <span className="gen-workflow-cap">态</span>}
              </button>
            )}
            <div
              className="gen-write-mode-segment refine-studio-segment"
              role="tablist"
              aria-label="章节写作模式"
            >
              <button
                type="button"
                role="tab"
                aria-selected={!isWorkflowWriteMode}
                className={`refine-segment-btn${!isWorkflowWriteMode ? ' is-active' : ''}`}
                onClick={() => handleChapterWriteModeChange(CHAPTER_WRITE_MODES.traditional)}
                disabled={isGenControlsDisabled}
                title="传统模式：直连旧管线（写作→状态更新），不走工作流引擎；检验需手动「重新检验」"
              >
                传统
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={isWorkflowWriteMode}
                className={`refine-segment-btn gen-write-mode-workflow-btn${isWorkflowWriteMode ? ' is-active is-workflow-glow' : ''}`}
                onClick={() => handleChapterWriteModeChange(CHAPTER_WRITE_MODES.workflow)}
                disabled={isGenControlsDisabled}
                title="使用本书绑定的章节工作流，可更换模板"
              >
                工作流
              </button>
            </div>
          </div>
          <div className="gen-controls-divider" aria-hidden="true" />
          <div className="gen-controls-cluster gen-controls-cluster--primary" role="group" aria-label="生成操作">
            <button
              className="btn-primary"
              onClick={handleGenerateNext}
              disabled={isGenControlsDisabled || !canStartNextGeneration}
              title={
                isStateUpdateBusy
                  ? '状态更新进行中，请等待完成'
                  : isRefineBusy
                    ? '润色进行中，请等待完成后再生成正文'
                    : nextChapterNeedsPlotPlan
                      ? `请先在剧情规划中填写第${nextGenerateChapter}章「本章剧情」`
                      : pendingChapterNeedsFinalize
                      ? `请先完成第${pendingChapter}章的检验与状态更新`
                      : (isWorkflowWriteMode
                        ? `当前工作流：${chapterWorkflowLabel}`
                        : '传统模式：直连旧管线（写作→状态更新），不走工作流')
              }
            >
              {isGenerateBusy
                ? <><span className="gen-spinner" />{genStage || '生成中...'}</>
                : isLogicRecheckBusy
                  ? <><span className="gen-spinner" />{genStage || '重新检验中…'}</>
                : isStateUpdateBusy
                  ? <><span className="gen-spinner" />{genStage || '状态更新中…'}</>
                  : nextChapterNeedsPlotPlan
                  ? `请先规划第 ${nextGenerateChapter} 章`
                  : pendingChapterNeedsFinalize
                  ? `请先更新第 ${pendingChapter} 章状态`
                  : `▶ 生成第 ${getNextChapterNumber()} 章`}
            </button>
            {running && (
              <button
                type="button"
                className="btn-danger-sm gen-stop-btn"
                onClick={handleStopGeneration}
                disabled={isStopping}
              >
                {isStopping ? '停止中…' : '■ 停止'}
              </button>
            )}
            <div className="batch-gen">
              <span className="batch-label">批量到第</span>
              <input type="number" className="batch-input"
                min={getNextChapterNumber()} max={targetChapters || undefined}
                placeholder={targetChapters ? String(targetChapters) : '章节数'}
                value={batchTarget} onChange={(e) => setBatchTarget(e.target.value)}
                disabled={isGenControlsDisabled} />
              <span className="batch-label">章</span>
              <button
                className="btn-ghost"
                onClick={handleGenerateBatch}
                disabled={isGenControlsDisabled || !batchTarget || !canStartNextGeneration || batchMissingPlotChapters.length > 0}
                title={
                  isStateUpdateBusy
                    ? '状态更新进行中，请等待完成'
                    : isRefineBusy
                    ? '润色进行中，请等待完成后再批量生成'
                    : batchMissingPlotChapters.length > 0
                      ? `第 ${batchMissingPlotChapters.join('、')} 章尚未规划剧情`
                      : pendingChapterNeedsFinalize
                      ? `请先完成第${pendingChapter}章的后处理`
                      : undefined
                }
              >开始</button>
            </div>
          </div>
        </div>
      </div>

      {/* ── Tab 栏 ── */}
      <div className="tab-bar">
        {TABS.map((t) => (
          <button key={t.key} className={`tab-btn ${tab === t.key ? 'active' : ''}`} onClick={() => handleTabChange(t.key)}>
            {t.label}
            {t.key === 'logs' && isLogsActivity && <span className="tab-badge">●</span>}
          </button>
        ))}
      </div>

      {/* ── 章节工作台（三栏） ── */}
      {tab === 'chapters' && (
        <>
        <ChaptersWorkbench
          novelName={name}
          outlineVolumes={outlineVolumes}
          volumeOutlines={volumeOutlines}
          blockOutlines={blockOutlines}
          writtenChapterNumbers={writtenChapterNumbers}
          navVolKey={navVolKey}
          navBlockIndex={navBlockIndex}
          selectedChapter={selectedChapter}
          onNavSelectVolume={handleNavSelectVolume}
          onNavSelectBlock={handleNavSelectBlock}
          onNavSelectChapter={handleNavSelectChapter}
          onGoToPlotPlan={openPlotPlan}
          onCreateBlankChapter={handleAddBlankChapter}
          addBlankDisabled={isGenControlsDisabled || !!pendingChapterNeedsFinalize}
          pendingChapter={pendingChapter}
          pendingChapterNeedsFinalize={pendingChapterNeedsFinalize}
          canDeleteChapter={canDeleteChapter}
          onDeleteChapter={handleDeleteChapter}
          onApplyPlanFields={handleApplyChapterPlanFields}
          onSystemWrite={handleAiFillChapter}
          onChapterWriteStart={beginChapterWriteSession}
          onChapterWriteEnd={endChapterWriteSession}
          onSystemRefine={(hint) => handleStartRefine(hint)}
          onPrepareLogicCheck={prepareAgentLogicCheck}
          onLogicCheckDone={finishAgentLogicCheck}
          onLogicCheckError={failAgentLogicCheck}
          onPrepareStateUpdate={prepareAgentStateUpdate}
          onStateUpdateDone={finishAgentStateUpdate}
          onStateUpdateError={failAgentStateUpdate}
          onSystemStateUpdate={handleAgentStateUpdate}
          ensurePlotPlan={ensurePlotPlanBeforeGenerate}
          onOpenPlotPanel={() => setPlotPlanPanelOpen(true)}
          contentRef={contentRef}
          getChapterTitle={getChapterTitle}
          currentChapterWordCount={currentChapterWordCount}
          showChapterFinalizePrompt={showChapterFinalizePrompt}
          logicCheckEnabled={logicCheckEnabled}
          handleFinalizeChapter={handleFinalizeChapter}
          isFinalizingChapter={isFinalizingChapter}
          isGenControlsDisabled={isGenControlsDisabled}
          editingText={editingText}
          editorSyncVersion={chapterEditorSyncVersion}
          chapterEditorDraftRef={chapterEditorDraftRef}
          chapterContent={chapterContent}
          canInterruptCurrentWrite={canInterruptCurrentWrite}
          handleInterruptAndFinalize={handleInterruptAndFinalize}
          isInterruptFinalizing={isInterruptFinalizing}
          showRefreshStateMemoryBtn={showRefreshStateMemoryBtn}
          handleRefreshStateMemory={handleRefreshStateMemory}
          isRefreshingStateMemory={isRefreshingStateMemory}
          isGenerateBusy={isWriteGenerateBusy}
          hasUnsavedChange={hasUnsavedChange}
          handleSaveContent={handleSaveContent}
          savingContent={savingContent}
          saveMsg={saveMsg}
          refineError={refineError}
          isLogicRecheckBusy={isLogicRecheckBusy}
          genStage={genStage}
          refineRunning={refineRunning}
          activeRefineChapter={activeRefineChapter}
          running={running || chapterWriteBusy}
          textareaRef={textareaRef}
          handleCenterAiGenerate={handleCenterAiGenerate}
          setEditingText={setEditingText}
          setHasUnsavedChange={setHasUnsavedChange}
          handleSaveContentOnBlur={handleSaveContent}
          refineDone={refineDone}
          refineText={refineText}
          refineRequirement={refineRequirement}
          refinePromptLabel={refinePromptMeta.label}
          refinePromptSource={refinePromptMeta.source}
          writerPromptLabel={writerPromptMeta.label}
          writerPromptSource={writerPromptMeta.source}
          setRefineRequirement={setRefineRequirement}
          latestChapterNumber={latestChapterNumber}
          logicReview={logicReview}
          pendingRefinedIssueCount={Array.isArray(pendingRefinedIssues[selectedChapter]) ? pendingRefinedIssues[selectedChapter].length : 0}
          onStartRefine={(textOverride) => handleStartRefine(textOverride)}
          onReplaceWithRefine={handleReplaceWithRefine}
          onLoadLogicReview={() => loadLogicReview(selectedChapter)}
          onRefineWithLogicIssues={handleRefineWithLogicIssues}
          onRecheckLogic={handleRecheckChapterLogic}
          onRegenerateChapter={handleRegenerateFromLogicReview}
          onOpenRefineCompare={(textOverride) => {
            const body = String(textOverride || refineText || '').trim()
            if (body) {
              setRefineText(body)
              setRefineDone(true)
              setRefineMode(true)
              if (!String(originalSnapshot || '').trim()) {
                setOriginalSnapshot(String(editingText || chapterContent || ''))
              }
            }
            setRefineCompareOpen(true)
          }}
          onRefinePromptUpdated={loadRefinePromptMeta}
          onWriterPromptUpdated={loadWriterPromptMeta}
          refineCompareModal={refineCompareOpen && (
            <div className="refine-compare-overlay" onClick={() => setRefineCompareOpen(false)}>
              <div className="refine-compare-modal" onClick={(e) => e.stopPropagation()}>
                <div className="refine-compare-modal__head">
                  <strong>原文 / 润色对比</strong>
                  <button type="button" className="agent-chat__icon-btn" onClick={() => setRefineCompareOpen(false)}>关闭</button>
                </div>
                <div className="refine-compare-modal__split">
                  <div className="refine-compare-modal__pane">
                    <div className="refine-compare-modal__label">原文</div>
                    <pre className="refine-compare-modal__text">{originalSnapshot || editingText || chapterContent}</pre>
                  </div>
                  <div className="refine-compare-modal__pane">
                    <div className="refine-compare-modal__label">润色后</div>
                    <pre className="refine-compare-modal__text">{refineText}</pre>
                  </div>
                </div>
                <div className="refine-compare-modal__foot">
                  {refineDone && !refineRunning && refineText.trim() && (
                    <button type="button" className="btn-small btn-primary" onClick={() => { handleReplaceWithRefine(); setRefineCompareOpen(false) }}>
                      替换原文
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
          plotPlanPanel={(
            <ChapterPlotPlanPanel
              open={plotPlanPanelOpen}
              onClose={() => setPlotPlanPanelOpen(false)}
              novelName={name}
              chapterNum={selectedChapter}
              volKey={navVolKey}
              blockIndex={navBlockIndex}
              blockOutlines={blockOutlines}
              isWritten={writtenChapterNumbers.includes(Number(selectedChapter))}
              onPlotUpdated={async () => {
                await Promise.all([reloadBlockOutlines(), loadChapters(), loadWorldState()])
              }}
              onGoToPlotPlan={(vk, bi) => { setPlotPlanPanelOpen(false); openPlotPlan(vk, bi) }}
            />
          )}
          aiGenerateModal={(
            <AiGeneratePreviewModal
              open={aiGenerateHintOpen}
              onClose={() => setAiGenerateHintOpen(false)}
              chapterNum={selectedChapter}
              chapterTitle={getChapterTitle(selectedChapter)}
              blockOutlines={blockOutlines}
              extraNote={aiGenerateHintDraft}
              onExtraNoteChange={setAiGenerateHintDraft}
              onConfirm={confirmCenterAiGenerate}
              onGoToPlotPlan={() => { setAiGenerateHintOpen(false); setPlotPlanPanelOpen(true) }}
              running={running || chapterWriteBusy}
            />
          )}
          agentMaps={agentMaps}
          activeWorkflowId={activeWorkflowId}
        />
        </>
      )}


      {/* ── 大纲（统一预览 + 分块 AI 填写） ── */}
      {tab === 'outline' && (
        <div className="outline-view outline-view-editable outline-view-with-ai">
          <OutlinePreviewWithAi
            outline={outline}
            onOutlineChange={handleNovelOutlinePreviewChange}
            novelName={name}
            showHead
            headTitle="全书大纲"
            headHint="双击编辑字段；各块右上角「AI 填写 ✦」维护整块内容，修改后自动保存到本书"
          />
        </div>
      )}

      {/* ── 卷纲 / 故事规划（三栏） ── */}
      {tab === 'volume_outline' && (
        <PlanWorkbench
          novelName={name}
          outlineVolumes={outlineVolumes}
          volumeOutlines={volumeOutlines}
          blockOutlines={blockOutlines}
          writtenChapterNumbers={writtenChapterNumbers}
          isWrittenChapter={(ch) => writtenChapterNumbers.includes(Number(ch))}
          navVolKey={planNavVolKey}
          setNavVolKey={setPlanNavVolKey}
          navBlockIndex={planNavBlockIndex}
          setNavBlockIndex={setPlanNavBlockIndex}
          selectedChapterForPlan={planSelectedChapter}
          setSelectedChapterForPlan={setPlanSelectedChapter}
          getChapterTitle={getChapterTitle}
          latestChapterNumber={latestChapterNumber}
          onPlanUpdated={loadWorldState}
          onBlockOutlineUpdate={handleBlockOutlineUpdate}
          onApplyPlanFieldsPersist={handleApplyPlanTabChapterPlanFields}
          onOutlineUpdate={handleOutlineFromPlan}
          onVolumeOutlineUpdate={handleVolumeOutlineFromPlan}
          onVolumesRemoved={handleVolumesRemovedFromPlan}
          agentMaps={agentMaps}
        />
      )}
      {/* 旧 PlotPlanStudio 深度对话已由 PlanWorkbench 右侧 ScopedAgentChat 替代 */}

      {/* ── 当前状态：展示下一章生成时 agent 实际会收到的上下文 ── */}
      {tab === 'state' && (() => {
        const cp = contextPreview
        const wsPlot = (worldState?.当前剧情 && typeof worldState.当前剧情 === 'object') ? worldState.当前剧情 : {}
        const cpPlot = (cp?.current_plot && typeof cp.current_plot === 'object') ? cp.current_plot : {}
        const plot = {
          ...wsPlot,
          ...cpPlot,
          当前章节: String(cpPlot.当前章节 ?? '').trim() || String(wsPlot.当前章节 ?? '').trim() || '',
          当前地点: String(cpPlot.当前地点 ?? '').trim() || String(wsPlot.当前地点 ?? '').trim() || '',
          故事走向: String(cpPlot.故事走向 ?? '').trim() || String(wsPlot.故事走向 ?? '').trim() || '',
          活跃剧情弧: Array.isArray(cpPlot.活跃剧情弧) && cpPlot.活跃剧情弧.length
            ? cpPlot.活跃剧情弧
            : (Array.isArray(wsPlot.活跃剧情弧) ? wsPlot.活跃剧情弧 : []),
        }
        const maxWrittenChapter = chapters.length
          ? Math.max(...chapters.map(c => Number(c.chapter_number) || 0), 0)
          : 0
        const chapterBanner =
          (plot.当前章节 && String(plot.当前章节).trim()) ||
          (maxWrittenChapter > 0 ? `第${maxWrittenChapter}章` : '') ||
          (cp?.next_chapter != null ? `将写第${cp.next_chapter}章` : '—')
        const nextChNum = cp?.next_chapter ?? (maxWrittenChapter > 0 ? maxWrittenChapter + 1 : 1)
        const lastWritten = cp?.last_written_chapter ?? maxWrittenChapter
        const bb = cp?.block_beat_preview
        const nextChapterRef = cp?.next_chapter_ref && typeof cp.next_chapter_ref === 'object'
          ? cp.next_chapter_ref
          : {}
        const _openingHooks = Array.isArray(nextChapterRef.关键遗留状态)
          ? nextChapterRef.关键遗留状态.filter(h => String(h || '').trim())
          : []
        const beatIndexLabel = formatBeatIndex(bb?.剧情块序号 || bb?.剧情节拍序号)
        const beatStory = String(bb?.块故事 || '').trim()
        const beatChapterRange = String(bb?.对应章节 || bb?.块内章节范围 || '').trim()
        const beatAnchor = String(bb?.段尾主角修为 || '').trim()
        const hasVolumeBeat = Boolean(
          bb && (beatStory || beatChapterRange || beatAnchor || beatIndexLabel)
        )
        const impLabel = { core: '核心角色', major: '重要角色', minor: '次要角色' }

        // 按 importance 分组 active 实体
        const activeByImp = { core: [], major: [], minor: [] }
        Object.values(cp?.active || {}).forEach(e => {
          if (e.type === 'characters') activeByImp[e.importance || 'minor']?.push(e)
        })
        const activeNonChar = Object.values(cp?.active || {}).filter(e => e.type !== 'characters')
        // 去重：cooling 中过滤掉已在 active 中出现的实体（按 entity_id 和 name 双重去重）
        const activeIds = new Set(Object.keys(cp?.active || {}))
        const activeNames = new Set(Object.values(cp?.active || {}).map(e => e.name))
        const coolingList = Object.values(cp?.cooling || {}).filter(
          e => !activeIds.has(e.entity_id) && !activeNames.has(e.name)
        )

        return (
          <div className="state-view-structured">

            {/* ── 当前剧情状态 ── */}
            <section className="state-plot-hero">
              <div className="state-plot-hero__head">
                <div className="state-plot-hero__titles">
                  <h2 className="state-section-heading">当前剧情</h2>
                </div>
                <span className="state-chapter-pill">{chapterBanner}</span>
              </div>

              <div className="state-plot-fields">
                <div className="state-beat-field">
                  <span className="state-beat-field__label">当前地点</span>
                  <span className="state-beat-field__value">{plot.当前地点 || '—'}</span>
                </div>
                {cp?.next_chapter != null ? (
                  <div className="state-beat-field">
                    <span className="state-beat-field__label">下一章</span>
                    <span className="state-beat-field__value state-beat-field__value--accent">第 {cp.next_chapter} 章</span>
                  </div>
                ) : null}
                {targetChapters > 0 ? (
                  <div className="state-beat-field state-beat-field--progress">
                    <span className="state-beat-field__label">全书进度</span>
                    <div className="state-beat-field__value state-beat-field__progress">
                      <span>{progress}%</span>
                      <div className="state-progress-bar" aria-hidden>
                        <div className="state-progress-bar__fill" style={{ width: `${Math.min(100, progress)}%` }} />
                      </div>
                    </div>
                  </div>
                ) : null}
                {plot.故事走向 ? (
                  <div className="state-beat-field state-beat-field--story">
                    <span className="state-beat-field__label">故事走向</span>
                    <p className="state-beat-field__value state-beat-field__story">{plot.故事走向}</p>
                  </div>
                ) : null}
              </div>

              {(plot.活跃剧情弧?.length > 0) ? (
                <div className="state-plot-arcs">
                  <span className="state-plot-arcs__label">活跃剧情弧</span>
                  <div className="arc-grid arc-grid--state">
                    {plot.活跃剧情弧.map((arc, i) => (
                      <div key={i} className="arc-item-card">
                        <div className="arc-item-header">
                          <span className="arc-item-name">{arc.弧段名}</span>
                          <span className={`arc-item-status status-${arc.状态 === '进行中' ? 'active' : 'done'}`}>{arc.状态 || '进行中'}</span>
                        </div>
                        <div className="arc-item-body">
                          {arc.进度 ? (
                            <div className="arc-item-row"><span className="label">进度</span>{arc.进度}</div>
                          ) : null}
                          {arc.核心冲突 ? (
                            <div className="arc-item-row"><span className="label">冲突</span>{arc.核心冲突}</div>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="state-plot-arcs-empty">暂无活跃剧情弧；状态更新后将在此展示。</p>
              )}
            </section>

            <section className="state-block-panel">
              <div className="state-block-panel__head">
                <div>
                  <h2 className="state-section-heading">当前剧情块</h2>
                  <p className="state-section-desc">
                    对齐第 {nextChNum} 章
                    {bb?.卷名或定位 ? ` · ${bb.卷名或定位}` : ' · 卷纲卷剧情块'}
                    {lastWritten > 0 ? `（已写至第 ${lastWritten} 章）` : ''}
                  </p>
                </div>
                {beatIndexLabel ? <span className="state-block-index-badge">{beatIndexLabel}</span> : null}
              </div>

              <div className={`state-block-col state-block-col--beat ${hasVolumeBeat ? '' : 'state-block-col--empty'}`}>
                {hasVolumeBeat ? (
                  <div className="state-beat-fields">
                    {bb?.卷名或定位 ? (
                      <div className="state-beat-field">
                        <span className="state-beat-field__label">所属卷</span>
                        <span className="state-beat-field__value">{bb.卷名或定位}</span>
                      </div>
                    ) : null}
                    {beatChapterRange ? (
                      <div className="state-beat-field">
                        <span className="state-beat-field__label">对应章节</span>
                        <span className="state-beat-field__value">{beatChapterRange}</span>
                      </div>
                    ) : null}
                    {beatAnchor ? (
                      <div className="state-beat-field">
                        <span className="state-beat-field__label">段尾修为</span>
                        <span className="state-beat-field__value state-beat-field__value--accent">{beatAnchor}</span>
                      </div>
                    ) : null}
                    {beatStory ? (
                      <div className="state-beat-field state-beat-field--story">
                        <span className="state-beat-field__label">块故事</span>
                        <p className="state-beat-field__value state-beat-field__story">{beatStory}</p>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p className="empty-hint state-block-empty">暂无卷剧情块；请先生成当前卷的卷纲。</p>
                )}
              </div>
            </section>
            {/* 已解锁秘闻 (Lore) */}
            {(() => {
              const lores = cp?.active ? Object.values(cp.active).filter(e => e.type === 'lore') : [];
              return (lores.length > 0) ? (
                <div className="state-card">
                  <div className="state-card-title">已解锁世界秘闻 (Lore)
                    <span className="state-card-subtitle">已揭开的世界真相 · 下一章写作候选注入</span>
                  </div>
                  <ExpandableCardContent maxHeight={220}>
                  <div className="lore-list">
                    {lores.map(e => (
                      <div key={e.entity_id} className="lore-item">
                        <div className="lore-name" title={e.name}>📜 {e.name}</div>
                        <div className="lore-content" title={e.current_state?.content || ''}>{e.current_state?.content}</div>
                      </div>
                    ))}
                  </div>
                  </ExpandableCardContent>
                </div>
              ) : (
                <div className="state-card placeholder-card">
                  <div className="state-card-title">已解锁世界秘闻 (Lore)
                    <span className="state-card-subtitle">已揭开的世界真相 · 下一章写作候选注入</span>
                  </div>
                  <div className="empty-state-visual">
                    <div className="empty-state-icon">📜</div>
                    <div>暂无已解锁的世界秘闻</div>
                    <div className="empty-state-desc">当主角发现世界观的隐藏设定时，将在此处展示</div>
                  </div>
                </div>
              )
            })()}

            {cp?.snapshot_summary && (
              <div className="state-card">
                <div className="state-card-title">里程碑快照
                  <span className="state-card-subtitle">作为高层摘要参与后续规划与写作</span>
                </div>
                <p className="state-narrative" style={{fontSize:13}}>{cp.snapshot_summary}</p>
              </div>
            )}

            {/* 完整注入：active 角色，按重要程度分组 */}
            <div className="state-card">
              <div className="state-card-title">完整注入角色
                <span className="state-card-subtitle">当前活跃角色候选池 · 后续会再按章节相关性过滤</span>
              </div>
              {['core', 'major', 'minor'].some(imp => activeByImp[imp].length > 0) ? (
                <ExpandableCardContent maxHeight={300}>
                  {['core', 'major', 'minor'].map(imp => {
                    const group = activeByImp[imp]
                    if (!group.length) return null
                    return (
                      <div key={imp} className="char-tier">
                        <div className="char-tier-label">{impLabel[imp]}</div>
                        <div className="snapshot-list trace-list">
                          {group.map(e => {
                            const cs = e.current_state || {}
                            const ka = e.key_attributes || {}
                            const tl = e.recent_timeline || []
                            const relText = cs.relationships && Object.keys(cs.relationships).length > 0
                              ? Object.entries(cs.relationships).filter(([k]) => k.trim()).map(([k, v]) => `${k}:${v}`).join('、')
                              : ''
                            const recentText = (tl.length > 0 && tl.slice(-1)[0]?.event?.trim())
                              ? `近期：第${tl.slice(-1)[0].chapter}章·${tl.slice(-1)[0].event}`
                              : ''
                            const detailParts = [
                              e.summary,
                              ka.personality && `性格:${ka.personality}`,
                              ka.motivation && `动机:${ka.motivation}`,
                              cs.power_level && `等级:${cs.power_level}`,
                              cs.abilities && `能力:${cs.abilities}`,
                              cs.holdings && `持有:${cs.holdings}`,
                              relText && `关系:${relText}`,
                              recentText,
                            ].filter(Boolean)
                            const detailLine = detailParts.join(' · ')
                            return (
                              <div key={e.entity_id} className="snapshot-item" style={{ display: 'block' }}>
                                <div className="trace-header-row">
                                  <span className="snapshot-chapter">{e.name}</span>
                                  {cs.status?.trim() && <span className="snapshot-time trace-ellipsis trace-title" title={cs.status}>{cs.status}</span>}
                                  {cs.location?.trim() && <span className="snapshot-vol trace-ellipsis trace-location" title={cs.location}>📍{cs.location}</span>}
                                </div>
                                <div className="state-faction-desc trace-line" style={{ marginTop: 6 }} title={detailLine || '—'}>
                                  {detailLine || '—'}
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
                </ExpandableCardContent>
              ) : (
                <p className="empty-hint" style={{ padding: '8px 0', margin: 0 }}>暂无生命周期为「活跃」的角色；记忆系统登记实体并随章节更新后将出现。</p>
              )}
            </div>

            {/* 完整注入：active 地点/物品/阵营 */}
            {activeNonChar.length > 0 && (
              <div className="state-card">
                <div className="state-card-title">完整注入实体
                  <span className="state-card-subtitle">当前活跃实体候选池 · 后续会再按章节相关性过滤</span>
                </div>
                <ExpandableCardContent maxHeight={260}>
                <div className="state-faction-grid">
                  {activeNonChar.map(e => (
                    <div key={e.entity_id} className="state-faction-item">
                      <div className="state-faction-name">{e.name}
                        <span style={{fontSize:11,color:'var(--text-muted)',marginLeft:6}}>
                          {{'locations':'地点','items':'物品','factions':'阵营'}[e.type]}
                        </span>
                      </div>
                      {e.summary && <div className="state-faction-desc">{e.summary}</div>}
                      {formatNonCharacterPreview(e) && <div className="state-faction-desc">{formatNonCharacterPreview(e)}</div>}
                      {Number(e.last_chapter) > 0 && (
                        <div className="state-faction-desc" style={{ color: 'var(--text-muted)', fontSize: 11 }}>最近第{e.last_chapter}章</div>
                      )}
                    </div>
                  ))}
                </div>
                </ExpandableCardContent>
              </div>
            )}

            {/* 摘要注入：cooling 实体（默认最多10条，可展开） */}
            {coolingList.length > 0 && (() => {
              const MAX_DEFAULT_COOLING = 10
              const visibleCoolingList = expandCoolingInjection
                ? coolingList
                : coolingList.slice(0, MAX_DEFAULT_COOLING)
              const hiddenCount = Math.max(0, coolingList.length - visibleCoolingList.length)
              return (
              <div className="state-card">
                <div className="state-card-title">摘要注入（冷却中）
                  <span className="state-card-subtitle">冷却实体摘要池 · 仅在后续章节真正提及时参与注入</span>
                </div>
                <ExpandableCardContent maxHeight={300}>
                {visibleCoolingList.map(e => {
                  const cs = e.current_state || {}
                  const ka = e.key_attributes || {}
                  const tl = e.recent_timeline || []
                  return (
                    <div key={e.entity_id} className="state-entity-block">
                      <div className="state-entity-left">
                        <span className="state-char-name">{e.name}</span>
                      </div>
                      <div className="state-entity-right">
                        {/* 单行：冷却标签 + 起始章 + summary + 性格 + 动机 + 状态 tags + 近期事件 */}
                        <div className="state-entity-row1">
                          <span className="lc-badge lc-cooling" style={{flexShrink:0,fontSize:10}}>冷却中</span>
                          {e.cooling_since && (
                            <span style={{fontSize:10,color:'var(--text-muted)',flexShrink:0}}>第{e.cooling_since}章起</span>
                          )}
                          {e.summary
                            ? <span className="state-entity-summary">{e.summary}</span>
                            : <span style={{fontSize:11,color:'var(--text-muted)',flexShrink:0}}>最近第{e.last_chapter}章</span>
                          }
                          {ka.personality?.trim() && <span className="char-tag" style={{flexShrink:0}}>性格:{ka.personality}</span>}
                          {ka.motivation?.trim() && <span className="char-tag" style={{flexShrink:0}}>动机:{ka.motivation}</span>}
                          {(e.cooling_status || cs.status)?.trim() && (
                            <span className="char-tag" style={{flexShrink:0}}>{e.cooling_status || cs.status}</span>
                          )}
                          {(e.cooling_location || cs.location)?.trim() && (
                            <span className="char-tag loc" style={{flexShrink:0}}>📍{e.cooling_location || cs.location}</span>
                          )}
                          {cs.power_level?.trim() && (
                            <span className="char-tag ability" style={{flexShrink:0}}>🧬{cs.power_level}</span>
                          )}
                          {cs.abilities?.trim() && (
                            <span className="char-tag equip" style={{flexShrink:0}}>⚡{cs.abilities}</span>
                          )}
                          {cs.relationships && Object.keys(cs.relationships).length > 0 && (
                            <span className="char-tag rel" style={{flexShrink:0}}>👥{Object.entries(cs.relationships).filter(([k])=>k.trim()).map(([k,v])=>k+':'+v).join('、')}</span>
                          )}
                          {tl.length > 0 && tl.slice(-1)[0]?.event?.trim() && (
                            <span className="char-tag" style={{flexShrink:0,color:'var(--text-muted)'}}>
                              近期:{tl.slice(-1).map(t=>'第'+t.chapter+'章·'+t.event).join('')}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
                {coolingList.length > MAX_DEFAULT_COOLING && (
                  <div style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ fontSize: '0.8rem' }}
                      onClick={() => setExpandCoolingInjection(v => !v)}
                    >
                      {expandCoolingInjection ? '收起' : `展开更多（+${hiddenCount}条）`}
                    </button>
                  </div>
                )}
                </ExpandableCardContent>
              </div>
            )})()}

            {/* 伏笔 */}
            {(() => {
              const planted   = foreshadows.pending.filter(f => f.status === 'planted')
              const activated = foreshadows.pending.filter(f => f.status === 'activated')
              const dormant   = foreshadows.pending.filter(f => f.status === 'dormant')
              const hasAny = foreshadows.pending.length > 0 || foreshadows.resolved.length > 0
              return (
                <div className="state-card">
                  <div className="state-card-title">伏笔
                    <span className="state-card-subtitle">planted 注入上下文 · activated/dormant 不注入</span>
                  </div>
                  <ExpandableCardContent maxHeight={280}>
                  {!hasAny && (
                    <p className="empty-hint" style={{padding:'8px 0',margin:0}}>当前暂无伏笔</p>
                  )}
                  <div className="foreshadow-cols">
                    {planted.length > 0 && (
                      <div className="foreshadow-col">
                        <div className="foreshadow-col-label pending">未展开·会注入细纲 ({planted.length})</div>
                        {planted.map(f => (
                          <div key={f.id} className="foreshadow-item pending">
                            <span className="foreshadow-id-chip">{f.id}</span>
                            <span>{f.content}</span>
                            <span className="foreshadow-meta">第{f.planted_chapter}章埋</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {activated.length > 0 && (
                      <div className="foreshadow-col">
                        <div className="foreshadow-col-label" style={{color:'var(--arc-push,#f59e0b)'}}>已展开·悬念未结 ({activated.length})</div>
                        {activated.map(f => (
                          <div key={f.id} className="foreshadow-item" style={{opacity:0.7}}>
                            <span className="foreshadow-id-chip">{f.id}</span>
                            <span>{f.content}</span>
                            <span className="foreshadow-meta">第{f.planted_chapter}章埋 · 第{f.activated_chapter}章激活</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {dormant.length > 0 && (
                      <div className="foreshadow-col">
                        <div className="foreshadow-col-label" style={{color:'var(--text-muted)'}}>休眠·不注入 ({dormant.length})</div>
                        {dormant.map(f => (
                          <div key={f.id} className="foreshadow-item foreshadow-dormant">
                            <span className="foreshadow-id-chip">{f.id}</span>
                            <span>{f.content}</span>
                            <span className="foreshadow-meta">第{f.planted_chapter}章埋</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {foreshadows.resolved.length > 0 && (
                      <div className="foreshadow-col">
                        <div className="foreshadow-col-label resolved">已兑现·结案 ({foreshadows.resolved.length})</div>
                        {foreshadows.resolved.map(f => (
                          <div key={f.id} className="foreshadow-item resolved">
                            <span className="foreshadow-dot">✓</span>
                            <span className="foreshadow-id-chip">{f.id}</span>
                            <span>{f.content}</span>
                            {f.resolved_chapter && <span className="foreshadow-meta">第{f.resolved_chapter}章回收</span>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  </ExpandableCardContent>
                </div>
              )
            })()}
          </div>
        )
      })()}

      {/* ── 状态追踪（三栏） ── */}
      {tab === 'state_traces' && (() => {
        const stNav = (
          <NovelStructureNav
            scope="trace"
            outlineVolumes={outlineVolumes}
            volumeOutlines={volumeOutlines}
            blockOutlines={blockOutlines}
            writtenChapters={writtenChapterNumbers}
            latestChapter={latestChapterNumber}
            selectedVolKey={navVolKey}
            selectedBlockIndex={navBlockIndex}
            selectedChapter={traceFilterChapter}
            getChapterTitle={getChapterTitle}
            onSelectVolume={(k) => { setNavVolKey(k); setNavBlockIndex(null); setTraceFilterChapter(null) }}
            onSelectBlock={(k, i) => { setNavVolKey(k); setNavBlockIndex(i); setTraceFilterChapter(null) }}
            onSelectChapter={(k, i, ch) => { setNavVolKey(k); setNavBlockIndex(i); setTraceFilterChapter(ch) }}
            onGoToPlotPlan={openPlotPlan}
          />
        )
        const stAi = (
          <ScopedAgentChat
            novelName={name}
            scope="state"
            title="状态追踪助手"
            subtitle={
              stateTraceVolKey
                ? (traceFilterChapter ? `${stateTraceVolKey} · 第 ${traceFilterChapter} 章` : `${stateTraceVolKey} · 本卷`)
                : '请选择卷或章节'
            }
            volKey={stateTraceVolKey}
            selectedChapter={traceFilterChapter}
            latestChapter={latestChapterNumber}
            chapterGate={traceChapterGate}
            agentMaps={agentMaps}
            onAgentTracePatch={handleAgentTracePatch}
            onPrepareTraceReview={prepareTraceChapterReview}
            onPrepareStateUpdate={prepareTraceChapterStateUpdate}
            onStateUpdateDone={finishScopedStateUpdate}
            onStateUpdateError={failAgentStateUpdate}
            onScopedDataRefresh={handleScopedDataRefresh}
            quickActions={[
              {
                key: 'verify-trace',
                label: '本章追踪是否完整',
                disabled: !stateTraceVolKey || !traceChapterGate.ready,
                title: traceChapterGate.reason || '',
              },
              {
                key: 'patch-suggest',
                label: '建议追踪补录',
                disabled: !stateTraceVolKey || !traceChapterGate.ready,
                title: traceChapterGate.reason || '',
              }
            ]}
          />
        )
        const wrapSt = (center) => (
          <NovelWorkbenchShell left={stNav} center={center} right={stAi} />
        )
        // 构建章节号到状态追踪的映射
        const traceByChapter = new Map()
        ;(stateTraces || []).forEach(t => {
          const c = t?.chapter
          if (c != null && !Number.isNaN(Number(c))) {
            traceByChapter.set(Number(c), t)
          }
        })

        // 按章节号排序
        const chaptersAsc = Array.from(traceByChapter.keys()).sort((a, b) => a - b)

        if (chaptersAsc.length === 0) {
          return wrapSt(
            <div className="tab-pane state-traces-view workbench-plan-center">
              <div className="settings-group-desc">
                本页展示每章生成后的<strong>状态追踪记录</strong>，包含主线、地点、角色变更等信息。
              </div>
              <div className="empty-hint">暂无状态追踪数据；生成章节并更新状态后会在此出现。</div>
            </div>,
          )
        }

        // 按卷剧情块分组（如果 volumeOutlines 存在）
        const blockRows = (() => {
          if (!volumeOutlines || typeof volumeOutlines !== 'object') return []
          const rows = []
          for (const [volName, volData] of Object.entries(volumeOutlines)) {
            if (!volData || typeof volData !== 'object') continue
            const blocks = volData.卷剧情块 || volData.卷剧情节拍 || []
            if (!Array.isArray(blocks)) continue
            for (const block of blocks) {
              if (!block) continue
              const range = block.对应章节 || ''
              const match = range.match(/第\s*(\d+)\s*[-至~～]\s*(\d+)\s*章/)
              if (match) {
                rows.push({
                  block,
                  volKey: volName,
                  start: parseInt(match[1]),
                  end: parseInt(match[2]),
                })
              }
            }
          }
          return rows
        })()

        const handleSelectTraceChapter = (ch) => {
          syncTraceNavToChapter(ch)
        }

        const handleOpenTraceDetail = (ch) => {
          setExpandedTraceChapter(Number(ch))
        }

        const handleCloseTraceDetail = () => {
          setExpandedTraceChapter(null)
        }

        const handleManualTraceSave = async (chapterNum, suggestions) => {
          try {
            setTraceManualSaving(chapterNum)
            await handleAgentTracePatch({
              chapter_num: chapterNum,
              trace_suggestions: suggestions,
              user_hint: '中间栏手动编辑',
            })
            return { ok: true }
          } catch (e) {
            return { ok: false, message: e?.message || '保存失败' }
          } finally {
            setTraceManualSaving(null)
          }
        }

        const renderTraceList = (chapterList) => (
          <div className="st-trace-list-wrap">
            <div className="st-trace-list">
              {chapterList.map((ch) => (
                <StateTraceChapterRow
                  key={ch}
                  chapter={ch}
                  trace={traceByChapter.get(ch)}
                  active={traceFilterChapter === ch}
                  onSelect={handleSelectTraceChapter}
                  detailOpen={expandedTraceChapter === ch}
                  onOpenDetail={handleOpenTraceDetail}
                  onCloseDetail={handleCloseTraceDetail}
                  onSaveTrace={handleManualTraceSave}
                  savingTrace={traceManualSaving === ch}
                />
              ))}
            </div>
          </div>
        )

        // 按卷剧情块分组展示（仅显示有追踪记录的块）
        if (blockRows.length > 0) {
          // 过滤出有追踪记录的块分组
          const blockGroupsWithTraces = blockRows.map(grp => ({
            ...grp,
            traceChapters: chaptersAsc.filter(c => c >= grp.start && c <= grp.end)
          })).filter(grp => grp.traceChapters.length > 0)

          // 未匹配任何块区间的章节
          const assignedRanges = new Set(blockRows.flatMap(r => {
            const range = []
            for (let c = r.start; c <= r.end; c++) range.push(c)
            return range
          }))
          const unassigned = chaptersAsc.filter(c => !assignedRanges.has(c))

          const filteredGroups = traceFilterChapter
            ? blockGroupsWithTraces.filter((grp) => traceFilterChapter >= grp.start && traceFilterChapter <= grp.end)
            : blockGroupsWithTraces

          return wrapSt(
            <div className="tab-pane state-traces-view workbench-plan-center">
              <div className="settings-group-desc">
                {!traceChapterGate.ready && traceFilterChapter && (
                  <span className="st-gate-hint"> · {traceChapterGate.reason}</span>
                )}
              </div>
              {traceFilterChapter && (
                <div className="st-trace-list-wrap st-trace-focus-wrap">
                  <StateTraceChapterRow
                    chapter={traceFilterChapter}
                    trace={traceByChapter.get(traceFilterChapter)}
                    active
                    onSelect={handleSelectTraceChapter}
                    detailOpen={expandedTraceChapter === traceFilterChapter}
                    onOpenDetail={handleOpenTraceDetail}
                    onCloseDetail={handleCloseTraceDetail}
                    onSaveTrace={handleManualTraceSave}
                    savingTrace={traceManualSaving === traceFilterChapter}
                  />
                </div>
              )}
              {filteredGroups.map((grp, gi) => (
                <DetailsBlock
                  key={gi}
                  className="plan-story-block-details"
                  defaultOpen={gi === 0}
                  summary={(
                    <summary className="plan-story-block-summary">
                      {grp.volKey} · 第{grp.start}-{grp.end}章（{grp.traceChapters.length}章）
                      {grp.block.块故事 && <span className="block-story-preview">：{String(grp.block.块故事).slice(0, 50)}...</span>}
                    </summary>
                  )}
                >
                  <div className="plan-story-block-body plan-story-block-body--stream">
                    <StateTraceBlockEventStream
                      chapterList={grp.traceChapters}
                      traceByChapter={traceByChapter}
                      activeChapter={traceFilterChapter}
                    />
                  </div>
                </DetailsBlock>
              ))}
              {/* 未匹配任何块区间的章节 */}
              {unassigned.length > 0 && (
                <details className="plan-story-block-details">
                  <summary className="plan-story-block-summary">未匹配卷剧情块区间 · {unassigned.length} 章</summary>
                  <div className="plan-story-block-body plan-story-block-body--stream">
                    <StateTraceBlockEventStream
                      chapterList={unassigned}
                      traceByChapter={traceByChapter}
                      activeChapter={traceFilterChapter}
                    />
                  </div>
                </details>
              )}
              {blockGroupsWithTraces.length === 0 && unassigned.length === 0 && (
                <div className="empty-hint">暂无状态追踪数据</div>
              )}
            </div>,
          )
        }

        // 无卷剧情块时，直接按时间顺序展示
        const listChs = traceFilterChapter ? [traceFilterChapter] : chaptersAsc.slice(-20).reverse()
        return wrapSt(
          <div className="tab-pane state-traces-view workbench-plan-center">
            <div className="settings-group-desc">
            </div>
            <div className="state-traces-scroll-body">
              {renderTraceList(listChs)}
            </div>
          </div>,
        )
      })()}

      {/* ── 世界知识图谱 ── */}
      {/* {tab === 'world_graph' && (
        <WorldGraphView
          novelName={name}
          protagonistName={protagonistName}
          selectedEntityId={selectedEntity}
          onSelectEntity={(id) => openEntityCard(id)}
        />
      )} */}

      {/* ── 记忆系统（双栏：中间内容 + 右侧 AI） ── */}
      {tab === 'memory' && (
        <NovelWorkbenchShell
          twoCol
          center={(
        <div className="memory-view workbench-plan-center">
          <div className="memory-toolbar">
            <div className="memory-seg" role="tablist" aria-label="实体类型">
              {['characters','locations','items','factions','lore'].map(t => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={memEntityType === t}
                  className={`memory-seg-btn${memEntityType === t ? ' is-active' : ''}`}
                  onClick={() => { setMemEntityType(t); setSelectedEntity(null); setEntityCard(null); setLcFilter('all') }}
                >
                  <span className="memory-seg-label">{{ characters:'角色', locations:'地点', items:'物品', factions:'阵营', lore:'秘闻' }[t]}</span>
                  <span className="memory-seg-count">{
                    (() => {
                      const seen = new Set()
                      return Object.values(entityIndex[t] || {}).filter(i => {
                        if (seen.has(i.name)) return false
                        seen.add(i.name); return true
                      }).length
                    })()
                  }</span>
                </button>
              ))}
            </div>
            <div className="memory-lc-seg" role="tablist" aria-label="生命周期筛选">
              {['all','active','cooling','cold','resolved'].map(lc => (
                <button
                  key={lc}
                  type="button"
                  role="tab"
                  aria-selected={lcFilter === lc}
                  className={`memory-lc-btn${lcFilter === lc ? ' is-active' : ''}${lc !== 'all' ? ` lc-${lc}` : ''}`}
                  onClick={() => setLcFilter(lc)}
                >
                  {lc === 'all' ? '全部' : (LIFECYCLE_LABEL[lc]?.text || lc)}
                </button>
              ))}
            </div>
            {Object.values(entityIndex[memEntityType] || {}).some(i => !i.importance) && (
              <button className="btn-ghost btn-sm migrate-btn" onClick={handleMigrateImportance}
                title="为旧数据中缺少重要程度字段的实体补填默认值（次要）">
                补全重要程度
              </button>
            )}
          </div>

          <div className="memory-layout">
            <aside className="entity-list" aria-label="实体索引">
              <VirtualList
                className="entity-list-virtual"
                items={sortedEntities}
                estimateSize={68}
                style={{ height: '100%' }}
                emptyHint={<p className="empty-hint" style={{ padding: '20px 14px' }}>暂无数据</p>}
                renderItem={([id, info]) => {
                  const lc = info.lifecycle_status || 'active'
                  const lcMeta = LIFECYCLE_LABEL[lc] || { text: lc, cls: '' }
                  const imp = info.importance || 'minor'
                  return (
                    <div key={id} className="entity-list-row">
                      <button
                        type="button"
                        className={`entity-item${selectedEntity === id ? ' active' : ''} imp-accent-${imp}`}
                        onClick={() => openEntityCard(id)}
                      >
                        <div className="entity-item-header">
                          <div className="entity-item-name">{info.name}</div>
                          <span className={`lc-dot ${lcMeta.cls}`} title={lcMeta.text} />
                        </div>
                        <div className="entity-item-meta">
                          <span className={`imp-text imp-${imp}`}>{{ core: '核心', major: '重要', minor: '次要' }[imp]}</span>
                          <span>第{info.first_chapter}–{info.last_chapter}章</span>
                        </div>
                      </button>
                    </div>
                  )
                }}
              />
            </aside>

            <div className="entity-card-detail">
              {!selectedEntity
                ? (
                  <div className="entity-dossier-empty">
                    <p className="entity-dossier-empty-title">选择实体</p>
                    <p className="empty-hint">从左侧索引打开档案，查看设定与当前状态</p>
                  </div>
                )
                : !entityCard
                ? <div className="entity-loading">加载中...</div>
                : (() => {
                  const lc = entityCard.lifecycle_status || 'active'
                  const imp = entityCard.importance || 'minor'
                  const typeLabel = { characters:'角色', locations:'地点', items:'物品', factions:'阵营', lore:'秘闻' }[entityCard.entity_type] || entityCard.entity_type
                  const inject = lc === 'active'
                    ? '完整注入'
                    : lc === 'cooling'
                    ? '摘要注入'
                    : lc === 'cold'
                    ? '不注入'
                    : '已禁用'
                  const keyMap = {
                    personality: '性格',
                    motivation: '动机',
                    background: '背景',
                    speaking_style: '说话风格',
                    faction: '所属阵营',
                    core_ability: '核心能力',
                    dest_identity: '设定终态',
                    initial_ability: '初始能力',
                    description: '描述',
                    category: '类别',
                    effect: '效果',
                    hazard: '危险/特殊',
                    stance: '立场',
                    goal: '目标',
                    conflict_with: '主要冲突'
                  }
                  const READONLY_ATTR_KEYS = new Set(['emotional_momentum', 'speech_templates'])
                  const keyAttrs = entityCard.key_attributes || {}
                  const attrPairs = Object.entries(keyAttrs)
                    .filter(([, v]) => v !== '' && v !== null && !(Array.isArray(v) && v.length === 0))
                    .map(([k, v]) => {
                      if (k === 'emotional_momentum' && v && typeof v === 'object') {
                        return [keyMap[k] || '情感动量', k, `憋屈 ${v.suppression || 0} / 爽感 ${v.satisfaction || 0}`, false]
                      }
                      if (k === 'speech_templates' && Array.isArray(v)) {
                        return [keyMap[k] || '语气模版', k, v.join(' / '), false]
                      }
                      if (v && typeof v === 'object') {
                        return [keyMap[k] || k, k, formatEntityAttrText(v), false]
                      }
                      return [keyMap[k] || k, k, String(v), true]
                    })
                  const hasState = entityCard.entity_type !== 'lore'
                    && entityCard.current_state
                    && Object.keys(entityCard.current_state).length > 0
                  const timeline = Array.isArray(entityCard.timeline) ? entityCard.timeline : []

                  return (
                    <article className={`entity-dossier imp-${imp}`}>
                      <header className="entity-dossier-hero">
                        <div className="entity-dossier-hero-top">
                          <div className="entity-dossier-hero-main">
                            <div className="entity-dossier-kicker">
                              <span>{typeLabel}档案</span>
                              <span className={`lc-badge ${LIFECYCLE_LABEL[lc]?.cls || ''}`}>
                                {LIFECYCLE_LABEL[lc]?.text || lc}
                              </span>
                              {entityCard.lifecycle_manual ? (
                                <span className="lifecycle-manual-hint">手动锁定</span>
                              ) : null}
                            </div>
                            <h3 className="entity-dossier-name">
                              <InlineEditCell
                                value={entityCard.name}
                                placeholder="（未命名）"
                                onCommit={(v) => handlePatchEntity({ name: v })}
                              />
                            </h3>
                            <div className="entity-dossier-lead">
                              <InlineEditCell
                                value={entityCard.summary || ''}
                                placeholder="点击填写摘要…"
                                multiline
                                onCommit={(v) => handlePatchEntity({ summary: v })}
                              />
                            </div>
                          </div>
                        </div>
                        <div className="entity-dossier-meta" aria-label="关键指标">
                          {entityCard.first_appearance !== undefined && (
                            <span className="entity-dossier-meta-item"><em>首登</em>第{entityCard.first_appearance}章</span>
                          )}
                          {entityCard.last_appearance !== undefined && (
                            <span className="entity-dossier-meta-item"><em>最近</em>第{entityCard.last_appearance}章</span>
                          )}
                          <span className="entity-dossier-meta-item"><em>注入</em>{inject}</span>
                          {entityCard.updated_at && (
                            <span className="entity-dossier-meta-item"><em>更新</em>{String(entityCard.updated_at).slice(0, 10)}</span>
                          )}
                          <span className="entity-dossier-meta-item entity-dossier-meta-item--id"><em>ID</em>{entityCard.entity_id}</span>
                        </div>
                        <div className="entity-dossier-hero-controls">
                          <div className="entity-dossier-control-block">
                            <span className="entity-dossier-control-label">重要程度</span>
                            <div className="importance-selector">
                              {['core', 'major', 'minor'].map(level => (
                                <button key={level}
                                  type="button"
                                  className={`importance-btn ${(entityCard.importance || 'minor') === level ? 'active' : ''} imp-${level}`}
                                  onClick={() => handleSetImportance(entityCard.entity_id, level)}>
                                  {{ core: '核心', major: '重要', minor: '次要' }[level]}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="entity-dossier-control-block">
                            <span className="entity-dossier-control-label">生命周期</span>
                            <div className="lifecycle-controls-row">
                              {['active', 'cooling', 'cold'].map(st => (
                                <button
                                  key={st}
                                  type="button"
                                  className={`lifecycle-btn ${(entityCard.lifecycle_status || 'active') === st ? `active ${LIFECYCLE_LABEL[st]?.cls || ''}` : ''}`}
                                  disabled={lifecycleSaving}
                                  onClick={() => handleSetLifecycle(entityCard.entity_id, st)}
                                >
                                  {LIFECYCLE_LABEL[st]?.text || st}
                                </button>
                              ))}
                              <button
                                type="button"
                                className={`lifecycle-btn ${entityCard.lifecycle_status === 'resolved' ? 'active lc-resolved' : ''}`}
                                disabled={lifecycleSaving}
                                onClick={() => {
                                  const nums = chapters.map(c => c.chapter_number)
                                  const lastCh = nums.length ? Math.max(...nums) : (entityCard.last_appearance || 1)
                                  setResolveForm({ chapter: String(Math.max(1, lastCh)), note: '' })
                                }}
                              >
                                终结
                              </button>
                              {entityCard.lifecycle_manual ? (
                                <button
                                  type="button"
                                  className="btn-ghost btn-sm lifecycle-clear-btn"
                                  disabled={lifecycleSaving}
                                  onClick={() => handleClearLifecycleManual(entityCard.entity_id)}
                                  title="解除锁定后，由「未出场章节数」规则自动重算活跃/冷却/冷存（已终结实体仍为终结，除非改为活跃等）"
                                >
                                  恢复自动
                                </button>
                              ) : null}
                            </div>
                          </div>
                          {resolveForm ? (
                            <div className="resolve-lifecycle-form">
                              <div className="resolve-lifecycle-row">
                                <span className="resolve-lifecycle-label">终结章节</span>
                                <input
                                  type="number"
                                  className="config-input resolve-chapter-input"
                                  min={1}
                                  value={resolveForm.chapter}
                                  onChange={e => setResolveForm(f => f && { ...f, chapter: e.target.value })}
                                />
                              </div>
                              <div className="resolve-lifecycle-row">
                                <span className="resolve-lifecycle-label">说明</span>
                                <input
                                  type="text"
                                  className="config-input resolve-note-input"
                                  placeholder="死亡、退场、回收等原因"
                                  value={resolveForm.note}
                                  onChange={e => setResolveForm(f => f && { ...f, note: e.target.value })}
                                />
                              </div>
                              <div className="resolve-lifecycle-actions">
                                <button
                                  type="button"
                                  className="btn-primary btn-sm"
                                  disabled={lifecycleSaving}
                                  onClick={() => {
                                    const ch = parseInt(resolveForm.chapter, 10)
                                    if (!ch || ch < 1) {
                                      showAppWarning('请填写有效的终结章节')
                                      return
                                    }
                                    handleSetLifecycle(entityCard.entity_id, 'resolved', {
                                      resolved_chapter: ch,
                                      resolved_note: resolveForm.note,
                                    })
                                  }}
                                >
                                  确认终结
                                </button>
                                <button type="button" className="btn-ghost btn-sm" onClick={() => setResolveForm(null)}>
                                  取消
                                </button>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      </header>

                      {entityCard.resolved_event && (
                        <div className="resolved-event-banner">
                          已终结（第{entityCard.resolved_event.chapter}章）：{entityCard.resolved_event.description}
                        </div>
                      )}

                      <div className={`entity-dossier-body${hasState ? '' : ' is-single'}${entityCard.entity_type === 'characters' ? ' has-relations' : ''}`}>
                        <section className="entity-dossier-col entity-dossier-col--profile">
                          <h4 className="entity-dossier-col-title entity-dossier-col-title--profile">设定</h4>
                          <div className="dossier-field-list dossier-profile-attrs">
                            {attrPairs.length > 0 ? attrPairs.map(([label, rawKey, val, editable]) => (
                              <div key={rawKey} className="dossier-field">
                                <div className="dossier-field-label">{label}</div>
                                <div className="dossier-field-value">
                                  {editable
                                    ? <InlineEditCell
                                        value={val}
                                        placeholder="（未填写）"
                                        multiline={READONLY_ATTR_KEYS.has(rawKey) ? false : val.length > 30}
                                        onCommit={(v) => handlePatchEntity({ key_attributes: { [rawKey]: v } })}
                                      />
                                    : <span>{val}</span>
                                  }
                                </div>
                              </div>
                            )) : (
                              <p className="empty-hint">暂无设定字段</p>
                            )}
                            {entityCard.entity_type === 'lore' && (
                              <div className="dossier-field dossier-field--block">
                                <div className="dossier-field-label">秘闻内容</div>
                                <div className="dossier-field-value">
                                  <div className="lore-content-block">
                                    <InlineEditCell
                                      value={entityCard.current_state?.content}
                                      placeholder="暂无内容"
                                      multiline
                                      onCommit={(v) => handlePatchEntity({ current_state: { content: v } })}
                                    />
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                          {entityCard.entity_type === 'characters' && (() => {
                            const rawRels = entityCard.current_state?.relationships
                            const rels = (rawRels && typeof rawRels === 'object' && !Array.isArray(rawRels))
                              ? rawRels
                              : {}
                            const relCount = Object.keys(rels).length
                            return (
                              <div className="dossier-relations">
                                <div className="dossier-relations-head">
                                  <h4 className="entity-dossier-col-title entity-dossier-col-title--relations">关系</h4>
                                  <span className="dossier-relations-meta">{relCount} 条{entityCard.name ? ` · ${entityCard.name}` : ''}</span>
                                </div>
                                <div className="dossier-relations-body">
                                  <RelationGraph
                                    relationships={rels}
                                    onRelationshipsChange={(next) => handlePatchEntity({ current_state: { relationships: next } })}
                                  />
                                </div>
                              </div>
                            )
                          })()}
                        </section>

                        {hasState && (
                          <section className="entity-dossier-col entity-dossier-col--state">
                            <h4 className="entity-dossier-col-title entity-dossier-col-title--state">现状</h4>
                            {entityCard.entity_type === 'characters'
                              ? <EntityStateView
                                  state={entityCard.current_state}
                                  onSave={(key, val) => handlePatchEntity({ current_state: { [key]: val } })}
                                />
                              : <NonCharacterStateView
                                  state={entityCard.current_state}
                                  entityType={entityCard.entity_type}
                                  keyAttributes={entityCard.key_attributes}
                                  onSaveCurrentState={(key, val) => handlePatchEntity({ current_state: { [key]: val } })}
                                  onSaveKeyAttr={(key, val) => handlePatchEntity({ key_attributes: { [key]: val } })}
                                />
                            }
                          </section>
                        )}
                      </div>

                      {timeline.length > 0 && (
                        <section className="entity-dossier-timeline">
                          <div className="entity-dossier-timeline-head">
                            <h4 className="entity-dossier-col-title entity-dossier-col-title--timeline">时间线</h4>
                            <span className="entity-dossier-timeline-meta">最近 {Math.min(10, timeline.length)} / {timeline.length}</span>
                          </div>
                          <div className="entity-dossier-timeline-rail">
                            {timeline.slice(-10).map((entry, i) => {
                              const changeTags = formatTimelineStateChanges(entry.state_changes)
                              return (
                                <div key={`${entry.chapter}-${i}`} className="entity-dossier-timeline-item">
                                  <div className="entity-dossier-timeline-marker" aria-hidden />
                                  <div className="entity-dossier-timeline-chapter">第{entry.chapter}章</div>
                                  <div className="entity-dossier-timeline-event">{entry.event}</div>
                                  {changeTags.length > 0 && (
                                    <div className="entity-dossier-timeline-changes">{changeTags.join(' · ')}</div>
                                  )}
                                </div>
                              )
                            })}
                          </div>
                        </section>
                      )}
                    </article>
                  )
                })()
              }
            </div>
          </div>
        </div>
          )}
          right={(
            <ScopedAgentChat
              novelName={name}
              scope="memory"
              title="状态维护助手"
              subtitle={entityCard?.name || (memEntityType === 'characters' ? '角色' : memEntityType === 'locations' ? '地点' : memEntityType === 'items' ? '物品' : memEntityType === 'factions' ? '阵营' : '秘闻')}
              latestChapter={latestChapterNumber}
              entityId={selectedEntity}
              entityType={memEntityType}
              entityCard={entityCard}
              memEntityType={memEntityType}
              agentMaps={agentMaps}
              onPrepareStateUpdate={prepareMemoryStateUpdate}
              onStateUpdateDone={finishScopedStateUpdate}
              onStateUpdateError={failAgentStateUpdate}
              onAgentEntityPatch={handleAgentEntityPatch}
              onScopedDataRefresh={handleScopedDataRefresh}
              quickActions={[
                { key: 'refresh-state', label: '刷新小说状态', disabled: !latestChapterNumber },
                { key: 'consistency', label: '一致性检查', disabled: !entityCard },
                { key: 'enrich', label: '分析补全字段', disabled: !entityCard },
              ]}
            />
          )}
        />
      )}

      {/* ── 参数设置 ── */}
      {tab === 'settings' && (
        <div className="settings-view">
          {!configDraft
            ? <p className="empty-hint">加载中...</p>
            : <>
              <div className="settings-header">
                <div>
                  <div className="settings-title">本小说参数配置</div>
                  <div className="settings-subtitle">修改后点击保存，下次生成章节时生效。参数越激进，越容易提升速度但牺牲稳定性。</div>
                </div>
                <div className="config-actions">
                  {configMsg && <span className={`config-msg ${configMsg.includes('✗') ? 'error' : ''}`}>{configMsg}</span>}
                  <button className="btn-primary" onClick={handleConfigSave} disabled={configSaving}>
                    {configSaving ? '保存中...' : '保存配置'}
                  </button>
                </div>
              </div>
              <div className="settings-grid">

                {/* ── 生成参数 ── */}
                <div className="settings-group">
                  <div className="settings-group-title">✍️ 章节生成</div>
                  <div className="settings-group-desc">控制每章正文字数区间（注入 Writer 提示词）。建议目标字数的 ±10% 作为最少/最多；当前版本不会自动截断或重试，请配合润色微调。</div>
                  {[
                    ['target', '目标字数', '模型应尽量贴近的正文字数', '字', 500, 20000],
                    ['min',    '最少字数', '提示词硬下限（当前不自动重试，供模型与人工参考）', '字', 200, 10000],
                    ['max',    '最多字数', '提示词硬上限（当前不自动截断，供模型与人工参考）', '字', 1000, 50000],
                  ].map(([key, label, desc, unit, min, max]) => (
                    <div key={key} className="settings-row">
                      <div className="settings-row-info">
                        <div className="settings-row-label">{label}</div>
                        <div className="settings-row-desc">{desc}</div>
                      </div>
                      <div className="settings-row-input">
                        <input type="number" className="config-input" min={min} max={max}
                          value={configDraft.generation?.chapter_word_count?.[key] ?? ''}
                          onChange={e => setConfigDraft(prev => ({
                            ...prev,
                            generation: {
                              ...prev.generation,
                              chapter_word_count: { ...prev.generation?.chapter_word_count, [key]: Number(e.target.value) }
                            }
                          }))} />
                        <span className="settings-unit">{unit}</span>
                      </div>
                    </div>
                  ))}
                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">失败重试次数</div>
                      <div className="settings-row-desc">Agent 调用失败时自动重试的上限</div>
                    </div>
                    <div className="settings-row-input">
                      <input type="number" className="config-input" min={1} max={10}
                        value={configDraft.generation?.max_retries ?? ''}
                        onChange={e => handleConfigChange('generation', 'max_retries', e.target.value)} />
                      <span className="settings-unit">次</span>
                    </div>
                  </div>
                  <div className="settings-row settings-row-writing-style">
                    <div className="settings-row-info">
                      <div className="settings-row-label">写作风格</div>
                      <div className="settings-row-desc writing-style-preview">
                        当前风格：{configDraft.generation?.writing_style ?? '默认'} — {getWritingStylePreviewText(configDraft.generation?.writing_style)}
                      </div>
                    </div>
                    <div className="settings-row-input">
                      <select className="config-input config-select"
                        value={configDraft.generation?.writing_style ?? '默认'}
                        onChange={e => handleConfigChange('generation', 'writing_style', e.target.value)}>
                        {WRITING_STYLE_OPTIONS.map((s) => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">规划后续章节数</div>
                      <div className="settings-row-desc">WriterAgent 每次输出正文时，同时输出后续 N 章的大致规划</div>
                    </div>
                    <div className="settings-row-input">
                      <input type="number" className="config-input" min={1} max={5}
                        value={configDraft.generation?.plan_chapter_count ?? 2}
                        onChange={e => setConfigDraft(prev => ({
                          ...prev,
                          generation: { ...prev.generation, plan_chapter_count: Number(e.target.value) }
                        }))} />
                      <span className="settings-unit">章</span>
                    </div>
                  </div>
                </div>

                {/* ── 角色冷却 ── */}
                <div className="settings-group">
                  <div className="settings-group-title">❄️ 角色冷却</div>
                  <div className="settings-group-desc">
                    角色超过一定章节未出现后，会从&quot;完整注入&quot;降级为&quot;摘要注入&quot;，再降级为&quot;不注入&quot;，节省 token 并避免干扰。
                    不同重要程度的角色冷却速度不同：核心角色永不冷却，重要角色冷却更慢，次要角色冷却更快。
                  </div>
                  {[
                    ['cooling_window', '基础冷却阈值', '超过此章节数未出现，进入冷却（摘要注入）', '章', 1, 200],
                    ['cold_window',    '基础冷存阈值', '超过此章节数未出现，进入冷存（不注入）', '章', 1, 500],
                    ['max_entity_timeline_entries', '实体近期事件条数', '每个实体注入最近 N 条时间线事件', '条', 1, 20],
                  ].map(([key, label, desc, unit, min, max]) => (
                    <div key={key} className="settings-row">
                      <div className="settings-row-info">
                        <div className="settings-row-label">{label}</div>
                        <div className="settings-row-desc">{desc}</div>
                      </div>
                      <div className="settings-row-input">
                        <input type="number" className="config-input" min={min} max={max}
                          value={configDraft.memory_system?.[key] ?? ''}
                          onChange={e => handleConfigChange('memory_system', key, e.target.value)} />
                        <span className="settings-unit">{unit}</span>
                      </div>
                    </div>
                  ))}
                  <div className="settings-subgroup-title">重要程度冷却倍率</div>
                  <div className="settings-subgroup-desc">
                    实际冷却阈值 = 基础阈值 × 倍率。核心角色倍率为 0 表示永不冷却。
                  </div>
                  {[
                    ['core',  '核心角色倍率', '核心角色建议保持 0（永不冷却，保证主角团稳定出现）'],
                    ['major', '重要角色倍率', '重要角色的冷却阈值 = 基础阈值 × 此倍率（建议 1.5~3.0）'],
                    ['minor', '次要角色倍率', '次要角色的冷却阈值 = 基础阈值 × 此倍率（建议 0.3~0.8）'],
                  ].map(([tier, label, desc]) => (
                    <div key={tier} className="settings-row">
                      <div className="settings-row-info">
                        <div className="settings-row-label">{label}</div>
                        <div className="settings-row-desc">{desc}</div>
                      </div>
                      <div className="settings-row-input">
                        <input type="number" className="config-input" min={0} max={10} step={0.1}
                          value={configDraft.memory_system?.importance_cooling_multiplier?.[tier] ?? ''}
                          onChange={e => setConfigDraft(prev => ({
                            ...prev,
                            memory_system: {
                              ...prev.memory_system,
                              importance_cooling_multiplier: {
                                ...prev.memory_system?.importance_cooling_multiplier,
                                [tier]: Number(e.target.value)
                              }
                            }
                          }))} />
                        <span className="settings-unit">×</span>
                      </div>
                    </div>
                  ))}
                  <div className="settings-tip">
                    提示：如果你经常遇到“配角突然消失/瞬移”，优先调大 cooling_window 和重要角色倍率。
                  </div>
                </div>

                {/* ── 伏笔管理 ── */}
                <div className="settings-group">
                  <div className="settings-group-title">🎭 伏笔管理</div>
                  <div className="settings-group-desc">控制伏笔的活跃数量和休眠机制，避免伏笔列表无限膨胀</div>
                  {[
                    ['max_active_foreshadows',  '最大注入伏笔数', '文章注入的未回收伏笔总上限（待展开+已展开，系统上限10）', '条', 1, 10],
                    ['foreshadow_dormant_window','伏笔休眠阈值',   '埋下超过此章节数未激活的伏笔自动转为休眠', '章', 5, 200],
                  ].map(([key, label, desc, unit, min, max]) => (
                    <div key={key} className="settings-row">
                      <div className="settings-row-info">
                        <div className="settings-row-label">{label}</div>
                        <div className="settings-row-desc">{desc}</div>
                      </div>
                      <div className="settings-row-input">
                        <input type="number" className="config-input" min={min} max={max}
                          value={configDraft.memory_system?.[key] ?? ''}
                          onChange={e => handleConfigChange('memory_system', key, e.target.value)} />
                        <span className="settings-unit">{unit}</span>
                      </div>
                    </div>
                  ))}
                  <div className="settings-tip">
                    通俗理解：伏笔太多会“分散注意力”。当前系统将注入伏笔总量限制为最多 10 条，更利于章节聚焦。
                  </div>
                </div>

                {/* ── 时间线压缩 ── */}
                <div className="settings-group">
                  <div className="settings-group-title">🗜 时间线压缩</div>
                  <div className="settings-group-desc">每个角色的事件时间线有上限，超出后自动压缩，防止数据无限增长</div>
                  {[
                    ['max_timeline_entries',   '时间线最大条数', '每个实体最多保留的事件条数，超出后压缩', '条', 10, 500],
                    ['timeline_compress_keep', '压缩后保留条数', '压缩时保留最近 N 条，其余合并为摘要', '条', 5, 100],
                  ].map(([key, label, desc, unit, min, max]) => (
                    <div key={key} className="settings-row">
                      <div className="settings-row-info">
                        <div className="settings-row-label">{label}</div>
                        <div className="settings-row-desc">{desc}</div>
                      </div>
                      <div className="settings-row-input">
                        <input type="number" className="config-input" min={min} max={max}
                          value={configDraft.memory_system?.[key] ?? ''}
                          onChange={e => handleConfigChange('memory_system', key, e.target.value)} />
                        <span className="settings-unit">{unit}</span>
                      </div>
                    </div>
                  ))}
                  <div className="settings-tip">
                    建议：长篇小说把“时间线最大条数”设在 80~200，可兼顾回忆能力与性能。
                  </div>
                </div>

                {/* ── 快照与归档 ── */}
                <div className="settings-group">
                  <div className="settings-group-title">📸 快照与归档</div>
                  <div className="settings-group-desc">里程碑快照记录关键节点的全局状态；归档将长期不活跃的实体移出上下文</div>
                  {[
                    ['snapshot_interval',      '快照间隔',     '每隔 N 章自动创建一次里程碑快照', '章', 1, 500],
                    ['archive_interval',       '归档检查间隔', '每隔 N 章检查一次是否有实体需要归档', '章', 1, 500],
                    ['entity_inactive_window', '实体归档阈值', '超过 N 章未出现的实体移入归档（不再注入）', '章', 1, 1000],
                  ].map(([key, label, desc, unit, min, max]) => (
                    <div key={key} className="settings-row">
                      <div className="settings-row-info">
                        <div className="settings-row-label">{label}</div>
                        <div className="settings-row-desc">{desc}</div>
                      </div>
                      <div className="settings-row-input">
                        <input type="number" className="config-input" min={min} max={max}
                          value={configDraft.memory_system?.[key] ?? ''}
                          onChange={e => handleConfigChange('memory_system', key, e.target.value)} />
                        <span className="settings-unit">{unit}</span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* ── Agent 上下文注入 ── */}
                <div className="settings-group" style={{gridColumn: '1 / -1'}}>
                  <div className="settings-group-title">🧩 Agent 上下文注入</div>
                  <div className="settings-group-desc">
                    按 Agent 分组，控制每个 Agent 接收哪些上下文信息。关闭不需要的字段可节省 token、提升速度，但可能影响生成质量。
                    灰色锁定项为必要字段，不可关闭。
                  </div>

                  {AGENT_INJECTION_SCHEMA.map(agentDef => {
                    const agentCfg = normalizeAgentInjectionConfig(configDraft.agent_injection)[agentDef.agent] || {}
                    let total = 0, enabled = 0
                    agentDef.fields.forEach(f => {
                      if (f.subFields) {
                        f.subFields.forEach(sf => {
                          total++
                          const sfCfg = normalizeInjectionFieldCfg(agentCfg[sf.key])
                          if (sf.required || sfCfg.enabled !== false) enabled++
                        })
                      } else if (f.key) {
                        total++
                        const fCfg = normalizeInjectionFieldCfg(agentCfg[f.key])
                        if (f.required || fCfg.enabled !== false) enabled++
                      }
                    })

                    return (
                      <details key={agentDef.agent} className="injection-agent-group">
                        <summary className="injection-agent-header">
                          <span className="injection-agent-icon">{agentDef.icon}</span>
                          <span className="injection-agent-label">{agentDef.label}</span>
                          <span className="injection-agent-stats">{enabled}/{total}</span>
                        </summary>
                        <div className="injection-agent-desc">{agentDef.desc}</div>
                        <div className="injection-field-list">
                          {agentDef.fields.map((field, idx) => {
                            if (field.subFields) {
                              return (
                                <div key={idx} className="injection-group">
                                  <div className="injection-group-header">
                                    <span className="injection-group-label">{field.groupLabel}</span>
                                    {field.required && <span className="injection-required-badge">必要</span>}
                                  </div>
                                  <div className="injection-sub-list">
                                    {field.subFields.map(sf => {
                                      const sfCfg = normalizeInjectionFieldCfg(agentCfg[sf.key])
                                      const sfEnabled = sf.required || sfCfg.enabled !== false
                                      return (
                                        <div key={sf.key} className={`injection-field-row ${!sfEnabled ? 'disabled' : ''}`}>
                                          <div className="injection-field-left">
                                            <label className="switch-wrap injection-switch">
                                              <input type="checkbox" checked={sfEnabled} disabled={sf.required}
                                                onChange={e => handleInjectionToggle(agentDef.agent, sf.key, e.target.checked)} />
                                              <span className={`injection-field-label ${sf.required ? 'required' : ''}`}>{sf.label}</span>
                                            </label>
                                            {sf.desc && <div className="injection-field-desc">{sf.desc}</div>}
                                          </div>
                                          {sf.hasCount && (
                                            <div className="injection-field-count">
                                              <input type="number" className="config-input"
                                                min={sf.min} max={sf.max} disabled={!sfEnabled}
                                                value={sfCfg.count ?? sf.defaultCount}
                                                onChange={e => handleInjectionCount(agentDef.agent, sf.key, e.target.value)} />
                                              <span className="settings-unit">{sf.countLabel}</span>
                                            </div>
                                          )}
                                        </div>
                                      )
                                    })}
                                  </div>
                                </div>
                              )
                            }

                            if (!field.key) return null
                            const fCfg = normalizeInjectionFieldCfg(agentCfg[field.key])
                            const fEnabled = field.required || fCfg.enabled !== false
                            return (
                              <div key={field.key} className={`injection-field-row ${!fEnabled ? 'disabled' : ''}`}>
                                <div className="injection-field-left">
                                  <label className="switch-wrap injection-switch">
                                    <input type="checkbox" checked={fEnabled} disabled={field.required}
                                      onChange={e => handleInjectionToggle(agentDef.agent, field.key, e.target.checked)} />
                                    <span className={`injection-field-label ${field.required ? 'required' : ''}`}>{field.label}</span>
                                    {field.required && <span className="injection-required-badge">必要</span>}
                                  </label>
                                  {field.desc && <div className="injection-field-desc">{field.desc}</div>}
                                </div>
                                {field.hasCount && (
                                  <div className="injection-field-count">
                                    <input type="number" className="config-input"
                                      min={field.min} max={field.max} disabled={!fEnabled}
                                      value={fCfg.count ?? field.defaultCount}
                                      onChange={e => handleInjectionCount(agentDef.agent, field.key, e.target.value)} />
                                    <span className="settings-unit">{field.countLabel}</span>
                                  </div>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      </details>
                    )
                  })}
                </div>

              </div>
            </>
          }
        </div>
      )}

      <WorkflowPickerModal
        open={workflowPickerOpen}
        onClose={() => setWorkflowPickerOpen(false)}
        novelName={name}
        onApplied={handleChapterWorkflowApplied}
        onOpenWorkflowStudio={onOpenWorkflowStudio}
      />

      {showWorkflowRunUi && (
        <WorkflowWritingRunPanel
          open
          mode={workflowRunPanelMode}
          onModeChange={handleWorkflowRunPanelModeChange}
          onClose={closeWorkflowRunPanel}
          workflow={chapterWorkflow}
          run={{
            ...workflowRun,
            // 桌宠「工作中」仅跟正文写作：SSE 写作 / 批量生成 / 工作流写作节点
            // 不含 Agent 逻辑检验、状态更新、定稿、润色等其它动作
            running: isWorkflowCanvasSyncActive || Boolean(workflowRun?.running),
          }}
          workflowLabel={chapterWorkflowLabel}
          stageMessage={genStage}
          focusNodeId={workflowRunFocusNodeId}
          runSummary={workflowRunSummary}
          chapterBody={editingText || chapterContent || ''}
          liveNodeStreams={liveNodeStreams}
          onStopRun={handleStopWorkflowRun}
          onResumeRun={handleResumeWorkflowRun}
          canResume={Boolean(workflowResumeRun?.resumable)}
          runActionBusy={workflowRunActionBusy}
        />
      )}

      {/* ── 执行日志 ── */}
      {tab === 'logs' && (
        <ExecutionLogsView
          ref={logBoxRef}
          logs={logs}
          running={isLogsActivity}
          stage={
            isLogicRecheckBusy
              ? (genStage || '重新检验中')
              : isStateUpdateBusy
                ? (genStage || '状态更新中')
                : (genStage || (isLogsActivity ? '生成中' : ''))
          }
          onRefresh={fetchLogs}
        />
      )}
    </div>
  )
}
