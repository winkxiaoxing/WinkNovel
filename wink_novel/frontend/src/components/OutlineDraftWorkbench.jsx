import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import NovelCreateAction from './createStudio/NovelCreateAction'
import OutlinePreviewWithAi from './createStudio/OutlinePreviewWithAi'
import ResizableSplitLayout from './createStudio/ResizableSplitLayout'
import AgentActionConfirm, { AGENT_CONFIRM_COUNTDOWN_SEC } from './workbench/AgentActionConfirm'
import {
  OutlineAgentJsonStreamLive,
  OutlineAgentMarkdown,
  OutlineMaintainStreamCard,
} from './createStudio/OutlineAgentChatMessage'
import { extractWorkbenchAgentStreamTail } from '../streamDisplayUtils'
import {
  extractStreamingAgentMessage,
  normalizeOutlineChatMessage,
  serializeOutlineChatMessage,
} from './createStudio/outlineAgentStreamUtils'
import { usePinnedChatScroll } from './createStudio/usePinnedChatScroll'
import { OUTLINE_STAGE_FIELD_MAP } from './createStudio/outlineStageUtils'
import { executeOutlineMaintain } from './createStudio/outlineDraftExecute'
import {
  listWithRetry,
  pickRecoverableDraftId,
  runOncePerKey,
} from './createStudio/outlineDraftSessionGuard'
import StudioConfirmModal from './createStudio/StudioConfirmModal'
import { useAppNotice } from './common/useAppNotice'
import {
  hasMeaningfulOutlineValue,
  hasRomanceOutlineContent,
} from './createStudio/novelCreateUtils'
import {
  formatApiErrorMessage,
  createOutlineDraftSession,
  listOutlineDraftSessions,
  deleteOutlineDraftSession,
  getOutlineDraftSession,
  getOutlineDraftChat,
  getOutlineDraftReasoning,
  getOutlineDraftOutlineLatest,
  saveOutlineDraftChat,
  getOutlineDraftBrainstormStatus,
  sseOutlineDraftDeconstruct,
  sseOutlineDraftAgentChat,
  mergeOutlineDraftPatch,
} from '../api'

const OUTLINE_MERGE_TOP_KEYS = [
  '小说信息', '叙事骨架', '全书故事', '完美结局画面', '世界背景',
  '金手指设置', '系统设置', '力量体系', '核心人物', '感情线', '卷结构',
]

function hasText(v) {
  if (v === null || v === undefined) return false
  if (Array.isArray(v)) return v.length > 0
  if (typeof v === 'object') return Object.keys(v).length > 0
  return String(v).trim() !== ''
}

function safeJsonPreview(obj, maxLen = 1200) {
  try {
    const s = JSON.stringify(obj, null, 2)
    return s.length > maxLen ? s.slice(0, maxLen) + '\n…' : s
  } catch {
    return ''
  }
}

async function readTextFile(file) {
  const text = await file.text()
  return String(text || '')
}

function _sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const OUTLINE_AGENT_QUICK = [
  { key: 'status', label: '现状分析', icon: '📋', prompt: '请先根据当前大纲草案，总结已完成部分、关键缺口和逻辑风险，并给出下一步建议（暂不要执行维护）。' },
  { key: 'gap', label: '缺口诊断', icon: '🩹', prompt: '请诊断当前大纲最关键的 3 个缺口，说明优先级和补全思路。' },
  { key: 'basic', label: '基本信息', icon: '⬡', prompt: '我想完善基本信息（小说信息/叙事骨架/全书故事/结局/世界背景），请先给方向建议。' },
  { key: 'cheat', label: '金手指', icon: '⚙', prompt: '请帮我设计金手指：类型、触发方式、代价限制，并与主角困境绑定。' },
  { key: 'power', label: '力量体系', icon: '⚡', prompt: '请规划力量体系：6-8 级、跨级规则、与卷级成长对齐。' },
  { key: 'characters', label: '人物感情', icon: '◇', prompt: '请完善核心人物与感情线：功能分工、感情线类型与推进节奏。' },
  { key: 'volumes', label: '卷结构', icon: '▤', prompt: '请规划至少 3 卷：每卷主欲望层、章节跨度、卷末期待。' },
  { key: 'autofill', label: '全量补全', icon: '∞', prompt: '请全量维护并优化最终大纲：优先补齐缺失字段，保持最小可合并 patch；如果信息不足，把关键缺口写进 message（<=3 条）。' },
]

function mergeMessagesWithReasoning(messages, reasoningItems) {
  const nextMessages = Array.isArray(messages)
    ? messages.map((m) => ({ ...m, reasoning: String(m?.reasoning || '') }))
    : []
  const assistantIndexes = []
  nextMessages.forEach((m, idx) => {
    if (m?.role === 'assistant') assistantIndexes.push(idx)
  })
  const items = Array.isArray(reasoningItems)
    ? reasoningItems.filter((it) => it && it.role === 'assistant' && it.kind === 'brainstorm')
    : []
  let msgPtr = assistantIndexes.length - 1
  let reasoningPtr = items.length - 1
  while (msgPtr >= 0 && reasoningPtr >= 0) {
    const msgIdx = assistantIndexes[msgPtr]
    const reasoning = String(items?.[reasoningPtr]?.reasoning || '')
    if (reasoning) nextMessages[msgIdx] = { ...nextMessages[msgIdx], reasoning }
    msgPtr -= 1
    reasoningPtr -= 1
  }
  return nextMessages
}

export default function OutlineDraftWorkbench({
  initialMode = 'brainstorm',
  onCancel,
  onSuccess,
  lockedMode = '',
  embedded = false,
  leadVariant = 'chat',
  onProgressChange,
  initialDraftId = '',
  sharedDraftStorageKey = '',
  onDraftIdChange,
}) {
  const [mode, setMode] = useState(initialMode) // brainstorm | deconstruct
  const [draftId, setDraftId] = useState('')
  const [outline, setOutline] = useState(null)
  const [_updatedAt, setUpdatedAt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useAppNotice(error, {
    id: 'outline-draft-workbench-error',
    title: '大纲操作未完成',
  })
  const [confirmModal, setConfirmModal] = useState(null)
  const [saving, setSaving] = useState(false)
  const [recentDrafts, setRecentDrafts] = useState([]) // [{id, label}]

  const STAGES = useMemo(() => ([
    { id: 'all', title: '全量维护', desc: '默认：允许 AI 维护全体字段（生成/补全/修正）', icon: '∞' },
    { id: 'basic', title: '基本信息', desc: '小说信息 / 叙事骨架 / 全书故事 / 完美结局 / 世界背景', icon: '⬡' },
    { id: 'cheat', title: '金手指设置', desc: '金手指设置（或系统设置）', icon: '⚙' },
    { id: 'power', title: '力量体系', desc: '等级列表：能力/进阶/跨级', icon: '⚡' },
    { id: 'characters', title: '人物规划', desc: '核心人物 + 感情线', icon: '◇' },
    { id: 'volumes', title: '卷结构', desc: '≥3卷；每卷6字段齐全', icon: '▤' },
  ]), [])

  // brainstorm
  const [idea, setIdea] = useState('')
  const [pasteOutline, setPasteOutline] = useState('')
  const [messages, setMessages] = useState([])
  const [contextSummary, setContextSummary] = useState('')
  const contextSummaryRef = useRef('')
  const [lastPatch, setLastPatch] = useState(null)
  const [missingQuestions, setMissingQuestions] = useState([])
  const [_reasoningOpenMap, setReasoningOpenMap] = useState({})
  const logRef = useRef(null)
  const { scrollIfPinned, forceScrollToBottom } = usePinnedChatScroll(logRef)
  const [stage, setStage] = useState('all')
  const [pendingAction, setPendingAction] = useState(null)
  const agentStopRef = useRef(null)
  const executeStopRef = useRef(null)

  // deconstruct
  const [refs, setRefs] = useState([]) // {name, content}
  const [cards, setCards] = useState([])

  const hasDraft = Boolean(draftId)

  const stageProgress = useMemo(() => {
    const o = outline || {}
    const sk = o.叙事骨架 || {}
    const desire = sk.读者欲望入口
    const hasDesire = Array.isArray(desire)
      ? desire.some((x) => String(x || '').trim())
      : String(desire || '').trim() !== ''

    const done_block1 =
      hasMeaningfulOutlineValue(sk?.结构模型) &&
      hasDesire &&
      hasMeaningfulOutlineValue(sk?.选型依据) &&
      hasMeaningfulOutlineValue(o?.全书故事) &&
      hasMeaningfulOutlineValue(o?.完美结局画面) &&
      hasMeaningfulOutlineValue(o?.世界背景)

    const cheatSetting = o?.金手指设置 || o?.系统设置
    const done_cheat = hasMeaningfulOutlineValue(cheatSetting)
    const done_power = Array.isArray(o?.力量体系)
      ? o.力量体系.some((item) => hasMeaningfulOutlineValue(item))
      : hasMeaningfulOutlineValue(o?.力量体系)
    const done_characters = hasMeaningfulOutlineValue(o?.核心人物)
    const done_romance = hasRomanceOutlineContent(o?.感情线)
    const volumes = o?.卷结构 && typeof o.卷结构 === 'object' ? o.卷结构 : {}
    const done_volumes = Object.keys(volumes).length >= 3
      && Object.values(volumes).slice(0, 3).every((vol) => hasMeaningfulOutlineValue(vol))

    const map = {
      basic: done_block1,
      block1: done_block1,
      cheat: done_cheat,
      power: done_power,
      characters: done_characters && done_romance,
      romance: done_romance,
      volumes: done_volumes,
    }
    const progressStages = STAGES.filter((s) => s.id !== 'all')
    const doneCount = progressStages.filter((s) => map[s.id]).length
    const ratio = progressStages.length ? Math.round((doneCount / progressStages.length) * 100) : 0
    return { map, doneCount, ratio }
  }, [outline, STAGES])

  const draftHasWorkInProgress = useMemo(() => {
    if (messages.length > 0) return true
    if (stageProgress.ratio > 0) return true
    if (String(idea || '').trim()) return true
    if (refs.length > 0) return true
    if (String(contextSummary || '').trim()) return true
    return false
  }, [messages.length, stageProgress.ratio, idea, refs.length, contextSummary])

  useEffect(() => {
    if (!onProgressChange) return
    onProgressChange({
      label: embedded ? '分块进度' : '大纲完整度',
      value: stageProgress.ratio,
      meta: `已完成 ${stageProgress.doneCount} / ${STAGES.filter((s) => s.id !== 'all').length} 个结构块`,
    })
  }, [onProgressChange, stageProgress.ratio, stageProgress.doneCount, embedded, STAGES])

  const stageGuide = useMemo(() => {
    const o = outline || {}
    const sk = o.叙事骨架 || {}
    const meta = STAGES.find((s) => s.id === stage)
    const title = meta ? `${meta.title}` : stage
    const desc = meta?.desc || ''

    if (stage === 'all') {
      return {
        title,
        desc,
        tips: [
          outline
            ? '你可以继续全量优化；也可以在上方选择某一块，让 AI 只针对该块“精修”。'
            : '建议先发一条总脑洞（题材/禁忌/目标读者/爽点），让 AI 先生成初始模板。',
          '当你发现某块需要更精细控制（比如卷结构/人物/金手指），再切换到对应块单独打磨。',
        ],
      }
    }

    if (stage === 'block1') {
      const missing = []
      if (!hasText(o?.小说信息)) missing.push('小说信息（类型/总章节数/主题/书名等）')
      if (!hasText(sk?.结构模型)) missing.push('结构模型（选一种结构模型）')
      if (!hasText(sk?.读者欲望入口)) missing.push('读者欲望入口（爽点入口）')
      if (!hasText(sk?.选型依据)) missing.push('选型依据（为什么选这个结构）')
      if (!hasText(o?.完美结局画面)) missing.push('完美结局画面（可视化终局场景）')
      if (!hasText(o?.全书故事)) missing.push('全书故事（起点→推动→阻碍→终局代价）')
      if (!hasText(o?.世界背景)) missing.push('世界背景（规则/矛盾/硬限制/认知层级）')
      return {
        title,
        desc,
        tips: [
          missing.length ? `优先补齐：${missing.slice(0, 3).join('；')}${missing.length > 3 ? '…' : ''}` : '本块已齐，建议做一次“逻辑自检/禁忌红线确认”。',
          '建议你先给 2 个决策：题材/读者爽点 + 最终想兑现的终局画面。',
        ],
      }
    }
    if (stage === 'cheat') {
      return {
        title,
        desc,
        tips: [
          '请决定：金手指/系统的“作用”是什么（解决什么困境、提供什么方法），以及“硬限制/代价”。',
          '建议给 1 条禁忌红线：不能出现/不能轻易解决的东西。',
        ],
      }
    }
    if (stage === 'power') {
      return {
        title,
        desc,
        tips: [
          '请决定：力量体系的等级数量（建议 6-9 级）与每级的核心能力+进阶条件。',
          '补 1 条跨级规则：什么情况下允许越级/代价是什么。',
        ],
      }
    }
    if (stage === 'characters') {
      return {
        title,
        desc,
        tips: [
          '请决定：主角的起点处境/动机/核心能力雏形 + 终态目标。',
          '至少给 3-5 个核心配角：姓名 + 功能标签 + 与主角关系。',
        ],
      }
    }
    if (stage === 'romance') {
      return {
        title,
        desc,
        tips: [
          '请决定：感情线类型（无/单线/多线/后宫/逆后宫等）与主对象条目。',
          '补 1 条“关系推进机制”：靠共同目标、利益绑定还是生死共患？',
        ],
      }
    }
    if (stage === 'volumes') {
      return {
        title,
        desc,
        tips: [
          '请决定：总章节数（或每卷大致章节区间），以及每卷的主欲望层要不同。',
          '如果你没有明确卷名，也可以先用“卷1·起势/卷2·爆点/卷3·崩盘”等占位，后续再精修。',
        ],
      }
    }
    return { title, desc, tips: [] }
  }, [outline, stage, STAGES])

  const isLocked = lockedMode === 'brainstorm' || lockedMode === 'deconstruct'
  const effectiveMode = isLocked ? lockedMode : mode
  const draftStorageKey = sharedDraftStorageKey || `outlineDraft:lastDraftId:${effectiveMode}`
  const recentDraftsKey = `outlineDraft:recentDrafts:${effectiveMode}`
  const recentDraftMetaKey = `outlineDraft:draftMeta:${effectiveMode}` // { [draftId]: { novel_name?: string } }
  const messagesStorageKey = draftId ? `outlineDraft:messages:${effectiveMode}:${draftId}` : ''
  const contextStorageKey = draftId ? `outlineDraft:contextSummary:${effectiveMode}:${draftId}` : ''

  useEffect(() => {
    contextSummaryRef.current = contextSummary
  }, [contextSummary])
  const chatSaveTimerRef = useRef(null)
  const chatSaveBusyRef = useRef(false)
  const brainstormPollRef = useRef(null)
  const brainstormSeqRef = useRef(0)
  const mountedRef = useRef(true)
  const outlineMergeTimerRef = useRef(null)
  const pendingOutlineMergeRef = useRef(null)
  const messagesLocalSaveTimerRef = useRef(null)
  const draftActionsRef = useRef({})
  const brainstormStartRef = useRef(null)

  const handlePreviewOutlineChange = useCallback((nextOutline) => {
    setOutline(nextOutline)
    if (!draftId) return
    pendingOutlineMergeRef.current = nextOutline
    if (outlineMergeTimerRef.current) clearTimeout(outlineMergeTimerRef.current)
    outlineMergeTimerRef.current = setTimeout(async () => {
      outlineMergeTimerRef.current = null
      const toSave = pendingOutlineMergeRef.current
      if (!toSave || !draftId) return
      try {
        const patch = {}
        for (const k of OUTLINE_MERGE_TOP_KEYS) {
          if (Object.prototype.hasOwnProperty.call(toSave, k)) patch[k] = toSave[k]
        }
        const res = await mergeOutlineDraftPatch(draftId, {
          patch,
          source: 'user',
          message: 'preview_manual',
        })
        if (mountedRef.current && res?.data?.updated_at) setUpdatedAt(res.data.updated_at)
      } catch (e) {
        if (mountedRef.current) {
          setError(formatApiErrorMessage(e, '保存大纲修改失败'))
        }
      }
    }, 550)
  }, [draftId])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (brainstormPollRef.current) {
        clearInterval(brainstormPollRef.current)
        brainstormPollRef.current = null
      }
      if (outlineMergeTimerRef.current) {
        clearTimeout(outlineMergeTimerRef.current)
        outlineMergeTimerRef.current = null
      }
    }
  }, [])

  const inferredNovelName = useMemo(() => {
    const raw = outline?.小说信息?.书名 || outline?.书名 || ''
    return String(raw || '').replace(/[《》]/g, '').trim()
  }, [outline])

  const readDraftMetaMap = () => {
    try {
      const raw = localStorage.getItem(recentDraftMetaKey)
      const parsed = raw ? JSON.parse(raw) : {}
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  const writeDraftMeta = (id, meta) => {
    const did = String(id || '').trim()
    if (!did) return
    try {
      const map = readDraftMetaMap()
      map[did] = { ...(map[did] || {}), ...(meta || {}) }
      localStorage.setItem(recentDraftMetaKey, JSON.stringify(map))
    } catch {
      // ignore
    }
  }

  const formatDraftLabel = (id) => {
    const s = String(id || '')
    const m = s.match(/d_(\d{8})_(\d{6})_/)
    if (!m) return s
    const day = m[1]
    const time = m[2]
    return `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)} ${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4, 6)}`
  }

  const displayLabelForDraft = (id) => {
    const did = String(id || '').trim()
    if (!did) return ''
    const meta = readDraftMetaMap()
    const name = String(meta?.[did]?.novel_name || '').trim()
    const time = formatDraftLabel(did)
    if (name) return `${name} · ${time}`
    return `未命名 · ${time}`
  }

  const loadRecentDrafts = () => {
    try {
      const raw = localStorage.getItem(recentDraftsKey)
      if (!raw) return []
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed)) return []
      return parsed
        .map((x) => String(x || '').trim())
        .filter(Boolean)
        .slice(0, 20)
        .map((id) => ({ id, label: displayLabelForDraft(id) }))
    } catch {
      return []
    }
  }

  const rememberDraftId = (id) => {
    const did = String(id || '').trim()
    if (!did) return
    try {
      const existing = loadRecentDrafts().map((x) => x.id)
      const next = [did, ...existing.filter((x) => x !== did)].slice(0, 20)
      localStorage.setItem(recentDraftsKey, JSON.stringify(next))
      setRecentDrafts(next.map((x) => ({ id: x, label: displayLabelForDraft(x) })))
    } catch {
      // ignore
    }
  }

  const removeDraftFromLocal = (id) => {
    const did = String(id || '').trim()
    if (!did) return
    let next = []
    try {
      const raw = localStorage.getItem(recentDraftsKey)
      const parsed = raw ? JSON.parse(raw) : []
      next = (Array.isArray(parsed) ? parsed : [])
        .map((x) => String(x || '').trim())
        .filter(Boolean)
        .filter((x) => x !== did)
      localStorage.setItem(recentDraftsKey, JSON.stringify(next))
    } catch {
      // ignore
    }
    try {
      const meta = readDraftMetaMap()
      if (meta && typeof meta === 'object' && meta[did]) {
        delete meta[did]
        localStorage.setItem(recentDraftMetaKey, JSON.stringify(meta))
      }
    } catch {
      // ignore
    }
    setRecentDrafts(next.map((x) => ({ id: x, label: displayLabelForDraft(x) })))
  }

  const applyDraftListFromServer = (drafts) => {
    if (!Array.isArray(drafts)) return []
    drafts.forEach((d) => {
      const did = String(d?.draft_id || '').trim()
      const name = String(d?.novel_name || '').trim()
      if (did && name) writeDraftMeta(did, { novel_name: name })
    })
    const ids = [...new Set(
      drafts.map((d) => String(d?.draft_id || '').trim()).filter(Boolean),
    )].slice(0, 20)
    try {
      const meta = readDraftMetaMap()
      const idSet = new Set(ids)
      let metaChanged = false
      Object.keys(meta).forEach((key) => {
        if (!idSet.has(key)) {
          delete meta[key]
          metaChanged = true
        }
      })
      if (metaChanged) localStorage.setItem(recentDraftMetaKey, JSON.stringify(meta))
    } catch {
      // ignore
    }
    try { localStorage.setItem(recentDraftsKey, JSON.stringify(ids)) } catch { /* ignore */ }
    setRecentDrafts(ids.map((id) => ({ id, label: displayLabelForDraft(id) })))
    return ids
  }

  const refreshDraftListFromDisk = async () => {
    try {
      const ids = await listWithRetry(async () => {
        const res = await listOutlineDraftSessions()
        return applyDraftListFromServer(res?.data?.drafts || [])
      })
      if (ids.length > 0) return ids
    } catch {
      // fall through to local cache
    }
    const localIds = loadRecentDrafts().map((d) => d.id).filter(Boolean)
    if (localIds.length > 0) {
      setRecentDrafts(loadRecentDrafts())
      return localIds
    }
    return []
  }

  const createDraftSessionQuietly = async () => {
    return runOncePerKey(`create:${draftStorageKey}`, async () => {
      const res = await createOutlineDraftSession()
      const newId = String(res?.data?.draft_id || '').trim()
      if (!newId) throw new Error('新建草案会话失败')
      setDraftId(newId)
      setOutline(res.data.outline || null)
      setUpdatedAt(res.data.updated_at || '')
      rememberDraftId(newId)
      try { await refreshDraftListFromDisk() } catch { /* ignore */ }
      return newId
    })
  }

  const performDeleteCurrentDraft = async () => {
    if (!draftId || busy || saving) return
    setBusy(true)
    setError('')
    try {
      try {
        await deleteOutlineDraftSession(draftId)
      } catch (e) {
        if (e?.response?.status !== 404) throw e
      }
      removeDraftFromLocal(draftId)
      try { localStorage.removeItem(draftStorageKey) } catch { /* ignore */ }
      onDraftIdChange?.('')
      setDraftId('')
      setOutline(null)
      setUpdatedAt('')
      setMessages([])
      setIdea('')
      setContextSummary('')
      setLastPatch(null)
      setMissingQuestions([])
      setRefs([])
      setCards([])
      await refreshDraftListFromDisk()
    } catch (e) {
      setError(formatApiErrorMessage(e, '删除失败'))
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteCurrentDraft = () => {
    if (!draftId || busy || saving) return
    const label = displayLabelForDraft(draftId) || draftId
    setConfirmModal({
      tone: 'danger',
      title: '删除当前构思',
      message: '将删除本地聊天与大纲文件，且不可恢复。',
      detail: `构思：${label}\ndraft_id：${draftId}`,
      confirmLabel: '删除',
      onConfirm: () => {
        setConfirmModal(null)
        performDeleteCurrentDraft()
      },
    })
  }

  const bootstrapDraftRef = useRef('')

  draftActionsRef.current = {
    onDraftIdChange,
    refreshDraftListFromDisk,
    rememberDraftId,
    removeDraftFromLocal,
    writeDraftMeta,
    createDraftSessionQuietly,
    loadRecentDrafts,
  }

  useEffect(() => {
    const actions = draftActionsRef.current
    let cancelled = false
    bootstrapDraftRef.current = ''

    void (async () => {
      try {
        const resultId = await runOncePerKey(
          `bootstrap:${draftStorageKey}:${effectiveMode}`,
          async () => {
            const ids = await actions.refreshDraftListFromDisk()
            const candidates = [
              String(initialDraftId || '').trim(),
              String(localStorage.getItem(draftStorageKey) || '').trim(),
            ].filter(Boolean)

            const picked = await pickRecoverableDraftId({
              candidates,
              validIds: ids,
              verifySession: async (id) => {
                await getOutlineDraftSession(id)
              },
            })
            if (picked) return picked
            if (ids.length === 0) return actions.createDraftSessionQuietly()
            return ''
          },
        )
        if (cancelled) return
        const id = String(resultId || '').trim()
        if (!id) return
        bootstrapDraftRef.current = id
        setDraftId(id)
      } catch {
        if (!cancelled) {
          const local = actions.loadRecentDrafts()
          setRecentDrafts(local)
          const fallbackId = String(localStorage.getItem(draftStorageKey) || initialDraftId || '').trim()
          if (fallbackId) setDraftId(fallbackId)
        }
      }
    })()

    return () => { cancelled = true }
  }, [draftStorageKey, initialDraftId, effectiveMode])

  useEffect(() => {
    const actions = draftActionsRef.current
    if (!draftId) {
      try { localStorage.removeItem(draftStorageKey) } catch { /* ignore */ }
      actions.onDraftIdChange?.('')
      return
    }
    localStorage.setItem(draftStorageKey, draftId)
    actions.onDraftIdChange?.(draftId)
    if (bootstrapDraftRef.current && bootstrapDraftRef.current !== draftId) {
      bootstrapDraftRef.current = ''
    }
    void (async () => {
      try {
        setError('')
        const res = await getOutlineDraftSession(draftId)
        setUpdatedAt(res.data.updated_at || '')
        const latest = await getOutlineDraftOutlineLatest(draftId)
        const nextOutline = latest?.data?.outline || res.data.outline || null
        setOutline(nextOutline)
        actions.rememberDraftId(draftId)
        const rawName = nextOutline?.小说信息?.书名 || nextOutline?.书名 || ''
        const inferred = String(rawName || '').replace(/[《》]/g, '').trim()
        if (inferred) {
          actions.writeDraftMeta(draftId, { novel_name: inferred })
          await actions.refreshDraftListFromDisk()
        }
      } catch (e) {
        if (e?.response?.status === 404) {
          actions.removeDraftFromLocal(draftId)
          try { localStorage.removeItem(draftStorageKey) } catch { /* ignore */ }
          actions.onDraftIdChange?.('')
          setDraftId('')
          setOutline(null)
          setUpdatedAt('')
          const remaining = await actions.refreshDraftListFromDisk()
          if (remaining.length > 0) {
            setDraftId(remaining[0])
          } else {
            setError('当前构思已不存在，请从列表选择其他构思，或点击「新建构思」。')
          }
          return
        }
        setError(formatApiErrorMessage(e, '草案加载失败'))
      }
    })()
  }, [draftId, draftStorageKey])

  useEffect(() => {
    if (!draftId) return
    // 恢复聊天记录/摘要（仅本地持久化；切换页面回来不丢）
    try {
      if (messagesStorageKey) {
        const raw = localStorage.getItem(messagesStorageKey)
        if (raw) {
          const parsed = JSON.parse(raw)
          if (Array.isArray(parsed)) {
            setMessages(
              parsed
                .slice(-80)
                .map(normalizeOutlineChatMessage)
                .filter(Boolean)
            )
          }
        }
      }
      if (contextStorageKey && !contextSummaryRef.current) {
        const rawCtx = localStorage.getItem(contextStorageKey)
        if (rawCtx) setContextSummary(String(rawCtx).slice(0, 1000))
      }
    } catch {
      // ignore
    }
  }, [contextStorageKey, draftId, messagesStorageKey])

  useEffect(() => {
    if (!draftId) return
    // 从后端文件恢复（优先级高于 localStorage；用于刷新/换浏览器）
    ;(async () => {
      try {
        const res = await getOutlineDraftChat(draftId)
        const data = res?.data || {}
        const restoredMessages = Array.isArray(data.messages)
          ? data.messages
              .slice(-80)
              .map(normalizeOutlineChatMessage)
              .filter(Boolean)
          : []
        let mergedMessages = restoredMessages
        try {
          const reasoningRes = await getOutlineDraftReasoning(draftId)
          const reasoningItems = reasoningRes?.data?.items || []
          mergedMessages = mergeMessagesWithReasoning(restoredMessages, reasoningItems)
        } catch {
          // ignore: first time no reasoning file
        }
        if (mergedMessages.length > 0) setMessages(mergedMessages)
        if (data.context_summary && !contextSummaryRef.current) {
          setContextSummary(String(data.context_summary).slice(0, 1000))
        }
      } catch {
        // ignore: first time no file
      }
    })()
  }, [draftId])

  useEffect(() => {
    if (!draftId || !messagesStorageKey) return
    if (messagesLocalSaveTimerRef.current) clearTimeout(messagesLocalSaveTimerRef.current)
    messagesLocalSaveTimerRef.current = setTimeout(() => {
      messagesLocalSaveTimerRef.current = null
      try {
        const compact = (messages || [])
          .slice(-80)
          .map(serializeOutlineChatMessage)
          .filter(Boolean)
        localStorage.setItem(messagesStorageKey, JSON.stringify(compact))
      } catch {
        // ignore
      }
    }, 400)
    return () => {
      if (messagesLocalSaveTimerRef.current) clearTimeout(messagesLocalSaveTimerRef.current)
    }
  }, [draftId, messages, messagesStorageKey])

  useEffect(() => {
    if (!draftId) return
    // 持久化到后端本地文件（debounce）
    try {
      if (chatSaveTimerRef.current) clearTimeout(chatSaveTimerRef.current)
    } catch {
      // ignore
    }
    chatSaveTimerRef.current = setTimeout(async () => {
      if (chatSaveBusyRef.current) return
      chatSaveBusyRef.current = true
      try {
        const payload = {
          draft_id: draftId,
          messages: (messages || [])
            .slice(-200)
            .map(serializeOutlineChatMessage)
            .filter(Boolean),
          context_summary: contextSummary,
        }
        await saveOutlineDraftChat(draftId, payload)
      } catch {
        // ignore
      } finally {
        chatSaveBusyRef.current = false
      }
    }, 800)
    return () => {
      try {
        if (chatSaveTimerRef.current) clearTimeout(chatSaveTimerRef.current)
      } catch {
        // ignore
      }
    }
  }, [draftId, messages, contextSummary])

  useEffect(() => {
    if (!draftId) return
    try {
      if (contextStorageKey) localStorage.setItem(contextStorageKey, String(contextSummary || '').slice(0, 1000))
    } catch {
      // ignore
    }
  }, [draftId, contextSummary, contextStorageKey])

  const ensureDraft = async () => {
    if (draftId) return draftId
    return createDraftSessionQuietly()
  }

  const handleNewDraftSession = async () => {
    if (busy || saving) return
    setError('')
    setBusy(true)
    try {
      const res = await createOutlineDraftSession()
      const newId = String(res?.data?.draft_id || '').trim()
      if (!newId) throw new Error('新建草案会话失败')
      setMessages([])
      setIdea('')
      setContextSummary('')
      setLastPatch(null)
      setMissingQuestions([])
      setRefs([])
      setCards([])
      setStage('all')
      setDraftId(newId)
      setOutline(res.data.outline || null)
      setUpdatedAt(res.data.updated_at || '')
      rememberDraftId(newId)
      try { localStorage.setItem(draftStorageKey, newId) } catch { /* ignore */ }
      try { await refreshDraftListFromDisk() } catch { /* ignore */ }
    } catch (e) {
      setError(formatApiErrorMessage(e, '新建草案会话失败'))
    } finally {
      setBusy(false)
    }
  }

  const clearCurrentMode = () => {
    if (busy) return
    setError('')
    setSaving(false)
    setOutline(null)
    setUpdatedAt('')
    onDraftIdChange?.('')
    setDraftId('')
    setMessages([])
    setIdea('')
    setContextSummary('')
    setLastPatch(null)
    setMissingQuestions([])
    setRefs([])
    setCards([])
    try {
      localStorage.removeItem(draftStorageKey)
      if (messagesStorageKey) localStorage.removeItem(messagesStorageKey)
      if (contextStorageKey) localStorage.removeItem(contextStorageKey)
    } catch {
      // ignore
    }
  }

  const clearChatHistory = async () => {
    if (busy) return
    if (!messages.length) return
    setConfirmModal({
      tone: 'default',
      title: '清空对话记录',
      message: '确定清空当前构思的对话记录吗？右侧大纲内容不会删除。',
      confirmLabel: '清空对话',
      onConfirm: async () => {
        setConfirmModal(null)
        setMessages([])
        setPendingAction(null)
        setIdea('')
        try {
          if (messagesStorageKey) localStorage.setItem(messagesStorageKey, '[]')
          if (draftId) {
            await saveOutlineDraftChat(draftId, {
              draft_id: draftId,
              messages: [],
              context_summary: contextSummary,
            })
          }
        } catch {
          // ignore
        }
      },
    })
  }

  const requestDraftSwitch = (nextId) => {
    const targetId = String(nextId || '').trim()
    if (!targetId || targetId === draftId) return
    const nextLabel = displayLabelForDraft(targetId) || targetId
    if (draftHasWorkInProgress) {
      setConfirmModal({
        tone: 'info',
        title: '切换构思',
        message: `当前构思已有编辑内容，切换后将加载「${nextLabel}」。当前内容已自动保存，是否继续？`,
        confirmLabel: '切换',
        onConfirm: () => {
          setConfirmModal(null)
          setDraftId(targetId)
        },
      })
      return
    }
    setDraftId(targetId)
  }

  const stopBrainstormPolling = () => {
    if (brainstormPollRef.current) {
      clearInterval(brainstormPollRef.current)
      brainstormPollRef.current = null
    }
  }

  const getStageLabel = useCallback((stageId) => {
    const sid = String(stageId || 'all')
    return STAGES.find((s) => s.id === sid)?.title || '全量维护'
  }, [STAGES])

  const applyMaintainStreamEvent = async (event, id, maintainMsgId) => {
    if (!mountedRef.current || !event || typeof event !== 'object' || !maintainMsgId) return

    if (event.type === 'thinking') {
      setMessages((prev) => prev.map((m) => (
        m.id === maintainMsgId ? { ...m, running: true } : m
      )))
      setTimeout(scrollIfPinned, 0)
      return
    }
    if (event.type === 'thinking_delta') {
      setMessages((prev) => prev.map((m) => (
        m.id === maintainMsgId
          ? { ...m, running: true, thinking: `${m.thinking || ''}${event.delta || ''}` }
          : m
      )))
      setTimeout(scrollIfPinned, 0)
      return
    }
    if (event.type === 'delta') {
      setMessages((prev) => prev.map((m) => (
        m.id === maintainMsgId
          ? { ...m, running: true, streamText: `${m.streamText || ''}${event.delta || ''}` }
          : m
      )))
      setTimeout(scrollIfPinned, 0)
      return
    }
    if (event.type === 'chating') {
      const finalMsg = event?.message?.message || ''
      setMessages((prev) => prev.map((m) => (
        m.id === maintainMsgId
          ? {
            ...m,
            running: false,
            applied: false,
            summary: String(finalMsg),
          }
          : m
      )))
      return
    }
    if (event.type === 'work') {
      const finalMsg = event?.message?.message || ''
      setMessages((prev) => prev.map((m) => (
        m.id === maintainMsgId
          ? {
            ...m,
            running: false,
            applied: true,
            summary: String(finalMsg),
          }
          : m
      )))
      setUpdatedAt(event.updated_at || '')
      try {
        const latest = await getOutlineDraftOutlineLatest(id)
        if (mountedRef.current) setOutline(latest?.data?.outline || null)
      } catch {
        if (mountedRef.current) setOutline(event?.message?.outline || null)
      }
      return
    }
    if (event.type === 'error') {
      setMessages((prev) => prev.map((m) => (
        m.id === maintainMsgId
          ? {
            ...m,
            running: false,
            applied: false,
            summary: event.message || '大纲维护失败',
          }
          : m
      )))
    }
  }

  const applyBrainstormEvent = async (event, id) => {
    if (!mountedRef.current || !event || typeof event !== 'object') return
    if (event.type === 'thinking') {
      setMessages((prev) => {
        if (!prev.length) return prev
        const copy = [...prev]
        const lastIdx = copy.length - 1
        const last = copy[lastIdx]
        if (!last || last.role !== 'assistant') return copy
        copy[lastIdx] = { ...last, status: 'thinking' }
        return copy
      })
      setTimeout(scrollIfPinned, 0)
      return
    }
    if (event.type === 'thinking_delta') {
      setMessages((prev) => {
        if (!prev.length) return prev
        const copy = [...prev]
        const lastIdx = copy.length - 1
        const last = copy[lastIdx]
        if (!last || last.role !== 'assistant') return copy
        copy[lastIdx] = {
          ...last,
          status: last?.content ? last.status : 'thinking',
          reasoning: `${last.reasoning || ''}${event.delta || ''}`,
        }
        setReasoningOpenMap((openPrev) => ({ ...openPrev, [lastIdx]: true }))
        return copy
      })
      setTimeout(scrollIfPinned, 0)
      return
    }
    if (event.type === 'delta') {
      setMessages((prev) => {
        if (!prev.length) return prev
        const copy = [...prev]
        const lastIdx = copy.length - 1
        const last = copy[lastIdx]
        if (!last || last.role !== 'assistant') return copy
        copy[lastIdx] = { ...last, status: 'streaming', content: `${last.content || ''}${event.delta || ''}` }
        return copy
      })
      setTimeout(scrollIfPinned, 0)
      return
    }
    if (event.type === 'chating') {
      const finalMsg = event?.message?.message || ''
      setMessages((prev) => {
        if (!prev.length) return prev
        const copy = [...prev]
        const lastIdx = copy.length - 1
        const last = copy[lastIdx]
        if (!last || last.role !== 'assistant') return copy
        copy[lastIdx] = {
          ...last,
          status: 'done',
          content: String(finalMsg),
          reasoning: String(event?.reasoning_content || last.reasoning || ''),
        }
        return copy
      })
      return
    }
    if (event.type === 'work') {
      const finalMsg = event?.message?.message || ''
      setMessages((prev) => {
        if (!prev.length) return prev
        const copy = [...prev]
        const lastIdx = copy.length - 1
        const last = copy[lastIdx]
        if (!last || last.role !== 'assistant') return copy
        copy[lastIdx] = {
          ...last,
          status: 'done',
          content: String(finalMsg),
          reasoning: String(event?.reasoning_content || last.reasoning || ''),
        }
        return copy
      })
      setUpdatedAt(event.updated_at || '')
      try {
        const latest = await getOutlineDraftOutlineLatest(id)
        if (mountedRef.current) setOutline(latest?.data?.outline || null)
      } catch {
        if (mountedRef.current) setOutline(event?.message?.outline || null)
      }
      return
    }
    if (event.type === 'error') {
      setError(event.message || '脑洞共创失败')
    }
  }

  const pollBrainstormStatusOnce = async (id) => {
    const st = await getOutlineDraftBrainstormStatus(id, brainstormSeqRef.current)
    const running = Boolean(st?.data?.running)
    const events = Array.isArray(st?.data?.events) ? st.data.events : []
    for (const event of events) {
      const seq = Number(event?.seq || 0)
      if (seq > brainstormSeqRef.current) brainstormSeqRef.current = seq
      await applyBrainstormEvent(event, id)
    }
    const lastEvent = st?.data?.last_event || {}
    if (!running && (lastEvent.type === 'work' || lastEvent.type === 'chating' || lastEvent.type === 'error')) {
      stopBrainstormPolling()
      if (mountedRef.current) setBusy(false)
    }
  }

  const startBrainstormPolling = async (id) => {
    await pollBrainstormStatusOnce(id)
    stopBrainstormPolling()
    brainstormPollRef.current = setInterval(() => {
      pollBrainstormStatusOnce(id).catch((e) => {
        stopBrainstormPolling()
        if (mountedRef.current) {
          setError(formatApiErrorMessage(e, '脑洞状态轮询失败'))
          setBusy(false)
        }
      })
    }, 650)
  }
  brainstormStartRef.current = startBrainstormPolling

  const runExecute = async (systemAction, { appendUserHint } = {}) => {
    const params = systemAction?.params || {}
    const userHint = String(appendUserHint || params.user_hint || '').trim()
    if (!userHint || busy) return
    setBusy(true)
    setError('')
    setLastPatch(null)
    setMissingQuestions([])

    try {
      const id = await ensureDraft()
      rememberDraftId(id)
      const stage = params.stage || 'all'
      const maintainMsgId = `maintain-${Date.now()}`
      setMessages((prev) => [...prev, {
        id: maintainMsgId,
        kind: 'maintain_stream',
        running: true,
        stage,
        stageLabel: getStageLabel(stage),
        userHint,
        thinking: '',
        streamText: '',
        summary: '',
        applied: false,
      }])
      setTimeout(forceScrollToBottom, 0)
      try { executeStopRef.current?.() } catch { /* noop */ }

      executeStopRef.current = executeOutlineMaintain({
        draftId: id,
        systemAction: {
          params: {
            stage,
            user_hint: userHint,
            mode: params.mode || 'maintain',
          },
        },
        contextSummary: contextSummary,
        referenceMaterials: refs,
        novelName: inferredNovelName,
        onEvent: async (event) => {
          await applyMaintainStreamEvent(event, id, maintainMsgId)
          if (event.type === 'work' || event.type === 'chating' || event.type === 'error') {
            setBusy(false)
          }
        },
        onError: (e) => {
          if (e?.name !== 'AbortError') {
            setError(e?.message || '大纲维护失败')
          }
          setBusy(false)
        },
      })
    } catch (e) {
      setError(formatApiErrorMessage(e, '大纲维护失败'))
      setBusy(false)
    }
  }

  const runAgentChat = async (text) => {
    const content = String(text || '').trim()
    if (!content || busy) return
    setBusy(true)
    setError('')
    setPendingAction(null)

    try {
      const id = await ensureDraft()
      rememberDraftId(id)
      const userId = `u-${Date.now()}`
      const asstId = `a-${Date.now()}`
      const nextMessages = [
        ...messages,
        { id: userId, role: 'user', content },
        { id: asstId, role: 'assistant', content: '', status: 'thinking' },
      ]
      setMessages(nextMessages)
      setIdea('')
      setTimeout(forceScrollToBottom, 0)
      try { agentStopRef.current?.() } catch { /* noop */ }

      const chatHistory = nextMessages
        .filter((m) => !m.kind && (m.role === 'user' || m.role === 'assistant'))
        .slice(0, -1)
        .map((m) => ({ role: m.role, content: m.content }))

      const agentRawRef = { current: '' }
      agentStopRef.current = sseOutlineDraftAgentChat(
        {
          draft_id: id,
          message: content,
          history: chatHistory,
          context_summary: contextSummary,
          novel_name: inferredNovelName,
        },
        (event) => {
          const patchAssistant = (patch) => {
            setMessages((prev) => {
              const copy = [...prev]
              const last = copy[copy.length - 1]
              if (!last || last.role !== 'assistant' || last.kind) return copy
              copy[copy.length - 1] = {
                ...last,
                status: 'streaming',
                ...patch,
              }
              return copy
            })
            scrollIfPinned()
          }
          if (event.type === 'display_delta') {
            const piece = event.delta || ''
            if (!piece) return
            setMessages((prev) => {
              const copy = [...prev]
              const last = copy[copy.length - 1]
              if (!last || last.role !== 'assistant' || last.kind) return copy
              copy[copy.length - 1] = {
                ...last,
                status: 'streaming',
                content: `${last.content || ''}${piece}`,
              }
              return copy
            })
            scrollIfPinned()
          } else if (event.type === 'thinking' || event.type === 'thinking_delta') {
            setMessages((prev) => {
              const copy = [...prev]
              const last = copy[copy.length - 1]
              if (!last || last.role !== 'assistant' || last.kind) return copy
              copy[copy.length - 1] = { ...last, status: 'thinking' }
              return copy
            })
            setTimeout(scrollIfPinned, 0)
          } else if (event.type === 'delta') {
            agentRawRef.current += (event.delta || '')
            const raw = agentRawRef.current
            const extracted = extractStreamingAgentMessage(raw)
            const patch = { streamRaw: raw }
            if (extracted) patch.content = extracted
            patchAssistant(patch)
          } else if (event.type === 'message') {
            const display = event.message || ''
            setMessages((prev) => {
              const copy = [...prev]
              const last = copy[copy.length - 1]
              if (!last || last.role !== 'assistant') return copy
              copy[copy.length - 1] = {
                ...last,
                status: 'done',
                content: String(display),
                streamRaw: '',
              }
              return copy
            })
            const sa = event.system_action
            const aa = event.agent_action || {}
            if (sa?.action === 'maintain_outline') {
              setPendingAction({
                system_action: sa,
                confirmTitle: aa.confirm_title || '维护大纲',
                confirmSummary: aa.confirm_summary || `将维护：${OUTLINE_STAGE_FIELD_MAP[sa.params?.stage || 'all']?.join('、') || '全部字段'}`,
              })
            }
            setBusy(false)
          } else if (event.type === 'error') {
            setError(event.message || 'Agent 对话失败')
            setBusy(false)
          }
        },
        (e) => {
          if (e?.name !== 'AbortError') setError(e?.message || 'Agent 对话失败')
          setBusy(false)
        },
      )
    } catch (e) {
      setError(formatApiErrorMessage(e, 'Agent 对话失败'))
      setBusy(false)
    }
  }

  const onAgentSend = () => {
    const content = String(idea || '').trim()
    if (!content || busy) return
    runAgentChat(content)
  }

  const handleOutlineQuickAction = (item) => {
    if (!item || busy) return
    const prompt = String(item.prompt || '').trim()
    if (!prompt) return
    setIdea(prompt)
  }

  const confirmPendingAction = async () => {
    if (!pendingAction?.system_action) return
    const sa = pendingAction.system_action
    setPendingAction(null)
    await runExecute(sa)
  }

  const onPasteOutlineSubmit = async () => {
    const text = pasteOutline.trim()
    if (!text || busy) return
    const prompt = [
      '请将以下大纲文本整理并写入右侧标准大纲结构（补全缺失字段，保留原意，不要整份覆盖已有精修内容）：',
      '',
      text,
    ].join('\n')
    setPasteOutline('')
    await runExecute({ params: { stage: 'all', user_hint: prompt, mode: 'maintain' } })
  }

  useEffect(() => {
    if (!draftId || effectiveMode !== 'brainstorm') return
    let cancelled = false
    const resume = async () => {
      try {
        const st = await getOutlineDraftBrainstormStatus(draftId, brainstormSeqRef.current)
        if (cancelled || !mountedRef.current) return
        if (st?.data?.running) {
          setBusy(true)
          await brainstormStartRef.current?.(draftId)
        }
      } catch {
        // ignore
      }
    }
    resume()
    return () => { cancelled = true }
  }, [draftId, effectiveMode])

  const _runStageAutofill = async () => {
    await runExecute({
      params: {
        stage: 'all',
        user_hint: '请全量维护并优化最终大纲：优先补齐缺失字段，保持最小可合并 patch；如果信息不足，把关键缺口写进 message（<=3 条）。',
        mode: 'maintain',
      },
    })
  }

  const _gotoNextStage = () => {
    const idx = STAGES.findIndex((s) => s.id === stage)
    const next = STAGES[Math.min(STAGES.length - 1, Math.max(0, idx + 1))]
    if (next) setStage(next.id)
  }

  const handleRefFiles = async (evt) => {
    const files = Array.from(evt.target.files || [])
    if (files.length === 0) return
    const next = []
    for (const f of files) {
      try {
        const content = await readTextFile(f)
        if (content.trim()) next.push({ name: f.name, content })
      } catch {
        // ignore
      }
    }
    if (next.length > 0) setRefs((prev) => [...prev, ...next])
    evt.target.value = ''
  }

  const removeRef = (name) => setRefs((prev) => prev.filter((x) => x.name !== name))

  const onDeconstructRun = async () => {
    if (busy || refs.length === 0) return
    setBusy(true)
    setError('')
    setCards([])
    setLastPatch(null)
    setMissingQuestions([])
    try {
      const id = await ensureDraft()
      rememberDraftId(id)
      const stream = sseOutlineDraftDeconstruct(
        {
          draft_id: id,
          context_summary: contextSummary,
          novel_name: inferredNovelName,
          reference_materials: refs,
        },
        (event) => {
          if (event.type === 'chating') {
            // deconstruct 理论上不会闲聊，但协议保持一致
            setBusy(false)
          } else if (event.type === 'work') {
            setUpdatedAt(event.updated_at || '')
            ;(async () => {
              try {
                const latest = await getOutlineDraftOutlineLatest(id)
                setOutline(latest?.data?.outline || null)
              } catch {
                setOutline(event?.message?.outline || null)
              }
            })()
            setBusy(false)
          } else if (event.type === 'error') {
            setError(event.message || '拆书失败')
            setBusy(false)
          }
        },
        (e) => {
          setError(e.message)
          setBusy(false)
        }
      )
      await stream.promise
    } catch (e) {
      setError(formatApiErrorMessage(e, '拆书失败'))
      setBusy(false)
    }
  }

  const patchPreview = useMemo(() => safeJsonPreview(lastPatch || {}), [lastPatch])

  const _draftLabel = draftId ? draftId.replace(/^d_/, '').slice(0, 16) : ''

  return (
    <div className={`q-brainstorm-panel outline-workbench-panel ${embedded ? 'outline-workbench-panel--embedded' : ''}`}>
      {!embedded && (
      <div className="outline-workbench-hero">
        <div className="outline-workbench-hero-left">
          <h3 className="outline-workbench-title">实时共创大纲</h3>
          <p className="outline-workbench-sub">
            左侧对话/拆书驱动，右侧即时渲染<strong>可读大纲</strong>。
          </p>
          <div className="outline-workbench-flow" aria-label="分块进度">
            {STAGES.map((s, idx) => {
              const done = Boolean(stageProgress.map?.[s.id])
              const cls = done ? 'done' : stage === s.id ? 'current' : 'todo'
              return (
                <div key={s.id} style={{ display: 'contents' }}>
                  <button
                    type="button"
                    className={`outline-flow-step ${cls}`}
                    onClick={() => setStage(s.id)}
                    disabled={busy}
                    title={s.desc}
                  >
                    <span className="outline-flow-idx" aria-hidden>{s.icon || idx + 1}</span>
                    <span className="outline-flow-text">
                      <strong>{s.title}</strong>
                      <small>{done ? '已完成' : stage === s.id ? '进行中' : '待补全'}</small>
                    </span>
                  </button>
                  {idx !== STAGES.length - 1 && <span className="outline-flow-connector" aria-hidden />}
                </div>
              )
            })}
            <span className="outline-flow-progress" aria-hidden>
              {stageProgress.ratio}%
            </span>
          </div>
        </div>
        <div className="outline-workbench-hero-right">
          {!isLocked && (
            <div className="q-mode-bar" role="tablist" aria-label="共创方式">
              <div className="q-mode-track">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'brainstorm'}
                  className={`q-mode-btn ${mode === 'brainstorm' ? 'active' : ''}`}
                  onClick={() => setMode('brainstorm')}
                  disabled={busy}
                >
                  <span className="q-mode-icon">✦</span>
                  <span className="q-mode-text">
                    <span className="q-mode-title">脑洞共创</span>
                    <span className="q-mode-sub">对话式维护最终大纲</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'deconstruct'}
                  className={`q-mode-btn ${mode === 'deconstruct' ? 'active' : ''}`}
                  onClick={() => setMode('deconstruct')}
                  disabled={busy}
                >
                  <span className="q-mode-icon">▦</span>
                  <span className="q-mode-text">
                    <span className="q-mode-title">智能拆书</span>
                    <span className="q-mode-sub">上传TXT，结构迁移到大纲</span>
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      )}

      {embedded && effectiveMode === 'brainstorm' && (
        <div className="outline-workbench-embedded-flow" aria-label="共创分块进度">
          {STAGES.map((s, idx) => {
            const done = Boolean(stageProgress.map?.[s.id])
            const cls = done ? 'done' : stage === s.id ? 'current' : 'todo'
            return (
              <div key={s.id} style={{ display: 'contents' }}>
                <button
                  type="button"
                  className={`outline-flow-step ${cls}`}
                  onClick={() => setStage(s.id)}
                  disabled={busy}
                  title={s.desc}
                >
                  <span className="outline-flow-idx" aria-hidden>{s.icon || idx + 1}</span>
                  <span className="outline-flow-text">
                    <strong>{s.title}</strong>
                    <small>{done ? '已完成' : stage === s.id ? '进行中' : '待补全'}</small>
                  </span>
                </button>
                {idx !== STAGES.length - 1 && <span className="outline-flow-connector" aria-hidden />}
              </div>
            )
          })}
          <span className="outline-flow-progress" aria-hidden>{stageProgress.ratio}%</span>
        </div>
      )}

      <div className="outline-workbench-toolbar">
        <div className="outline-workbench-toolbar-left">
          {onCancel && !embedded && (
            <button type="button" className="btn-primary" onClick={onCancel} style={{ minWidth: 140 }}>
              ← 返回问卷
            </button>
          )}
          
          <button type="button" className="btn-ghost" onClick={handleNewDraftSession} disabled={busy || saving}>
            新建草案会话
          </button>
          {leadVariant === 'deconstruct' && (
            <label className="btn-ghost q-ref-upload">
              📎 上传参考 TXT
              <input type="file" accept=".txt,text/plain" multiple onChange={handleRefFiles} style={{ display: 'none' }} />
            </label>
          )}
          <button
            type="button"
            className="btn-ghost"
            onClick={handleDeleteCurrentDraft}
            disabled={busy || saving || !hasDraft}
            title="删除当前构思（会删除本地聊天/大纲文件）"
          >
            删除当前构思
          </button>
          <button type="button" className="btn-ghost" onClick={clearCurrentMode} disabled={busy && !hasDraft}>
            一键清空
          </button>
          {effectiveMode === 'brainstorm' && embedded && (
            <div className="outline-workbench-agent-hint">
              大纲 Agent 默认<strong>全量维护</strong>；仅当你明确说「只改卷结构/人物/金手指」等才会局部维护。
            </div>
          )}
        </div>
        <div className="outline-workbench-toolbar-right">
          <label className="outline-workbench-bookname">
            <span>切换构思</span>
            <select
              value={recentDrafts.some((d) => d.id === draftId) ? draftId : ''}
              onChange={(e) => {
                const nextId = String(e.target.value || '').trim()
                if (!nextId) return
                requestDraftSwitch(nextId)
              }}
              disabled={busy || saving || recentDrafts.length === 0}
              title="切换到已有的草案会话"
            >
              <option value="">{recentDrafts.length ? '选择一个草案会话…' : '暂无草案会话'}</option>
              {recentDrafts.map((d) => (
                <option key={d.id} value={d.id} title={d.id}>{d.label}</option>
              ))}
            </select>
          </label>
          {/* <span className="outline-workbench-bookname" style={{ opacity: 0.85 }}>
            <span>当前书名</span>
            <span style={{ padding: '8px 10px', display: 'inline-block' }}>{inferredNovelName || '（未命名）'}</span>
          </span> */}
        </div>
      </div>

      {refs.length > 0 && (
        <div className="q-ref-list outline-workbench-ref-list">
          {refs.map((rf) => (
            <span key={rf.name} className="q-ref-chip">
              📄 {rf.name}
              <button type="button" onClick={() => removeRef(rf.name)} disabled={busy}>×</button>
            </span>
          ))}
        </div>
      )}

      <ResizableSplitLayout
        className="outline-workbench-body outline-split-layout"
        storageKey={`outlineWorkbench:split:${effectiveMode}`}
        defaultLeftFr={1}
        defaultRightFr={1.2}
        left={(
        <div className="outline-workbench-col outline-workbench-col-chat">
          <div className="outline-workbench-pane outline-workbench-pane--chat">
            <div className="outline-workbench-pane-head">
              <div className="outline-workbench-pane-title-row">
                <div className="outline-workbench-pane-title">
                  <span className="outline-workbench-pane-icon" aria-hidden>◇</span>
                  {effectiveMode === 'brainstorm' ? '对话区' : '拆书区'}
                </div>
                {effectiveMode === 'brainstorm' && messages.length > 0 && (
                  <button
                    type="button"
                    className="btn-ghost outline-chat-clear-btn"
                    onClick={clearChatHistory}
                    disabled={busy}
                    title="清空当前构思的对话记录（大纲保留）"
                  >
                    清空对话
                  </button>
                )}
              </div>
              <p className="outline-workbench-pane-desc">
                {effectiveMode === 'brainstorm' ? (
                  <>
                    <span className="outline-stage-now">
                      当前步骤：<b>{stageGuide.title}</b>
                      {stageGuide.desc ? <span className="outline-stage-now-sub"> · {stageGuide.desc}</span> : null}
                    </span>
                    {/* {Array.isArray(stageGuide.tips) && stageGuide.tips.length > 0 && (
                      <span className="outline-stage-tips">
                        {stageGuide.tips.map((t, i) => (
                          <span key={i} className="outline-stage-tip">{t}</span>
                        ))}
                      </span>
                    )} */}
                  </>
                ) : (
                  '上传参考 TXT，提炼结构规律并写回右侧大纲。'
                )}
              </p>
            </div>
            <div className="outline-workbench-pane-body outline-workbench-pane-body--chat">
          {effectiveMode === 'brainstorm' ? (
            leadVariant === 'paste' && messages.length === 0 ? (
              <div className="outline-import-paste-panel q-step-reveal">
                <div className="outline-empty-guide-title">粘贴你的大纲</div>
                <p className="outline-empty-guide-lead">
                  支持任意格式的大纲、设定集或 bullet 列表。AI 会整理成右侧的标准结构，之后仍可在对话里继续修改。
                </p>
                <textarea
                  placeholder="在此粘贴大纲全文…"
                  value={pasteOutline}
                  onChange={(e) => setPasteOutline(e.target.value)}
                  disabled={busy}
                />
                <div className="outline-import-paste-actions">
                  <span className="outline-import-paste-hint">建议一次粘贴完整大纲；过长内容可拆成多段依次解析。</span>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={onPasteOutlineSubmit}
                    disabled={!pasteOutline.trim() || busy}
                  >
                    {busy ? '解析中…' : '解析并导入 →'}
                  </button>
                </div>
              </div>
            ) : (
            <div className="outline-chat-stack">
              <div className="q-brainstorm-log outline-chat-log" ref={logRef}>
                {messages.length === 0 ? (
                  <div className="outline-empty-guide q-step-reveal">
                    <div className="outline-empty-guide-title">从这里开始</div>
                    <p className="outline-empty-guide-lead">一句话说清楚：主角开局处境、世界规则、以及你想让读者爽到什么。</p>
                    <ol className="outline-empty-guide-steps">
                      <li><span>①</span> 先发一条总脑洞（类型、禁忌、目标读者）</li>
                      <li><span>②</span> 看右侧「双核心」是否亮起：全书故事 + 卷结构</li>
                      <li><span>③</span> 用追问补洞（人物名、力量细节、卷名等）</li>
                    </ol>
                  </div>
                ) : (
                  messages.map((m, idx) => {
                    if (m.kind === 'maintain_stream') {
                      return (
                        <div key={m.id || idx} className="q-chat-row assistant outline-chat-maintain-row">
                          <OutlineMaintainStreamCard message={m} />
                        </div>
                      )
                    }
                    const isStreamingAssistant = busy
                      && idx === messages.length - 1
                      && m.role === 'assistant'
                      && m.status === 'streaming'
                    const isPendingAssistant = busy
                      && idx === messages.length - 1
                      && m.role === 'assistant'
                      && (m.status === 'thinking' || m.status === 'streaming')
                    const jsonTail = isStreamingAssistant
                      ? extractWorkbenchAgentStreamTail(m.streamRaw || '')
                      : ''
                    return (
                      <div key={m.id || idx} className={`q-chat-row ${m.role}`}>
                        <div className="q-chat-bubble">
                          <div className="q-chat-role">{m.role === 'user' ? '你' : 'AI 助手'}</div>
                          <div className="q-chat-content">
                            {m.role === 'assistant' ? (
                              <>
                                {m.content ? (
                                  <OutlineAgentMarkdown
                                    text={m.content}
                                    streaming={m.status === 'streaming'}
                                  />
                                ) : isPendingAssistant ? (
                                  <span className="q-chat-typing"><i /><i /><i /></span>
                                ) : null}
                                {isStreamingAssistant && m.content && !jsonTail && (
                                  <div className="agent-msg__json-pending">
                                    <span className="gen-spinner" aria-hidden />
                                    正在生成调度 JSON…
                                  </div>
                                )}
                                {jsonTail ? (
                                  <OutlineAgentJsonStreamLive
                                    streamRaw={m.streamRaw || ''}
                                    running={isStreamingAssistant}
                                  />
                                ) : null}
                              </>
                            ) : (
                              m.content
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
              <div className="q-brainstorm-actions outline-chat-actions">
                <div className="outline-chat-quick">
                  <span className="outline-chat-quick-label">快捷指令</span>
                  <div className="agent-chat__quick-strip" role="list">
                    {OUTLINE_AGENT_QUICK.map((q) => (
                      <button
                        key={q.key}
                        type="button"
                        className="agent-chat__quick-chip"
                        role="listitem"
                        disabled={busy}
                        title={q.prompt || q.label}
                        onClick={() => handleOutlineQuickAction(q)}
                      >
                        <span className="agent-chat__quick-chip-icon" aria-hidden>{q.icon}</span>
                        <span className="agent-chat__quick-chip-label">{q.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
                {pendingAction && (
                  <AgentActionConfirm
                    title={pendingAction.confirmTitle}
                    summary={pendingAction.confirmSummary}
                    confirmLabel="确认执行"
                    cancelLabel="继续聊"
                    autoCountdownSeconds={AGENT_CONFIRM_COUNTDOWN_SEC}
                    onConfirm={confirmPendingAction}
                    onCancel={() => setPendingAction(null)}
                  />
                )}
                <textarea
                  rows={3}
                  placeholder="描述你想修改的内容；Agent 理解后会给出执行确认（Enter 发送，Shift+Enter 换行）"
                  value={idea}
                  onChange={(e) => setIdea(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      onAgentSend()
                    }
                  }}
                  disabled={busy}
                />
                <div className="q-brainstorm-btns">
                  <span className="outline-chat-hint">↵ 发送 · Shift+↵ 换行 · 快捷指令填入输入框后请自行发送</span>
                  <button type="button" className="btn-primary" onClick={onAgentSend} disabled={!idea.trim() || busy}>
                    {busy ? '处理中...' : '发送 →'}
                  </button>
                </div>
              </div>
            </div>
            )
          ) : (
            <div className="q-paste-panel q-step-reveal outline-deconstruct-panel">
              <div className="q-paste-panel-head">
                <h3 className="q-paste-panel-title">智能拆书</h3>
                <p className="q-paste-hint">上传 TXT 后点击&quot;开始拆书&quot;，AI 会提炼结构型规律并更新最终大纲。</p>
              </div>
              <div className="outline-deconstruct-actions">
                <button type="button" className="btn-primary" onClick={onDeconstructRun} disabled={busy || refs.length === 0}>
                  {busy ? '拆书中...' : '开始拆书 →'}
                </button>
                <span className="outline-deconstruct-count">已选 {refs.length} 个文本</span>
              </div>
              {cards.length > 0 && (
                <div className="outline-deconstruct-cards">
                  <div className="outline-deconstruct-cards-title">拆书观察卡片</div>
                  {cards.map((c) => (
                    <div key={c.id || c.title} className="outline-kv-card outline-deconstruct-card">
                      <div className="outline-kv-title">{c.title || '拆书观察点'}</div>
                      {c.insight && <p className="outline-kv-body">{c.insight}</p>}
                      {c.migration && <p className="outline-kv-body"><b>迁移：</b>{c.migration}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {(missingQuestions?.length > 0 || (patchPreview && patchPreview.trim() !== '{}')) && (
            <div className="outline-side-notes">
              {missingQuestions?.length > 0 && (
                <div className="outline-missing-panel">
                  <div className="outline-missing-panel-title">🤔 AI 待确认的关键问题</div>
                  <ul className="outline-missing-panel-list">
                    {missingQuestions.map((q, i) => <li key={i}>{q}</li>)}
                  </ul>
                </div>
              )}
              {patchPreview && patchPreview.trim() !== '{}' && (
                <details className="outline-patch-details">
                  <summary>查看本轮 patch JSON</summary>
                  <pre className="q-paste-area outline-patch-json">{patchPreview}</pre>
                </details>
              )}
            </div>
          )}
            </div>
          </div>
        </div>
        )}
        right={(
        <div className="outline-workbench-col outline-workbench-col-preview">
          <div className="outline-workbench-pane outline-workbench-pane--preview">
            <div className="outline-workbench-pane-head">
              <div className="studio-preview-head-row">
                <div className="studio-preview-head-main">
                  <div className="outline-workbench-pane-title">
                    <span className="outline-workbench-pane-icon outline-workbench-pane-icon--doc" aria-hidden>▤</span>
                    大纲预览
                  </div>
                  <p className="outline-workbench-pane-desc">
                    与 outline_agent 字段一一对应；<strong>双击</strong>编辑书名与字段，各块右上角 <strong>AI 填写 ✦</strong> 维护整块。
                  </p>
                </div>
                {embedded && onSuccess ? (
                  <div className="studio-preview-head-actions">
                    <NovelCreateAction
                      outline={outline}
                      busy={busy || saving}
                      onSuccess={onSuccess}
                      onProgressChange={onProgressChange}
                    />
                  </div>
                ) : null}
              </div>
            </div>
            <div className="outline-workbench-pane-body outline-workbench-pane-body--scroll">
              <OutlinePreviewWithAi
                outline={outline}
                onOutlineChange={draftId ? handlePreviewOutlineChange : undefined}
                draftId={draftId}
                onEnsureDraft={ensureDraft}
                onDraftIdChange={onDraftIdChange}
                novelName={inferredNovelName}
                contextSummary={contextSummary}
                referenceMaterials={refs}
              />
            </div>
          </div>
        </div>
        )}
      />

      <StudioConfirmModal
        open={Boolean(confirmModal)}
        title={confirmModal?.title}
        message={confirmModal?.message}
        detail={confirmModal?.detail}
        tone={confirmModal?.tone || 'default'}
        confirmLabel={confirmModal?.confirmLabel || '确定'}
        cancelLabel={confirmModal?.cancelLabel || '取消'}
        onConfirm={confirmModal?.onConfirm}
        onCancel={() => setConfirmModal(null)}
        busy={busy || saving}
      />
    </div>
  )
}
