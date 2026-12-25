import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  clearWorkbenchChapterChat,
  clearWorkbenchMemoryChat,
  clearWorkbenchPlanChat,
  clearWorkbenchStateChat,
  getWorkbenchChapterChat,
  getWorkbenchMemoryChat,
  getWorkbenchPlanChat,
  getWorkbenchStateChat,
  saveWorkbenchChapterChat,
  saveWorkbenchMemoryChat,
  saveWorkbenchPlanChat,
  saveWorkbenchStateChat,
  sseWorkbenchChat,
} from '../../api'
import {
  BOOK_AGENTS,
  buildEffectiveAgentMapFromStore,
  formatSystemActionAgentError,
  getAgentReadiness,
  getSystemActionAgentReadiness,
  getWorkbenchScopeAgent,
} from '../../bookAgents'
import {
  appendExecutionMemory,
  buildChatHistoryForAgent,
  buildPlanDiscussionContext,
  countEntityFieldLeaves,
  countEntityEnrichTableRows,
  DEFAULT_NEIGHBOR_CONTEXT_CONFIG,
  enrichPlanUserHint,
  enrichStructurePlanUserHint,
  ensurePlotPlanScope,
  findLatestPendingEntityEnrich,
  formatEntityContextRange,
  formatNeighborContextMeta,
  formatPlanFields,
  formatEntityPatchForChat,
  formatStateUpdateForChat,
  freezeEntityEnrichStreamMessage,
  freezeEntityPatchStreamMessage,
  freezePlanStreamMessage,
  freezeStateStreamMessage,
  freezeTraceReviewStreamMessage,
  freezeTracePatchSuggestStreamMessage,
  isAffirmativeUserMessage,
  isEntityPatchApplyIntent,
  neighborContextConfigForApi,
  normalizeNeighborContextConfig,
  normalizeAgentMeta,
  parseEntityEnrichSuggestionsDetailed,
  resolvePlanSystemAction,
  resolveStreamDisplay,
  taskLabel,
  validateEntityPatchTarget,
  validateTracePatchTarget,
} from '../../workbenchAgentUtils'
import {
  buildWorkbenchSessionPayload,
  pickChatHistoryForRestore,
  restoreWorkbenchSession,
} from '../../workbenchChatPersist'
import {
  buildPlanEmptyHint,
  buildPlanQuickActions,
  buildPlanSessionSaveBody,
  checkPlanSessionScopeMismatch,
  planSessionMemoryKey,
  resolvePlanSessionTarget,
} from '../../workbenchPlanSession.jsx'
import {
  buildMemoryEmptyHint,
  buildMemorySessionSaveBody,
  memorySessionMemoryKey,
  resolveMemorySessionTarget,
} from '../../workbenchMemorySession.jsx'
import {
  buildStateEmptyHint,
  buildStateSessionSaveBody,
  resolveStateSessionTarget,
  stateSessionMemoryKey,
} from '../../workbenchStateSession.jsx'
import { executePlanSystemAction, executeScopedSystemAction, systemActionTask } from '../../workbenchSystemActions'
import NeighborContextPicker from './NeighborContextPicker'
import EntityContextSpanPicker from './EntityContextSpanPicker'
import AgentActionConfirm, { AGENT_CONFIRM_COUNTDOWN_SEC } from './AgentActionConfirm'
import AgentChat from './AgentChat'
import { patchListItemById } from '../../utils/streamingState'

const SCOPE_TITLE = {
  chapter: '正文 Agent',
  plan: '规划 Agent',
  state: '状态 Agent',
  memory: '记忆 Agent',
}

const SCOPE_PLACEHOLDER = {
  chapter: '描述任意正文相关需求…',
  plan: '描述规划任务：梳理卷/块、分块设计、修改规划…',
  state: '审阅或补录本章状态追踪（非实体卡片）…',
  memory: '补全实体卡片、查一致性、刷新状态…',
}

const SCOPE_QUICK_ACTIONS = {
  state: [
    { key: 'verify-trace', label: '追踪完整性', icon: '🔍', taskHint: 'trace_review' },
    { key: 'patch-suggest', label: '补录建议', icon: '🩹', taskHint: 'trace_patch_suggest' },
    { key: 'state_update', label: '状态更新', icon: '📊', taskHint: 'state_update' },
  ],
  memory: [
    { key: 'enrich', label: '分析补全', icon: '🧩', taskHint: 'entity_patch' },
    { key: 'consistency', label: '一致性', icon: '⚖', taskHint: 'consistency_check' },
    { key: 'refresh-state', label: '刷新状态', icon: '🔄', taskHint: '' },
  ],
}

const SCOPE_QUICK_PROMPT = {
  'verify-trace': '审阅本章 state_traces 是否完整，对照正文与剧情规划指出遗漏（不涉及实体卡片）。',
  'patch-suggest': '请调度 trace_patch_suggest 系统工作流，对照本章正文与规划生成结构化补录建议；我在工作空间气泡中确认后再落盘。',
  state_update: '重跑本章状态更新工作流，刷新 state_traces 追踪记录。',
  enrich: '请基于当前中间栏选中的实体（以 context.实体ID 为准），调度 entity_enrich 工作流，'
    + '对照出场章及前文正文分析需要补全/修正的字段；分析完成后请等待我确认再调度 entity_patch 落盘，'
    + '务必使用 context.实体ID，禁止延用对话历史里的旧 entity_id。'
    + '（我可在工作空间气泡点「确认落盘」，或回复「确认」）',
  consistency: '请检查该实体设定是否前后一致，列出不一致点。',
}

function cancelledExecutionError() {
  const error = new Error('操作已停止')
  error.cancelled = true
  return error
}

function isStateTraceAnalysisTask(taskHint, msg) {
  const hint = String(taskHint || '').trim()
  if (hint === 'trace_review' || hint === 'trace_patch' || hint === 'trace_patch_suggest') return true
  const text = String(msg || '').trim()
  return /审阅|补录|state_traces|追踪是否|追踪完整性|追踪补录|状态追踪是否/.test(text)
}

/** 流式系统工作流：Agent 返回 ready 后直接执行，不再弹二次确认条 */
const STREAM_PIPELINE_ACTIONS = new Set([
  'trace_review',
  'trace_patch_suggest',
  'state_update',
  'entity_enrich',
  'entity_patch',
])

function isTracePatchApplyIntent(text) {
  const s = String(text || '').trim()
  if (!s || s.length > 24) return false
  return /^(补录|补录建议|确认落盘|按建议补录|按建议落盘|生成补录建议)[。.!！?？~\s]*$/i.test(s)
}

function upsertHistoryMessage(setter, id, msg) {
  setter((p) => {
    const idx = p.findIndex((m) => m.id === id)
    if (idx < 0) return [...p, { ...msg, id }]
    const next = p.slice()
    next[idx] = { ...next[idx], ...msg, id }
    return next
  })
}

export default function ScopedAgentChat({
  novelName,
  scope = 'plan',
  title,
  subtitle,
  chapterNum = null,
  volKey = null,
  blockIndex = null,
  selectedChapter = null,
  latestChapter = null,
  chapterGate = null,
  basePlanDraft = null,
  entityId = null,
  entityType = null,
  entityCard = null,
  memEntityType = null,
  onPlanUpdated,
  onOutlineUpdate,
  onVolumeOutlineUpdate,
  onVolumesRemoved,
  onBlockOutlineUpdate,
  onPrepareStateUpdate,
  onStateUpdateDone,
  onStateUpdateError,
  onPrepareTraceReview,
  onAgentTracePatch,
  onAgentEntityPatch,
  onScopedDataRefresh,
  onApplyPlanFields,
  agentMaps,
  quickActions: customQuickActions,
  emptyHint,
  agentPromptRequest = null,
}) {
  const [history, setHistory] = useState([])
  const [busy, setBusy] = useState(false)
  const [activeTask, setActiveTask] = useState(null)
  const [pendingAction, setPendingAction] = useState(null)
  const [chatInput, setChatInput] = useState('')
  const [pendingTaskHint, setPendingTaskHint] = useState('')
  const [executing, setExecuting] = useState(false)
  const [loadedPlanContext, setLoadedPlanContext] = useState(null)
  const [neighborContextConfig, setNeighborContextConfig] = useState(
    () => ({ ...DEFAULT_NEIGHBOR_CONTEXT_CONFIG }),
  )
  const [neighborPickerOpen, setNeighborPickerOpen] = useState(false)
  const [entityContextPickerOpen, setEntityContextPickerOpen] = useState(false)
  const [entityContextPrevSpan, setEntityContextPrevSpan] = useState(2)
  const [retryPlanAction, setRetryPlanAction] = useState(null)
  const [steps, setSteps] = useState([])
  const [tracePatchApplyBusyId, setTracePatchApplyBusyId] = useState('')
  const [entityPatchApplyBusyId, setEntityPatchApplyBusyId] = useState('')
  const [sessionSaveError, setSessionSaveError] = useState('')
  const stopRef = useRef(null)
  const structureStopRef = useRef(null)
  const streamEpochRef = useRef(0)
  const persistQueueRef = useRef(new Map())
  const seqRef = useRef(0)
  const lastSendTextRef = useRef('')
  const activePlanMsgIdRef = useRef(null)
  const activeStructureMsgIdRef = useRef(null)
  const activeStateMsgIdRef = useRef(null)
  const activeTraceReviewMsgIdRef = useRef(null)
  const activeTracePatchSuggestMsgIdRef = useRef(null)
  const activeEntityEnrichMsgIdRef = useRef(null)
  const activeEntityPatchMsgIdRef = useRef(null)
  const lastStateHintRef = useRef('')
  const persistTimerRef = useRef(null)
  const loadedCtxKeyRef = useRef('')
  const persistSkipRef = useRef(false)
  const sessionStoreRef = useRef({})
  const prevCtxRef = useRef({
    novel: '', scope: '', chapter: null, sessionKey: '', focusKey: '',
  })
  const historyRef = useRef(history)
  const basePlanDraftRef = useRef(basePlanDraft)
  const persistSnapshotRef = useRef({})

  useEffect(() => {
    historyRef.current = history
  }, [history])

  useEffect(() => {
    persistSnapshotRef.current = {
      history,
      chatInput,
      pendingTaskHint,
      loadedPlanContext,
      neighborContextConfig,
      seq: seqRef.current,
    }
  }, [history, chatInput, pendingTaskHint, loadedPlanContext, neighborContextConfig])

  useEffect(() => {
    basePlanDraftRef.current = basePlanDraft
  }, [basePlanDraft])

  const realChapter = selectedChapter || chapterNum
  const scopedChapter = realChapter || latestChapter
  const planSessionTarget = useMemo(
    () => (scope === 'plan' ? resolvePlanSessionTarget(volKey, blockIndex, selectedChapter) : null),
    [scope, volKey, blockIndex, selectedChapter],
  )
  const stateSessionTarget = useMemo(
    () => (scope === 'state' ? resolveStateSessionTarget(volKey) : null),
    [scope, volKey],
  )
  const memorySessionTarget = useMemo(
    () => (scope === 'memory' && novelName ? resolveMemorySessionTarget(novelName) : null),
    [scope, novelName],
  )
  const planMemoryKey = useMemo(
    () => (planSessionTarget ? planSessionMemoryKey(novelName, planSessionTarget) : ''),
    [novelName, planSessionTarget],
  )
  const stateMemoryKey = useMemo(
    () => (stateSessionTarget ? stateSessionMemoryKey(novelName, stateSessionTarget) : ''),
    [novelName, stateSessionTarget],
  )
  const memoryMemoryKey = useMemo(
    () => (memorySessionTarget ? memorySessionMemoryKey(novelName, memorySessionTarget) : ''),
    [novelName, memorySessionTarget],
  )

  const upsertStep = useCallback((step) => {
    if (!step?.id) return
    setSteps((prev) => {
      const idx = prev.findIndex((s) => s.id === step.id)
      if (idx < 0) return [...prev, step]
      const next = prev.slice()
      next[idx] = { ...next[idx], ...step }
      return next
    })
  }, [])

  const buildSessionPayload = useCallback((snapshot) => buildWorkbenchSessionPayload({
    messages: snapshot.history,
    chatInput: snapshot.chatInput,
    pendingTaskHint: snapshot.pendingTaskHint,
    loadedPlanContext: snapshot.loadedPlanContext,
    neighborContextConfig: snapshot.neighborContextConfig,
    seq: snapshot.seq,
  }), [])

  const enqueueSessionPersist = useCallback((key, operation) => {
    if (!key || typeof operation !== 'function') return Promise.resolve()
    const previous = persistQueueRef.current.get(key) || Promise.resolve()
    const next = previous
      .catch(() => {})
      .then(operation)
    persistQueueRef.current.set(key, next)
    next.finally(() => {
      if (persistQueueRef.current.get(key) === next) {
        persistQueueRef.current.delete(key)
      }
    }).catch(() => {})
    return next
  }, [])

  const flushPersistChapterSession = useCallback(async (novel, chapter, sc, snapshot) => {
    if (!novel || chapter == null || chapter < 1) return
    try {
      await saveWorkbenchChapterChat(novel, {
        chapter_num: chapter,
        scope: sc,
        ...buildSessionPayload(snapshot),
      })
    } catch {
      /* noop */
    }
  }, [buildSessionPayload])

  const flushPersistPlanSession = useCallback(async (target, snapshot) => {
    if (!novelName || !target) return
    const payload = buildSessionPayload(snapshot)
    const hasMessages = Array.isArray(payload.messages) && payload.messages.length > 0
    const hasDraft = Boolean(String(snapshot.chatInput || '').trim())
    if (!hasMessages && !hasDraft) return
    const key = planSessionMemoryKey(novelName, target)
    try {
      await enqueueSessionPersist(key, () => saveWorkbenchPlanChat(
        novelName,
        buildPlanSessionSaveBody(target, payload),
      ))
      setSessionSaveError('')
    } catch (error) {
      setSessionSaveError(String(error?.message || '规划 Agent 会话保存失败'))
    }
  }, [novelName, buildSessionPayload, enqueueSessionPersist])

  const flushPersistStateSession = useCallback(async (target, snapshot) => {
    if (!novelName || !target) return
    const payload = buildSessionPayload(snapshot)
    const hasMessages = Array.isArray(payload.messages) && payload.messages.length > 0
    const hasDraft = Boolean(String(snapshot.chatInput || '').trim())
    if (!hasMessages && !hasDraft) return
    try {
      await saveWorkbenchStateChat(
        novelName,
        buildStateSessionSaveBody(target, payload),
      )
    } catch {
      /* noop */
    }
  }, [novelName, buildSessionPayload])

  const flushPersistMemorySession = useCallback(async (target, snapshot) => {
    if (!novelName || !target) return
    const payload = buildSessionPayload(snapshot)
    const hasMessages = Array.isArray(payload.messages) && payload.messages.length > 0
    const hasDraft = Boolean(String(snapshot.chatInput || '').trim())
    if (!hasMessages && !hasDraft) return
    try {
      await saveWorkbenchMemoryChat(
        novelName,
        buildMemorySessionSaveBody(target, payload),
      )
    } catch {
      /* noop */
    }
  }, [novelName, buildSessionPayload])

  const restoreFromSnapshot = useCallback((restored) => {
    setHistory(restored.chatHistory || [])
    setChatInput(restored.chatInput || '')
    setPendingTaskHint(restored.pendingTaskHint || '')
    setLoadedPlanContext(restored.loadedPlanContext || null)
    setNeighborContextConfig(
      normalizeNeighborContextConfig(restored.neighborContextConfig || DEFAULT_NEIGHBOR_CONTEXT_CONFIG),
    )
    seqRef.current = restored.seq || 0
    activePlanMsgIdRef.current = null
    activeStructureMsgIdRef.current = null
    activeStateMsgIdRef.current = null
    activeTraceReviewMsgIdRef.current = null
    activeTracePatchSuggestMsgIdRef.current = null
  }, [])

  useEffect(() => {
    let cancelled = false

    const run = async () => {
      const prev = prevCtxRef.current
      const isPlan = scope === 'plan'
      const isState = scope === 'state'
      const isMemory = scope === 'memory'
      const sessionKey = isPlan
        ? planMemoryKey
        : isState
          ? stateMemoryKey
          : isMemory
            ? memoryMemoryKey
            : `${novelName}:${scope}:${realChapter}`
      const focusKey = [
        novelName,
        scope,
        sessionKey,
        String(volKey || ''),
        blockIndex == null ? '' : String(blockIndex),
        realChapter == null ? '' : String(realChapter),
      ].join(':')
      const switched = prev.novel !== novelName
        || prev.scope !== scope
        || prev.sessionKey !== sessionKey
      const focusChanged = prev.focusKey !== focusKey

      if (switched) setSessionSaveError('')
      if (focusChanged) {
        const interruptedPlanId = activePlanMsgIdRef.current
        const interruptedStructureId = activeStructureMsgIdRef.current
        if (interruptedPlanId || interruptedStructureId) {
          setHistory((messages) => messages.map((message) => {
            if (message.id !== interruptedPlanId && message.id !== interruptedStructureId) return message
            return freezePlanStreamMessage(
              message,
              message.streamText || '（操作已停止）',
              {
                chapterNum: realChapter,
                planScope: message.id === interruptedStructureId ? 'structure' : 'chapter',
                scopeLabel: message.scopeLabel,
                userHint: message.userHint,
                applied: false,
              },
            )
          }))
        }
        streamEpochRef.current += 1
        try { stopRef.current?.() } catch { /* noop */ }
        try { structureStopRef.current?.() } catch { /* noop */ }
        stopRef.current = null
        structureStopRef.current = null
        activePlanMsgIdRef.current = null
        activeStructureMsgIdRef.current = null
        if (isPlan) setLoadedPlanContext(null)
      }

      if (switched && prev.novel && prev.sessionKey) {
        const snap = persistSnapshotRef.current
        if (prev.scope === 'plan' && prev.planTarget) {
          await flushPersistPlanSession(prev.planTarget, snap)
          sessionStoreRef.current[prev.sessionKey] = snap
        } else if (prev.scope === 'state' && prev.stateTarget) {
          await flushPersistStateSession(prev.stateTarget, snap)
          sessionStoreRef.current[prev.sessionKey] = snap
        } else if (prev.scope === 'memory' && prev.memoryTarget) {
          await flushPersistMemorySession(prev.memoryTarget, snap)
          sessionStoreRef.current[prev.sessionKey] = snap
        } else if (prev.chapter != null && prev.chapter >= 1) {
          await flushPersistChapterSession(prev.novel, prev.chapter, prev.scope, snap)
        }
      }

      if (prev.novel !== novelName) sessionStoreRef.current = {}

      setBusy(false)
      if (focusChanged) setExecuting(false)
      setActiveTask(null)
      setPendingAction(null)
      setSteps([])
      setRetryPlanAction(null)

      if (!novelName) {
        persistSkipRef.current = true
        restoreFromSnapshot({ chatHistory: [] })
        loadedCtxKeyRef.current = ''
        persistSkipRef.current = false
        prevCtxRef.current = {
          novel: novelName, scope, chapter: realChapter, sessionKey, focusKey, planTarget: null,
        }
        return
      }

      if (isPlan) {
        if (!planSessionTarget) {
          persistSkipRef.current = true
          restoreFromSnapshot({ chatHistory: [] })
          loadedCtxKeyRef.current = ''
          persistSkipRef.current = false
          prevCtxRef.current = {
            novel: novelName, scope, chapter: realChapter, sessionKey: '', focusKey, planTarget: null,
          }
          return
        }

        // 卷内块级共享：切换块不改变 sessionKey，无需重新拉盘（避免清空后被旧文件/缓存 resurrect）
        if (
          prev.novel === novelName
          && prev.scope === scope
          && prev.sessionKey === sessionKey
          && loadedCtxKeyRef.current === sessionKey
        ) {
          prevCtxRef.current = {
            novel: novelName,
            scope,
            chapter: realChapter,
            sessionKey,
            focusKey,
            planTarget: planSessionTarget,
          }
          return
        }

        const mem = sessionStoreRef.current[planMemoryKey]
        try {
          const r = await getWorkbenchPlanChat(novelName, planSessionTarget)
          if (cancelled) return
          const restored = restoreWorkbenchSession(r?.data || {})
          const mergedHistory = pickChatHistoryForRestore(mem?.history, restored.chatHistory)
          persistSkipRef.current = true
          restoreFromSnapshot({
            ...restored,
            chatHistory: mergedHistory,
          })
          loadedCtxKeyRef.current = planMemoryKey
          sessionStoreRef.current[planMemoryKey] = {
            history: mergedHistory,
            chatInput: restored.chatInput,
            pendingTaskHint: restored.pendingTaskHint,
            loadedPlanContext: restored.loadedPlanContext ?? mem?.loadedPlanContext ?? null,
            neighborContextConfig: restored.neighborContextConfig ?? mem?.neighborContextConfig,
            seq: restored.seq || mem?.seq || 0,
          }
        } catch {
          if (cancelled) return
          persistSkipRef.current = true
          restoreFromSnapshot(mem ? {
            chatHistory: pickChatHistoryForRestore(mem.history, []),
            chatInput: mem.chatInput || '',
            pendingTaskHint: mem.pendingTaskHint || '',
            loadedPlanContext: mem.loadedPlanContext || null,
            neighborContextConfig: mem.neighborContextConfig,
            seq: mem.seq || 0,
          } : { chatHistory: [] })
          loadedCtxKeyRef.current = planMemoryKey
        }
        persistSkipRef.current = false
        prevCtxRef.current = {
          novel: novelName,
          scope,
          chapter: realChapter,
          sessionKey: planMemoryKey,
          focusKey,
          planTarget: planSessionTarget,
        }
        return
      }

      if (isState) {
        if (!stateSessionTarget) {
          persistSkipRef.current = true
          restoreFromSnapshot({ chatHistory: [] })
          loadedCtxKeyRef.current = ''
          persistSkipRef.current = false
          prevCtxRef.current = {
            novel: novelName, scope, chapter: realChapter, sessionKey: '', focusKey, planTarget: null, stateTarget: null,
          }
          return
        }

        if (
          prev.novel === novelName
          && prev.scope === scope
          && prev.sessionKey === sessionKey
          && loadedCtxKeyRef.current === sessionKey
        ) {
          prevCtxRef.current = {
            novel: novelName,
            scope,
            chapter: realChapter,
            sessionKey,
            focusKey,
            planTarget: null,
            stateTarget: stateSessionTarget,
          }
          return
        }

        const mem = sessionStoreRef.current[stateMemoryKey]
        try {
          const r = await getWorkbenchStateChat(novelName, stateSessionTarget)
          if (cancelled) return
          const restored = restoreWorkbenchSession(r?.data || {})
          const diskHistory = restored.chatHistory || []
          const mergedHistory = mem?.cleared
            ? []
            : pickChatHistoryForRestore(mem?.history, diskHistory)
          persistSkipRef.current = true
          restoreFromSnapshot({
            ...restored,
            chatHistory: mergedHistory,
          })
          loadedCtxKeyRef.current = stateMemoryKey
          sessionStoreRef.current[stateMemoryKey] = {
            history: mergedHistory,
            chatInput: restored.chatInput,
            pendingTaskHint: restored.pendingTaskHint,
            loadedPlanContext: restored.loadedPlanContext ?? mem?.loadedPlanContext ?? null,
            neighborContextConfig: restored.neighborContextConfig ?? mem?.neighborContextConfig,
            seq: restored.seq || mem?.seq || 0,
            cleared: false,
          }
        } catch {
          if (cancelled) return
          persistSkipRef.current = true
          restoreFromSnapshot(mem?.cleared ? { chatHistory: [] } : (mem ? {
            chatHistory: pickChatHistoryForRestore(mem.history, []),
            chatInput: mem.chatInput || '',
            pendingTaskHint: mem.pendingTaskHint || '',
            loadedPlanContext: mem.loadedPlanContext || null,
            neighborContextConfig: mem.neighborContextConfig,
            seq: mem.seq || 0,
          } : { chatHistory: [] }))
          loadedCtxKeyRef.current = stateMemoryKey
        }
        persistSkipRef.current = false
        prevCtxRef.current = {
          novel: novelName,
          scope,
          chapter: realChapter,
          sessionKey: stateMemoryKey,
          focusKey,
          planTarget: null,
          stateTarget: stateSessionTarget,
        }
        return
      }

      if (isMemory) {
        if (!memorySessionTarget) {
          persistSkipRef.current = true
          restoreFromSnapshot({ chatHistory: [] })
          loadedCtxKeyRef.current = ''
          persistSkipRef.current = false
          prevCtxRef.current = {
            novel: novelName, scope, chapter: realChapter, sessionKey: '', focusKey, planTarget: null, stateTarget: null, memoryTarget: null,
          }
          return
        }

        if (
          prev.novel === novelName
          && prev.scope === scope
          && prev.sessionKey === sessionKey
          && loadedCtxKeyRef.current === sessionKey
        ) {
          prevCtxRef.current = {
            novel: novelName,
            scope,
            chapter: realChapter,
            sessionKey,
            focusKey,
            planTarget: null,
            stateTarget: null,
            memoryTarget: memorySessionTarget,
          }
          return
        }

        const mem = sessionStoreRef.current[memoryMemoryKey]
        try {
          const r = await getWorkbenchMemoryChat(novelName)
          if (cancelled) return
          const restored = restoreWorkbenchSession(r?.data || {})
          const diskHistory = restored.chatHistory || []
          const mergedHistory = mem?.cleared
            ? []
            : pickChatHistoryForRestore(mem?.history, diskHistory)
          persistSkipRef.current = true
          restoreFromSnapshot({
            ...restored,
            chatHistory: mergedHistory,
          })
          loadedCtxKeyRef.current = memoryMemoryKey
          sessionStoreRef.current[memoryMemoryKey] = {
            history: mergedHistory,
            chatInput: restored.chatInput,
            pendingTaskHint: restored.pendingTaskHint,
            loadedPlanContext: restored.loadedPlanContext ?? mem?.loadedPlanContext ?? null,
            neighborContextConfig: restored.neighborContextConfig ?? mem?.neighborContextConfig,
            seq: restored.seq || mem?.seq || 0,
            cleared: false,
          }
        } catch {
          if (cancelled) return
          persistSkipRef.current = true
          restoreFromSnapshot(mem?.cleared ? { chatHistory: [] } : (mem ? {
            chatHistory: pickChatHistoryForRestore(mem.history, []),
            chatInput: mem.chatInput || '',
            pendingTaskHint: mem.pendingTaskHint || '',
            loadedPlanContext: mem.loadedPlanContext || null,
            neighborContextConfig: mem.neighborContextConfig,
            seq: mem.seq || 0,
          } : { chatHistory: [] }))
          loadedCtxKeyRef.current = memoryMemoryKey
        }
        persistSkipRef.current = false
        prevCtxRef.current = {
          novel: novelName,
          scope,
          chapter: realChapter,
          sessionKey: memoryMemoryKey,
          focusKey,
          planTarget: null,
          stateTarget: null,
          memoryTarget: memorySessionTarget,
        }
        return
      }

      if (realChapter == null || realChapter < 1) {
        persistSkipRef.current = true
        restoreFromSnapshot({ chatHistory: [] })
        loadedCtxKeyRef.current = ''
        persistSkipRef.current = false
        prevCtxRef.current = {
          novel: novelName, scope, chapter: realChapter, sessionKey, focusKey, planTarget: null, stateTarget: null, memoryTarget: null,
        }
        return
      }

      const key = `${novelName}:${scope}:${realChapter}`
      const mem = sessionStoreRef.current[key]
      try {
        const r = await getWorkbenchChapterChat(novelName, realChapter, scope)
        if (cancelled) return
        const restored = restoreWorkbenchSession(r?.data || {})
        const mergedHistory = pickChatHistoryForRestore(mem?.history, restored.chatHistory)
        persistSkipRef.current = true
        restoreFromSnapshot({
          ...restored,
          chatHistory: mergedHistory,
        })
        loadedCtxKeyRef.current = key
        sessionStoreRef.current[key] = {
          history: mergedHistory,
          chatInput: restored.chatInput,
          pendingTaskHint: restored.pendingTaskHint,
          loadedPlanContext: restored.loadedPlanContext ?? mem?.loadedPlanContext ?? null,
          neighborContextConfig: restored.neighborContextConfig ?? mem?.neighborContextConfig,
          seq: restored.seq || mem?.seq || 0,
        }
      } catch {
        if (cancelled) return
        persistSkipRef.current = true
        restoreFromSnapshot(mem ? {
          chatHistory: pickChatHistoryForRestore(mem.history, []),
          chatInput: mem.chatInput || '',
          pendingTaskHint: mem.pendingTaskHint || '',
          loadedPlanContext: mem.loadedPlanContext || null,
          neighborContextConfig: mem.neighborContextConfig,
          seq: mem.seq || 0,
        } : { chatHistory: [] })
        loadedCtxKeyRef.current = key
      }
      persistSkipRef.current = false
      prevCtxRef.current = {
        novel: novelName, scope, chapter: realChapter, sessionKey: key, focusKey, planTarget: null,
      }
    }

    run()
    return () => { cancelled = true }
  }, [
    novelName,
    scope,
    realChapter,
    volKey,
    blockIndex,
    planMemoryKey,
    planSessionTarget,
    stateMemoryKey,
    stateSessionTarget,
    memoryMemoryKey,
    memorySessionTarget,
    flushPersistChapterSession,
    flushPersistPlanSession,
    flushPersistStateSession,
    flushPersistMemorySession,
    restoreFromSnapshot,
  ])

  useEffect(() => {
    if (!novelName) return
    const isPlan = scope === 'plan'
    const isState = scope === 'state'
    const isMemory = scope === 'memory'
    const key = isPlan
      ? planMemoryKey
      : isState
        ? stateMemoryKey
        : isMemory
          ? memoryMemoryKey
          : `${novelName}:${scope}:${realChapter}`
    if (!key || loadedCtxKeyRef.current !== key) return
    if (persistSkipRef.current) return
    if (!isPlan && !isState && !isMemory && (realChapter == null || realChapter < 1)) return

    clearTimeout(persistTimerRef.current)
    persistTimerRef.current = setTimeout(() => {
      const snap = {
        history,
        chatInput,
        pendingTaskHint,
        loadedPlanContext,
        neighborContextConfig,
        seq: seqRef.current,
      }
      if (isPlan && planSessionTarget) {
        flushPersistPlanSession(planSessionTarget, snap)
        sessionStoreRef.current[planMemoryKey] = snap
      } else if (isState && stateSessionTarget) {
        flushPersistStateSession(stateSessionTarget, snap)
        sessionStoreRef.current[stateMemoryKey] = { ...snap, cleared: false }
      } else if (isMemory && memorySessionTarget) {
        flushPersistMemorySession(memorySessionTarget, snap)
        sessionStoreRef.current[memoryMemoryKey] = { ...snap, cleared: false }
      } else if (realChapter != null && realChapter >= 1) {
        flushPersistChapterSession(novelName, realChapter, scope, snap)
      }
    }, 800)

    return () => clearTimeout(persistTimerRef.current)
  }, [
    history,
    chatInput,
    pendingTaskHint,
    loadedPlanContext,
    neighborContextConfig,
    novelName,
    scope,
    realChapter,
    planMemoryKey,
    planSessionTarget,
    stateMemoryKey,
    stateSessionTarget,
    memoryMemoryKey,
    memorySessionTarget,
    flushPersistChapterSession,
    flushPersistPlanSession,
    flushPersistStateSession,
    flushPersistMemorySession,
  ])

  useEffect(() => () => {
    clearTimeout(persistTimerRef.current)
    try { stopRef.current?.() } catch { /* noop */ }
    try { structureStopRef.current?.() } catch { /* noop */ }
    stopRef.current = null
    structureStopRef.current = null
    const prev = prevCtxRef.current
    if (!prev.novel || !prev.sessionKey) return
    const snap = persistSnapshotRef.current
    sessionStoreRef.current[prev.sessionKey] = snap
    if (prev.scope === 'plan' && prev.planTarget) {
      flushPersistPlanSession(prev.planTarget, snap)
    } else if (prev.scope === 'state' && prev.stateTarget) {
      flushPersistStateSession(prev.stateTarget, snap)
    } else if (prev.scope === 'memory' && prev.memoryTarget) {
      flushPersistMemorySession(prev.memoryTarget, snap)
    } else if (prev.chapter != null && prev.chapter >= 1) {
      flushPersistChapterSession(prev.novel, prev.chapter, prev.scope, snap)
    }
  }, [flushPersistChapterSession, flushPersistPlanSession, flushPersistStateSession, flushPersistMemorySession])

  const scopeAgentKey = getWorkbenchScopeAgent(scope)
  const scopeAgentLabel = BOOK_AGENTS.find((a) => a.key === scopeAgentKey)?.label || scopeAgentKey
  const effectiveAgentMap = useMemo(
    () => buildEffectiveAgentMapFromStore(agentMaps),
    [agentMaps],
  )

  const agentReady = useMemo(() => (
    getAgentReadiness(effectiveAgentMap, scopeAgentKey, agentMaps?.validModelIds || [])
  ), [effectiveAgentMap, scopeAgentKey, agentMaps?.validModelIds])

  const assertPipelineAgentReady = useCallback((action) => {
    const readiness = getSystemActionAgentReadiness(
      action,
      effectiveAgentMap,
      agentMaps?.validModelIds || [],
    )
    if (readiness.ready) return null
    return formatSystemActionAgentError(readiness, action)
  }, [effectiveAgentMap, agentMaps?.validModelIds])

  const buildBody = (msg, taskHint = '') => ({
    scope,
    message: msg,
    task_hint: taskHint || '',
    history: buildChatHistoryForAgent(history),
    extra: {
      task_hint: taskHint || '',
      ...(loadedPlanContext ? { loaded_plan_context: loadedPlanContext } : {}),
      ...(neighborContextConfigForApi(neighborContextConfig)
        ? { neighbor_context_config: neighborContextConfigForApi(neighborContextConfig) }
        : {}),
      ...(taskHint === 'plan_patch'
        ? { plan_discussion: buildPlanDiscussionContext(history) }
        : {}),
      ...(scope === 'plan' && realChapter ? { focus_chapter: realChapter } : {}),
      ...(scope === 'plan' && planSessionTarget
        ? { plan_session_level: planSessionTarget.level }
        : {}),
      ...(scope === 'plan' && basePlanDraftRef.current
        ? { base_plan_draft: basePlanDraftRef.current }
        : {}),
      ...(scope === 'memory'
        ? { entity_context_prev_span: Math.max(0, Math.min(Number(entityContextPrevSpan) || 2, 5)) }
        : {}),
    },
    ...(realChapter ? { chapter_num: realChapter } : {}),
    ...(volKey ? { vol_key: volKey } : {}),
    ...(blockIndex != null ? { block_index: blockIndex } : {}),
    ...(entityId || entityCard?.id ? { entity_id: entityId || entityCard?.id } : {}),
    ...((entityType || memEntityType || entityCard) ? {
      entity_type: entityType || memEntityType || 'characters',
    } : {}),
  })

  const normalizePlanAction = useCallback((action, historySnapshot = history) => {
    if (scope !== 'plan' || !action?.action) return action
    const ctx = {
      chapterNum: realChapter,
      blockIndex,
      volKey,
      messages: historySnapshot,
    }
    let resolved = resolvePlanSystemAction(action, ctx)
    if (resolved.action === 'plot_plan_work') {
      resolved = ensurePlotPlanScope(resolved, ctx)
    }
    const enrichFn = resolved.action === 'plot_plan_work'
      ? enrichStructurePlanUserHint
      : enrichPlanUserHint
    return {
      ...resolved,
      params: {
        ...(resolved.params || {}),
        user_hint: enrichFn(
          resolved.params?.user_hint || '',
          historySnapshot,
          resolved.action === 'plot_plan_work' ? null : loadedPlanContext,
        ),
      },
    }
  }, [scope, realChapter, blockIndex, volKey, history, loadedPlanContext])

  const assertStateTraceGate = useCallback((actionName) => {
    if (scope !== 'state' || !chapterGate || chapterGate.ready) return null
    if (actionName === 'trace_review' || actionName === 'trace_patch' || actionName === 'trace_patch_suggest') {
      return chapterGate.reason || '当前章节尚未满足审阅/补录条件'
    }
    return null
  }, [scope, chapterGate])

  const runSystemAction = async (systemAction, meta = null) => {
    if (!systemAction?.action) return
    const executionEpoch = streamEpochRef.current
    const isCurrentExecution = () => executionEpoch === streamEpochRef.current
    const pipelineErr = assertPipelineAgentReady(systemAction.action)
    if (pipelineErr && ['trace_review', 'trace_patch_suggest', 'entity_enrich', 'state_update'].includes(systemAction.action)) {
      setHistory((p) => [...p, { id: `pipe-${Date.now()}`, role: 'error', content: pipelineErr }])
      setExecuting(false)
      setActiveTask((prev) => (prev ? { ...prev, status: 'error' } : prev))
      return
    }
    const gateMsg = assertStateTraceGate(systemAction.action)
    if (gateMsg) {
      setHistory((p) => [...p, { id: `gate-${Date.now()}`, role: 'error', content: gateMsg }])
      setExecuting(false)
      setActiveTask((prev) => (prev ? { ...prev, status: 'error' } : prev))
      return
    }
    const action = scope === 'plan' ? normalizePlanAction(systemAction, history) : systemAction
    const scopeMismatch = guardPlanScopeMismatch(action, history)
    if (scopeMismatch) {
      setHistory((p) => [
        ...p,
        { id: `scope-${Date.now()}`, role: 'assistant', content: scopeMismatch.message },
      ])
      setActiveTask((prev) => (prev ? { ...prev, status: 'done' } : prev))
      return
    }
    setExecuting(true)
    setPendingAction(null)
    setRetryPlanAction(null)
    const execTask = systemActionTask(action.action)
    setActiveTask({
      id: `exec-${Date.now()}`,
      task: execTask,
      status: 'running',
      label: taskLabel(execTask),
    })

    const planCtxBase = {
      novelName,
      chapterNum: realChapter,
      volKey,
      blockIndex,
      chatHistory: history,
      loadedPlanContext,
      neighborContextConfig,
      basePlanDraft: basePlanDraftRef.current,
      onStep: upsertStep,
      onOutlineUpdate: async (...args) => {
        if (!isCurrentExecution()) throw cancelledExecutionError()
        await onOutlineUpdate?.(...args)
        if (!isCurrentExecution()) throw cancelledExecutionError()
      },
      onVolumeOutlineUpdate: async (...args) => {
        if (!isCurrentExecution()) throw cancelledExecutionError()
        await onVolumeOutlineUpdate?.(...args)
        if (!isCurrentExecution()) throw cancelledExecutionError()
      },
      onVolumesRemoved: async (...args) => {
        if (!isCurrentExecution()) throw cancelledExecutionError()
        await onVolumesRemoved?.(...args)
        if (!isCurrentExecution()) throw cancelledExecutionError()
      },
      onBlockOutlineUpdate: async (...args) => {
        if (!isCurrentExecution()) throw cancelledExecutionError()
        await onBlockOutlineUpdate?.(...args)
        if (!isCurrentExecution()) throw cancelledExecutionError()
      },
      registerStop: (fn) => { structureStopRef.current = fn },
    }

    try {
      if (scope === 'plan' && action.action === 'load_plan_context') {
        if (!realChapter || realChapter < 1) throw new Error('读取邻章记忆需要先选定章节')
        const result = await executePlanSystemAction(action.action, action.params, planCtxBase)
        if (result?.loaded?.context) {
          setLoadedPlanContext(result.loaded.context)
          const stats = result.loaded.context.章数统计 || {}
          appendExecutionMemory(setHistory, 'load_plan_context', '', {
            rangeLabel: result.loaded.context.读取范围,
            planCount: stats.规划卡数,
            traceCount: stats.状态追踪数,
            summary: result.loaded.summary,
          })
        }
      } else if (scope === 'plan' && action.action === 'generate_plan') {
        const hint = String(action.params?.user_hint || '').trim()
        const planMsgId = `plan-${Date.now()}`
        activePlanMsgIdRef.current = planMsgId
        setHistory((p) => [
          ...p,
          {
            id: planMsgId,
            kind: 'plan_stream',
            running: true,
            done: false,
            frozen: false,
            streamText: '',
            chapterNum: realChapter,
            planScope: 'chapter',
            scopeLabel: realChapter ? `第 ${realChapter} 章` : '单章规划',
            userHint: hint,
          },
        ])
        await executePlanSystemAction(action.action, { ...action.params, user_hint: hint }, {
          ...planCtxBase,
          onApplyPlanFields: async (fields) => {
            if (!isCurrentExecution()) throw cancelledExecutionError()
            await onApplyPlanFields?.(fields)
            if (!isCurrentExecution()) throw cancelledExecutionError()
            const msgId = activePlanMsgIdRef.current
            if (msgId) {
              setHistory((p) => p.map((m) => (
                m.id === msgId
                  ? freezePlanStreamMessage(m, m.streamText || '', {
                    planSummary: formatPlanFields(fields),
                    chapterNum: realChapter,
                    userHint: hint,
                    planScope: 'chapter',
                    scopeLabel: realChapter ? `第 ${realChapter} 章` : '单章规划',
                    applied: true,
                  })
                  : m
              )))
              activePlanMsgIdRef.current = null
            }
          },
          onPlanStream: (patch) => {
            if (!isCurrentExecution()) return
            const msgId = activePlanMsgIdRef.current
            if (!msgId) return
            upsertHistoryMessage(setHistory, msgId, {
              kind: 'plan_stream',
              running: patch.running !== false,
              done: Boolean(patch.done),
              frozen: false,
              chapterNum: realChapter,
              userHint: hint,
              ...(patch.streamText != null ? { streamText: patch.streamText } : {}),
              ...(patch.streamDisplay != null ? { streamDisplay: patch.streamDisplay } : {}),
              ...(patch.thinking != null ? { thinking: patch.thinking } : {}),
            })
          },
        })
        if (!isCurrentExecution()) return
        onPlanUpdated?.()
        appendExecutionMemory(setHistory, 'generate_plan')
      } else if (scope === 'plan' && action.action === 'plot_plan_work') {
        const hint = String(action.params?.user_hint || '').trim()
        const scopeLabel = planSessionTarget?.level === 'chapters'
          ? `块 ${(blockIndex ?? 0) + 1} · 章段规划`
          : planSessionTarget?.level === 'blocks'
            ? `${volKey || '当前卷'} · 块级规划`
            : '全书 · 卷级规划'
        const msgId = `structure-${Date.now()}`
        activeStructureMsgIdRef.current = msgId
        setHistory((p) => [
          ...p,
          {
            id: msgId,
            kind: 'plan_stream',
            running: true,
            done: false,
            frozen: false,
            streamText: '',
            planScope: 'structure',
            scopeLabel,
            userHint: hint,
          },
        ])
        const result = await executePlanSystemAction(
          action.action,
          { ...action.params, user_hint: hint },
          {
            ...planCtxBase,
            onStructureStream: (patch) => {
              if (!isCurrentExecution()) return
              const sid = activeStructureMsgIdRef.current
              if (!sid) return
              upsertHistoryMessage(setHistory, sid, {
                kind: 'plan_stream',
                running: patch.running !== false,
                done: Boolean(patch.done),
                frozen: false,
                chapterNum: realChapter,
                userHint: hint,
                ...(patch.streamText != null ? { streamText: patch.streamText } : {}),
                ...(patch.streamDisplay != null ? { streamDisplay: patch.streamDisplay } : {}),
                ...(patch.summary != null ? { planSummary: patch.summary } : {}),
              })
            },
          },
        )
        if (!isCurrentExecution()) return
        const sid = activeStructureMsgIdRef.current
        if (sid) {
          setHistory((p) => p.map((m) => (
            m.id === sid
              ? freezePlanStreamMessage(m, m.streamText || '', {
                planSummary: result.display || m.planSummary || '结构规划已完成',
                chapterNum: realChapter,
                userHint: hint,
                planScope: 'structure',
                scopeLabel,
                applied: Boolean(result.applied),
              })
              : m
          )))
          activeStructureMsgIdRef.current = null
        }
        if (result.cascade_warning) {
          setHistory((p) => [...p, {
            id: `w-${Date.now()}`,
            role: 'error',
            content: String(result.cascade_warning),
          }])
        }
        onPlanUpdated?.()
        appendExecutionMemory(setHistory, 'plot_plan_work', '', {
          applied: Boolean(result.applied),
        })
      } else if (action.action === 'trace_patch') {
        if (!onAgentTracePatch) throw new Error('当前上下文无法执行追踪补录')
        const chapterNum = Number(action.params?.chapter_num || realChapter)
        const suggestions = Array.isArray(action.params?.trace_suggestions)
          ? action.params.trace_suggestions
          : []
        if (!chapterNum || chapterNum < 1) throw new Error('请先在左侧选择要补录的章节')
        if (!suggestions.length) throw new Error('缺少 trace_suggestions，请让 Agent 重新给出结构化补录项')
        upsertStep({ id: 'sys-trace-patch', label: '追踪补录', status: 'running' })
        const result = await onAgentTracePatch({
          chapter_num: chapterNum,
          trace_suggestions: suggestions,
          user_hint: String(action.params?.user_hint || '').trim(),
        })
        upsertStep({ id: 'sys-trace-patch', label: '追踪补录', status: 'done' })
        await onScopedDataRefresh?.('trace_patch', { chapterNum })
        const appliedCount = Number(result?.applied_count ?? 0) || 0
        const patchErrors = Array.isArray(result?.errors) ? result.errors.filter(Boolean) : []
        const memLine = patchErrors.length
          ? `✓ 追踪补录部分完成，第 ${chapterNum} 章落盘 ${appliedCount} 项；${patchErrors.length} 项失败：${patchErrors.slice(0, 2).join('；')}`
          : `✓ 追踪补录已完成，第 ${chapterNum} 章共落盘 ${appliedCount} 项补录。`
        appendExecutionMemory(setHistory, 'trace_patch', memLine, {
          chapterNum,
          appliedCount,
          errors: patchErrors,
        })
        if (patchErrors.length) {
          setHistory((p) => [...p, {
            id: `e-${Date.now()}`,
            role: 'error',
            content: patchErrors.slice(0, 5).join('\n'),
          }])
        }
      } else if (
        action.action === 'trace_review'
        || action.action === 'trace_patch_suggest'
        || action.action === 'state_update'
        || action.action === 'entity_enrich'
        || action.action === 'entity_patch'
      ) {
        const hint = String(action.params?.user_hint || '').trim()
        const chapterForAction = Number(action.params?.chapter_num || realChapter)
        const entityForAction = String(action.params?.entity_id || entityId || entityCard?.id || '').trim()
        const entityName = String(entityCard?.name || '').trim()
        if (action.action === 'trace_review') {
          const msgId = `trace-review-${Date.now()}`
          activeTraceReviewMsgIdRef.current = msgId
          setHistory((p) => [
            ...p,
            {
              id: msgId,
              kind: 'trace_review_stream',
              running: true,
              done: false,
              frozen: false,
              streamText: '',
              chapterNum: chapterForAction,
              userHint: hint,
            },
          ])
        }
        if (action.action === 'trace_patch_suggest') {
          const msgId = `trace-patch-suggest-${Date.now()}`
          activeTracePatchSuggestMsgIdRef.current = msgId
          setHistory((p) => [
            ...p,
            {
              id: msgId,
              kind: 'trace_patch_suggest_stream',
              running: true,
              done: false,
              frozen: false,
              streamText: '',
              traceSuggestions: [],
              chapterNum: chapterForAction,
              userHint: hint,
              applied: false,
              appliedCount: 0,
            },
          ])
        }
        if (action.action === 'state_update') {
          lastStateHintRef.current = hint
          const msgId = `state-${Date.now()}`
          activeStateMsgIdRef.current = msgId
          setHistory((p) => [
            ...p,
            {
              id: msgId,
              kind: 'state_stream',
              running: true,
              done: false,
              frozen: false,
              streamText: '',
              chapterNum: chapterForAction || realChapter,
              userHint: hint,
            },
          ])
        }
        if (action.action === 'entity_enrich') {
          const msgId = `entity-enrich-${Date.now()}`
          activeEntityEnrichMsgIdRef.current = msgId
          setHistory((p) => [
            ...p,
            {
              id: msgId,
              kind: 'entity_enrich_stream',
              running: true,
              done: false,
              frozen: false,
              streamText: '',
              entityId: entityForAction,
              entityName,
              userHint: hint,
            },
          ])
        }
        if (action.action === 'entity_patch') {
          const msgId = `entity-patch-${Date.now()}`
          activeEntityPatchMsgIdRef.current = msgId
          setHistory((p) => [
            ...p,
            {
              id: msgId,
              kind: 'entity_patch_stream',
              running: true,
              done: false,
              frozen: false,
              streamText: '',
              entityId: entityForAction,
              entityName,
              userHint: hint,
            },
          ])
        }
        const scopedResult = await executeScopedSystemAction(
          action.action,
          { ...action.params, user_hint: hint },
          {
            novelName,
            chapterNum: chapterForAction || scopedChapter,
            entityId: entityId || entityCard?.id,
            entityType: entityType || memEntityType || 'characters',
            entityContextPrevSpan: Math.max(
              0,
              Math.min(Number(action.params?.prev_span ?? entityContextPrevSpan) || 2, 5),
            ),
            onStep: upsertStep,
            prepareTraceReview: onPrepareTraceReview,
            prepareStateUpdate: onPrepareStateUpdate,
            onTraceReviewStream: (patch) => {
              const msgId = activeTraceReviewMsgIdRef.current
              if (!msgId) return
              upsertHistoryMessage(setHistory, msgId, {
                kind: 'trace_review_stream',
                running: patch.running !== false,
                done: Boolean(patch.done),
                frozen: false,
                chapterNum: chapterForAction,
                userHint: hint,
                ...(patch.streamText != null ? { streamText: patch.streamText } : {}),
              ...(patch.streamDisplay != null ? { streamDisplay: patch.streamDisplay } : {}),
                ...(patch.thinking != null ? { thinking: patch.thinking } : {}),
              })
            },
            onTraceReviewDone: async (review, chapter) => {
              const msgId = activeTraceReviewMsgIdRef.current
              if (msgId && review) {
                setHistory((p) => p.map((m) => (
                  m.id === msgId
                    ? freezeTraceReviewStreamMessage(m, m.streamText || String(review || ''), {
                      reviewSummary: String(review || '').trim(),
                      chapterNum: chapter,
                      userHint: hint,
                    })
                    : m
                )))
                appendExecutionMemory(setHistory, 'trace_review', '', { chapterNum: chapter })
                activeTraceReviewMsgIdRef.current = null
              }
            },
            onTraceReviewError: async (e, chapter) => {
              const msgId = activeTraceReviewMsgIdRef.current
              if (msgId) {
                setHistory((p) => p.map((m) => (
                  m.id === msgId
                    ? freezeTraceReviewStreamMessage(m, m.streamText || `（审阅失败：${e?.message || '未知错误'}）`, {
                      chapterNum: chapter,
                      userHint: hint,
                    })
                    : m
                )))
                activeTraceReviewMsgIdRef.current = null
              }
            },
            onTracePatchSuggestStream: (patch) => {
              const msgId = activeTracePatchSuggestMsgIdRef.current
              if (!msgId) return
              upsertHistoryMessage(setHistory, msgId, {
                kind: 'trace_patch_suggest_stream',
                running: patch.running !== false,
                done: Boolean(patch.done),
                frozen: false,
                chapterNum: chapterForAction,
                userHint: hint,
                ...(patch.streamText != null ? { streamText: patch.streamText } : {}),
              ...(patch.streamDisplay != null ? { streamDisplay: patch.streamDisplay } : {}),
                ...(patch.thinking != null ? { thinking: patch.thinking } : {}),
              })
            },
            onTracePatchSuggestDone: async ({ review, traceSuggestions, chapterNum }) => {
              const msgId = activeTracePatchSuggestMsgIdRef.current
              if (msgId) {
                setHistory((p) => p.map((m) => (
                  m.id === msgId
                    ? freezeTracePatchSuggestStreamMessage(m, m.streamText || String(review || ''), {
                      traceSuggestions: Array.isArray(traceSuggestions) ? traceSuggestions : [],
                      chapterNum,
                      userHint: hint,
                    })
                    : m
                )))
                appendExecutionMemory(setHistory, 'trace_patch_suggest', '', {
                  chapterNum,
                  suggestionsCount: Array.isArray(traceSuggestions) ? traceSuggestions.length : 0,
                })
                activeTracePatchSuggestMsgIdRef.current = null
              }
            },
            onTracePatchSuggestError: async (e, chapter) => {
              const msgId = activeTracePatchSuggestMsgIdRef.current
              if (msgId) {
                setHistory((p) => p.map((m) => (
                  m.id === msgId
                    ? freezeTracePatchSuggestStreamMessage(m, m.streamText || `（补录建议生成失败：${e?.message || '未知错误'}）`, {
                      chapterNum: chapter,
                      userHint: hint,
                    })
                    : m
                )))
                activeTracePatchSuggestMsgIdRef.current = null
              }
            },
            onStateStream: (patch) => {
              const msgId = activeStateMsgIdRef.current
              if (!msgId) return
              upsertHistoryMessage(setHistory, msgId, {
                kind: 'state_stream',
                running: patch.running !== false,
                done: Boolean(patch.done),
                frozen: false,
                chapterNum: chapterForAction || realChapter,
                userHint: lastStateHintRef.current,
                ...(patch.streamText != null ? { streamText: patch.streamText } : {}),
              ...(patch.streamDisplay != null ? { streamDisplay: patch.streamDisplay } : {}),
                ...(patch.thinking != null ? { thinking: patch.thinking } : {}),
              })
            },
            onStateUpdateDone: async (result, chapter) => {
              if (onStateUpdateDone) await onStateUpdateDone(result, chapter)
              const msgId = activeStateMsgIdRef.current
              if (msgId) {
                setHistory((p) => p.map((m) => (
                  m.id === msgId
                    ? freezeStateStreamMessage(m, m.streamText || '', {
                      stateSummary: formatStateUpdateForChat(result),
                      chapterNum: chapter || chapterForAction || realChapter,
                      userHint: lastStateHintRef.current,
                    })
                    : m
                )))
                appendExecutionMemory(setHistory, 'state_update')
                activeStateMsgIdRef.current = null
              }
              await onScopedDataRefresh?.('state_update', { chapterNum: chapter || chapterForAction || realChapter })
            },
            onStateUpdateError: async (e) => {
              if (onStateUpdateError) await onStateUpdateError(e)
              const msgId = activeStateMsgIdRef.current
              if (msgId) {
                setHistory((p) => p.map((m) => (
                  m.id === msgId
                    ? freezeStateStreamMessage(m, m.streamText || `（更新失败：${e?.message || '未知错误'}）`, {
                      chapterNum: chapterForAction || realChapter,
                    })
                    : m
                )))
                activeStateMsgIdRef.current = null
              }
            },
            onEntityEnrichStream: (patch) => {
              const msgId = activeEntityEnrichMsgIdRef.current
              if (!msgId) return
              upsertHistoryMessage(setHistory, msgId, {
                kind: 'entity_enrich_stream',
                running: patch.running !== false,
                done: Boolean(patch.done),
                frozen: false,
                entityId: entityForAction,
                entityName,
                userHint: hint,
                ...(patch.streamText != null ? { streamText: patch.streamText } : {}),
              ...(patch.streamDisplay != null ? { streamDisplay: patch.streamDisplay } : {}),
                ...(patch.thinking != null ? { thinking: patch.thinking } : {}),
              })
            },
            onEntityEnrichDone: async (review, eid) => {
              const msgId = activeEntityEnrichMsgIdRef.current
              if (msgId && review) {
                setHistory((p) => p.map((m) => (
                  m.id === msgId
                    ? freezeEntityEnrichStreamMessage(m, m.streamText || String(review || ''), {
                      enrichSummary: String(review || '').trim(),
                      entityId: eid || entityForAction,
                      entityName,
                      userHint: hint,
                    })
                    : m
                )))
                appendExecutionMemory(setHistory, 'entity_enrich', '', {
                  entityId: eid || entityForAction,
                })
                activeEntityEnrichMsgIdRef.current = null
              }
            },
            onEntityEnrichError: async (e, eid) => {
              const msgId = activeEntityEnrichMsgIdRef.current
              if (msgId) {
                setHistory((p) => p.map((m) => (
                  m.id === msgId
                    ? freezeEntityEnrichStreamMessage(m, m.streamText || `（分析失败：${e?.message || '未知错误'}）`, {
                      entityId: eid || entityForAction,
                      entityName,
                      userHint: hint,
                    })
                    : m
                )))
                activeEntityEnrichMsgIdRef.current = null
              }
            },
            onAgentEntityPatch: onAgentEntityPatch,
          },
        )
        if (scopedResult?.resultKind === 'entity_enrich') {
          await onScopedDataRefresh?.('entity_enrich', { entityId: entityForAction })
        }
        if (scopedResult?.resultKind === 'entity_patch') {
          const patchMsgId = activeEntityPatchMsgIdRef.current
          const patchResult = scopedResult?.entityPatch || {}
          if (patchMsgId) {
            setHistory((p) => p.map((m) => (
              m.id === patchMsgId
                ? freezeEntityPatchStreamMessage(m, m.streamText || '', {
                  patchSummary: formatEntityPatchForChat(patchResult),
                  entityId: entityForAction,
                  entityName,
                  userHint: hint,
                })
                : m
            )))
            activeEntityPatchMsgIdRef.current = null
          }
          await onScopedDataRefresh?.('entity_patch', {
            entityId: entityForAction,
            entityCard: patchResult?.entity_card,
          })
          appendExecutionMemory(setHistory, 'entity_patch', '', {
            entityId: entityForAction,
            appliedFields: patchResult?.applied_fields || [],
          })
        }
      } else {
        throw new Error(`当前区域不支持：${action.action}`)
      }
      setActiveTask((prev) => (prev ? { ...prev, status: 'done', applied: true } : prev))
    } catch (e) {
      if (!isCurrentExecution()) return
      if (action.action === 'generate_plan' && activePlanMsgIdRef.current) {
        const msgId = activePlanMsgIdRef.current
        const hint = String(action.params?.user_hint || '').trim()
        setHistory((p) => p.map((m) => (
          m.id === msgId
            ? freezePlanStreamMessage(m, m.streamText || `（规划失败：${e?.message || '未知错误'}）`, {
              chapterNum: realChapter,
              userHint: hint,
            })
            : m
        )))
        activePlanMsgIdRef.current = null
        setRetryPlanAction({ systemAction: action, meta })
      }
      if (action.action === 'plot_plan_work' && activeStructureMsgIdRef.current) {
        const msgId = activeStructureMsgIdRef.current
        const hint = String(action.params?.user_hint || '').trim()
        setHistory((p) => p.map((m) => (
          m.id === msgId
            ? freezePlanStreamMessage(m, m.streamText || `（结构规划失败：${e?.message || '未知错误'}）`, {
              planScope: 'structure',
              userHint: hint,
            })
            : m
        )))
        activeStructureMsgIdRef.current = null
        setRetryPlanAction({ systemAction: action, meta })
      }
      if (action.action === 'trace_review' && activeTraceReviewMsgIdRef.current) {
        const msgId = activeTraceReviewMsgIdRef.current
        const hint = String(action.params?.user_hint || '').trim()
        setHistory((p) => p.map((m) => (
          m.id === msgId
            ? freezeTraceReviewStreamMessage(m, m.streamText || `（审阅失败：${e?.message || '未知错误'}）`, {
              chapterNum: Number(action.params?.chapter_num || realChapter),
              userHint: hint,
            })
            : m
        )))
        activeTraceReviewMsgIdRef.current = null
      }
      if (action.action === 'trace_patch_suggest' && activeTracePatchSuggestMsgIdRef.current) {
        const msgId = activeTracePatchSuggestMsgIdRef.current
        const hint = String(action.params?.user_hint || '').trim()
        setHistory((p) => p.map((m) => (
          m.id === msgId
            ? freezeTracePatchSuggestStreamMessage(m, m.streamText || `（补录建议生成失败：${e?.message || '未知错误'}）`, {
              chapterNum: Number(action.params?.chapter_num || realChapter),
              userHint: hint,
            })
            : m
        )))
        activeTracePatchSuggestMsgIdRef.current = null
      }
      if (action.action === 'state_update' && activeStateMsgIdRef.current) {
        const msgId = activeStateMsgIdRef.current
        setHistory((p) => p.map((m) => (
          m.id === msgId
            ? freezeStateStreamMessage(m, m.streamText || `（更新失败：${e?.message || '未知错误'}）`, {
              chapterNum: Number(action.params?.chapter_num || scopedChapter),
              userHint: lastStateHintRef.current,
            })
            : m
        )))
        activeStateMsgIdRef.current = null
      }
      if (action.action === 'entity_enrich' && activeEntityEnrichMsgIdRef.current) {
        const msgId = activeEntityEnrichMsgIdRef.current
        const hint = String(action.params?.user_hint || '').trim()
        setHistory((p) => p.map((m) => (
          m.id === msgId
            ? freezeEntityEnrichStreamMessage(m, m.streamText || `（分析失败：${e?.message || '未知错误'}）`, {
              entityId: String(action.params?.entity_id || entityId || entityCard?.id || ''),
              entityName: String(entityCard?.name || ''),
              userHint: hint,
            })
            : m
        )))
        activeEntityEnrichMsgIdRef.current = null
      }
      if (action.action === 'entity_patch' && activeEntityPatchMsgIdRef.current) {
        const msgId = activeEntityPatchMsgIdRef.current
        setHistory((p) => p.map((m) => (
          m.id === msgId
            ? freezeEntityPatchStreamMessage(m, m.streamText || `（落盘失败：${e?.message || '未知错误'}）`, {
              entityId: String(action.params?.entity_id || entityId || entityCard?.id || ''),
              entityName: String(entityCard?.name || ''),
            })
            : m
        )))
        activeEntityPatchMsgIdRef.current = null
      }
      const wasCancelled = Boolean(e?.cancelled)
      const canRetry = !wasCancelled && (action.action === 'generate_plan' || action.action === 'plot_plan_work')
      if (wasCancelled) {
        setHistory((p) => [...p, {
          id: `cancel-${Date.now()}`,
          role: 'assistant',
          content: '已停止本次规划操作，未完成的结果不会应用到当前目标。',
        }])
        setActiveTask((prev) => (prev ? { ...prev, status: 'done', applied: false } : prev))
        return
      }
      setHistory((p) => [
        ...p,
        {
          id: `e-${Date.now()}`,
          role: 'error',
          content: canRetry
            ? `${e?.message || '执行失败'}\n\n可点击状态栏「重试规划」，或输入「重试」。`
            : String(e?.message || '执行失败'),
        },
      ])
      setActiveTask((prev) => (prev ? { ...prev, status: 'error' } : prev))
    } finally {
      if (isCurrentExecution()) {
        setExecuting(false)
        structureStopRef.current = null
        if (scope === 'plan' && planSessionTarget) {
          flushPersistPlanSession(planSessionTarget, {
            history: historyRef.current,
            chatInput,
            pendingTaskHint,
            loadedPlanContext,
            neighborContextConfig,
            seq: seqRef.current,
          }).catch(() => {})
        }
        if (scope === 'state' && stateSessionTarget) {
          flushPersistStateSession(stateSessionTarget, {
            history: historyRef.current,
            chatInput,
            pendingTaskHint,
            loadedPlanContext,
            neighborContextConfig,
            seq: seqRef.current,
          }).catch(() => {})
        }
        if (scope === 'memory' && memorySessionTarget) {
          flushPersistMemorySession(memorySessionTarget, {
            history: historyRef.current,
            chatInput,
            pendingTaskHint,
            loadedPlanContext,
            neighborContextConfig,
            seq: seqRef.current,
          }).catch(() => {})
        }
      }
    }
  }

  const guardPlanScopeMismatch = useCallback((systemAction, historySnapshot = history) => {
    if (scope !== 'plan' || !planSessionTarget || !systemAction?.action) return null
    return checkPlanSessionScopeMismatch(planSessionTarget, systemAction, {
      discussionText: buildPlanDiscussionContext(historySnapshot),
    })
  }, [scope, planSessionTarget, history])

  const handleAgentMeta = (meta, historySnapshot = history) => {
    const norm = normalizeAgentMeta(meta, scope)
    setActiveTask({
      id: `task-${seqRef.current}`,
      task: norm.task,
      status: norm.needsInput ? 'awaiting_input' : norm.needsExecute ? 'ready' : 'done',
      label: norm.taskLabel,
    })

    if (norm.needsExecute && norm.systemAction) {
      const gateMsg = assertStateTraceGate(norm.systemAction.action)
      if (gateMsg) {
        setPendingAction(null)
        setHistory((p) => [...p, { id: `gate-${Date.now()}`, role: 'error', content: gateMsg }])
        return
      }
      let systemActionToQueue = normalizePlanAction(norm.systemAction, historySnapshot)
      // Chat Agent 禁止直接 trace_patch（易手写非法 target）；改走系统补录建议工作流
      if (scope === 'state' && systemActionToQueue?.action === 'trace_patch') {
        systemActionToQueue = {
          action: 'trace_patch_suggest',
          params: {
            ...(systemActionToQueue.params || {}),
            chapter_num: Number(systemActionToQueue.params?.chapter_num || realChapter),
            user_hint: String(
              systemActionToQueue.params?.user_hint
              || '对照正文与当前追踪，生成可落盘的结构化补录建议（含 chapter_synopsis）',
            ).trim(),
          },
        }
      }
      const scopeMismatch = guardPlanScopeMismatch(systemActionToQueue, historySnapshot)
      if (scopeMismatch) {
        setPendingAction(null)
        setHistory((p) => [
          ...p,
          { id: `scope-${Date.now()}`, role: 'assistant', content: scopeMismatch.message },
        ])
        return
      }
      // 流式系统工作流：直接执行（工作空间气泡即确认界面），不再弹 pendingAction 确认条
      if (STREAM_PIPELINE_ACTIONS.has(systemActionToQueue?.action)) {
        setPendingAction(null)
        runSystemAction(systemActionToQueue, norm)
        return
      }
      setPendingAction({
        systemAction: systemActionToQueue,
        meta: norm,
        confirmTitle: norm.confirmTitle,
        confirmSummary: norm.confirmSummary,
      })
      return
    }

    setPendingAction(null)
  }

  const confirmPending = () => {
    if (!pendingAction?.systemAction) return
    runSystemAction(pendingAction.systemAction, pendingAction.meta)
  }

  const fillRequestHandledRef = useRef(null)
  const handleSendRef = useRef(null)

  const handleSend = async (text, taskHint = '') => {
    const msg = String(text || '').trim()
    if (!msg || busy) return
    const requestEpoch = streamEpochRef.current
    const isCurrentRequest = () => requestEpoch === streamEpochRef.current
    if (!novelName) {
      setHistory((p) => [...p, { id: `e-${Date.now()}`, role: 'error', content: '缺少小说上下文' }])
      return
    }
    if (scope === 'plan' && !planSessionTarget) {
      setHistory((p) => [...p, { id: `e-${Date.now()}`, role: 'error', content: '请先从左侧选择卷或块' }])
      return
    }
    if (scope === 'state' && !stateSessionTarget) {
      setHistory((p) => [...p, {
        id: `e-${Date.now()}`,
        role: 'error',
        content: realChapter
          ? '无法定位本章所属卷，请从左侧卷宗选择卷或章节后再试'
          : '请先从左侧卷宗选择卷，或点击中间栏章节行',
      }])
      return
    }
    if (
      scope === 'state'
      && chapterGate
      && !chapterGate.ready
      && isStateTraceAnalysisTask(taskHint, msg)
    ) {
      setHistory((p) => [...p, {
        id: `gate-${Date.now()}`,
        role: 'error',
        content: chapterGate.reason || '当前章节尚未满足审阅/补录条件',
      }])
      return
    }
    if (/^重试(?:规划)?$/i.test(msg) && retryPlanAction?.systemAction) {
      runSystemAction(retryPlanAction.systemAction, retryPlanAction.meta)
      return
    }
    // 记忆系统：用户确认 entity_enrich 建议 → 直接 entity_patch 落盘，禁止 Chat 再次调度 entity_enrich
    if (
      scope === 'memory'
      && (isAffirmativeUserMessage(msg) || isEntityPatchApplyIntent(msg))
    ) {
      const pendingEnrich = findLatestPendingEntityEnrich(history)
      if (pendingEnrich) {
        lastSendTextRef.current = msg
        setPendingAction(null)
        setSteps([])
        const userId = `u-${++seqRef.current}-${Date.now()}`
        setHistory((p) => [...p, { id: userId, role: 'user', content: msg }])
        handleApplyEntityEnrichSuggestion(pendingEnrich.id, pendingEnrich)
        return
      }
    }
    // 状态追踪：用户说「补录」→ 直接调度 trace_patch_suggest，不让 Chat Agent 手写 trace_suggestions
    if (scope === 'state' && isTracePatchApplyIntent(msg)) {
      if (chapterGate && !chapterGate.ready) {
        setHistory((p) => [...p, {
          id: `gate-${Date.now()}`,
          role: 'error',
          content: chapterGate.reason || '当前章节尚未满足补录条件',
        }])
        return
      }
      const ch = Number(realChapter)
      if (!ch || ch < 1) {
        setHistory((p) => [...p, { id: `e-${Date.now()}`, role: 'error', content: '请先从中间栏选择章节' }])
        return
      }
      const pipeErr = assertPipelineAgentReady('trace_patch_suggest')
      if (pipeErr) {
        setHistory((p) => [...p, { id: `pipe-${Date.now()}`, role: 'error', content: pipeErr }])
        return
      }
      lastSendTextRef.current = msg
      setPendingAction(null)
      setSteps([])
      const userId = `u-${++seqRef.current}-${Date.now()}`
      setHistory((p) => [...p, { id: userId, role: 'user', content: msg }])
      setActiveTask({
        id: `task-${seqRef.current}`,
        task: 'trace_patch_suggest',
        status: 'running',
        label: taskLabel('trace_patch_suggest'),
      })
      runSystemAction(
        {
          action: 'trace_patch_suggest',
          params: { chapter_num: ch, user_hint: msg },
        },
        { task: 'trace_patch_suggest', taskLabel: taskLabel('trace_patch_suggest') },
      )
      return
    }
    if (!agentReady.ready) {
      const reason = agentReady.reason === 'invalid'
        ? `${scopeAgentLabel} 模型已失效`
        : `${scopeAgentLabel} 未配置`
      setHistory((p) => [...p, { id: `e-${Date.now()}`, role: 'error', content: reason }])
      return
    }

    lastSendTextRef.current = msg
    setPendingAction(null)
    setSteps([])
    const userId = `u-${++seqRef.current}-${Date.now()}`
    const aid = `a-${seqRef.current}-${Date.now()}`
    setHistory((p) => [
      ...p,
      { id: userId, role: 'user', content: msg },
      { id: aid, role: 'assistant', content: '' },
    ])
    setBusy(true)
    setActiveTask({
      id: `task-${seqRef.current}`,
      task: taskHint || 'chat',
      status: 'running',
      label: taskLabel(taskHint || 'chat'),
    })

    let chunks = ''
    let thinkingChunks = ''
    let lastMeta = null
    try {
      const stop = sseWorkbenchChat(
        novelName,
        buildBody(msg, taskHint),
        (evt) => {
          if (!isCurrentRequest()) return
          const t = String(evt?.type || '')
          if (t === 'step') upsertStep(evt.step)
          else if (t === 'thinking') {
            setHistory((p) => patchListItemById(p, aid, { thinking: 'Agent 正在理解你的意图…' }))
          } else if (t === 'thinking_delta') {
            thinkingChunks += String(evt.delta || '')
            setHistory((p) => patchListItemById(p, aid, { thinking: thinkingChunks }))
          } else if (t === 'delta') {
            chunks += String(evt.delta || '')
            const content = resolveStreamDisplay(evt, chunks)
            const patch = { content, streamRaw: chunks }
            if (String(content || '').trim()) patch.thinking = ''
            setHistory((p) => patchListItemById(p, aid, patch))
          } else if (t === 'message') {
            const display = String(evt.message || resolveStreamDisplay(evt, chunks) || chunks)
            lastMeta = evt.task || lastMeta
            setHistory((p) => p.map((m) => (
              m.id === aid
                ? {
                  ...m,
                  content: display,
                  streamRaw: '',
                  thinking: '',
                  task: lastMeta?.task,
                  taskLabel: lastMeta?.task_label,
                }
                : m
            )))
          } else if (t === 'task') lastMeta = evt.task
          else if (t === 'system_action') {
            lastMeta = { ...(lastMeta || {}), system_action: evt.system_action, task: evt.task || lastMeta?.task }
          } else if (t === 'done') {
            if (lastMeta) handleAgentMeta(lastMeta, historyRef.current)
            setBusy(false)
            stopRef.current = null
          } else if (t === 'error') {
            setHistory((p) => [
              ...p.filter((m) => m.id !== aid),
              { id: `e-${Date.now()}`, role: 'error', content: String(evt.message || '失败') },
            ])
            setActiveTask((prev) => (prev ? { ...prev, status: 'error' } : prev))
            setBusy(false)
          }
        },
        (err) => {
          if (!isCurrentRequest()) return
          setHistory((p) => [
            ...p.filter((m) => m.id !== aid),
            { id: `e-${Date.now()}`, role: 'error', content: String(err?.message || '请求失败') },
          ])
          setBusy(false)
        },
      )
      if (isCurrentRequest()) stopRef.current = stop
      else stop?.()
    } catch {
      if (isCurrentRequest()) setBusy(false)
    }
  }

  handleSendRef.current = handleSend

  useEffect(() => {
    const req = agentPromptRequest
    if (!req?.id || fillRequestHandledRef.current === req.id) return
    if (scope !== 'plan' || !planSessionTarget) return
    if (busy || executing) return
    fillRequestHandledRef.current = req.id
    const text = String(req.text || '').trim()
    if (!text) return
    setChatInput(text)
    setPendingTaskHint(req.level === 'chapter' ? 'plan_patch' : 'review')
  }, [agentPromptRequest, scope, planSessionTarget, busy, executing])

  const handleQuick = (key, item = null) => {
    if (key === 'refresh-state') {
      setPendingAction({
        confirmTitle: '状态更新',
        confirmSummary: '调用系统状态更新工作流，刷新最新章节状态记忆',
        systemAction: { action: 'state_update', params: { user_hint: '刷新全书/最新章状态记忆' } },
        meta: { task: 'state_update', taskLabel: taskLabel('state_update') },
      })
      return
    }
    if (key === 'verify-trace' && scope === 'state') {
      if (chapterGate && !chapterGate.ready) {
        setChatInput('')
        setHistory((p) => [...p, { id: `gate-${Date.now()}`, role: 'error', content: chapterGate.reason }])
        return
      }
      setPendingTaskHint('trace_review')
      return
    }
    if (key === 'state_update' && scope === 'state') {
      setChatInput('')
      const pipeErr = assertPipelineAgentReady('state_update')
      if (pipeErr) {
        setHistory((p) => [...p, { id: `pipe-${Date.now()}`, role: 'error', content: pipeErr }])
        return
      }
      const ch = Number(realChapter)
      if (!ch || ch !== Number(latestChapter)) {
        setHistory((p) => [...p, {
          id: `e-${Date.now()}`,
          role: 'error',
          content: '状态追踪工作流仅对最新章节开放，请切换到最新章后再试',
        }])
        return
      }
      const hint = SCOPE_QUICK_PROMPT.state_update
      setPendingAction({
        confirmTitle: '状态追踪',
        confirmSummary: `对第 ${ch} 章重跑状态更新工作流，生成本章 state_traces 记录`,
        systemAction: {
          action: 'state_update',
          params: { chapter_num: ch, user_hint: hint },
        },
        meta: { task: 'state_update', taskLabel: taskLabel('state_update') },
      })
      return
    }
    if (key === 'enrich' && scope === 'memory') {
      const eid = String(entityId || entityCard?.entity_id || '').trim()
      if (!eid) {
        setHistory((p) => [...p, { id: `e-${Date.now()}`, role: 'error', content: '请先选择要补全的实体' }])
        return
      }
      setPendingTaskHint('entity_patch')
      return
    }
    if (key === 'patch-suggest' && scope === 'state') {
      if (chapterGate && !chapterGate.ready) {
        setChatInput('')
        setHistory((p) => [...p, { id: `gate-${Date.now()}`, role: 'error', content: chapterGate.reason }])
        return
      }
      setPendingTaskHint('trace_patch_suggest')
      return
    }
    const actions = customQuickActions
      || (scope === 'plan'
        ? buildPlanQuickActions({
          volKey,
          blockIndex,
          selectedChapter: realChapter,
          busy: busy || executing,
        })
        : SCOPE_QUICK_ACTIONS[scope] || [])
    const hint = item?.taskHint || actions.find((a) => a.key === key)?.taskHint || ''
    setPendingTaskHint(hint)
  }

  const quickActions = useMemo(() => {
    if (customQuickActions) {
      return customQuickActions.map((a) => ({
        ...a,
        prompt: a.prompt || SCOPE_QUICK_PROMPT[a.key] || '',
      }))
    }
    if (scope === 'plan') {
      return buildPlanQuickActions({
        volKey,
        blockIndex,
        selectedChapter: realChapter,
        busy: busy || executing,
      })
    }
    return (SCOPE_QUICK_ACTIONS[scope] || []).map((a) => ({
      ...a,
      prompt: a.prompt || SCOPE_QUICK_PROMPT[a.key] || '',
    }))
  }, [customQuickActions, scope, volKey, blockIndex, realChapter, busy, executing])

  const planInputToolbar = useMemo(() => {
    if (scope !== 'plan' || !realChapter) return []
    return []
  }, [scope, realChapter, neighborContextConfig, neighborPickerOpen])

  const toggleEntityContextPicker = useCallback(() => {
    const eid = String(entityId || entityCard?.entity_id || '').trim()
    if (!eid) {
      setHistory((p) => [...p, {
        id: `span-${Date.now()}`,
        role: 'error',
        content: '请先从中间栏选择实体，再调整正文范围',
      }])
      return
    }
    setEntityContextPickerOpen((v) => !v)
  }, [entityId, entityCard?.entity_id])

  const memoryInputToolbar = useMemo(() => {
    if (scope !== 'memory') return []
    const span = Math.max(0, Math.min(Number(entityContextPrevSpan) || 2, 5))
    const eid = String(entityId || entityCard?.entity_id || '').trim()
    const rangeHint = formatEntityContextRange(entityCard, span)
    const meta = `前${span}章 · ${rangeHint}`
    return [{
      key: 'entity-context-span',
      label: '正文范围',
      meta,
      active: entityContextPickerOpen,
      title: eid
        ? '点击选择正文读取范围（出场章及前 N 章）'
        : '请先选择实体；点击将提示',
      onClick: toggleEntityContextPicker,
    }]
  }, [scope, entityCard, entityId, entityContextPrevSpan, entityContextPickerOpen, toggleEntityContextPicker])

  const sendDisabled = scope === 'state' && chapterGate && !chapterGate.ready
  const sendDisabledReason = chapterGate?.reason || ''

  const resolvedEmptyHint = emptyHint || (scope === 'plan'
    ? buildPlanEmptyHint({ volKey, blockIndex, selectedChapter: realChapter })
    : scope === 'state'
      ? buildStateEmptyHint({ volKey, focusChapter: realChapter })
      : scope === 'memory'
        ? buildMemoryEmptyHint({ entityCard, entityType: entityType || memEntityType })
        : null)

  const displayMessages = useMemo(() => {
    if (scope !== 'plan') return history
    return history.map((m) => {
      if (m.kind !== 'plan_stream' || m.running || !m.frozen) return m
      const actions = []
      if (m.applied) {
        actions.push({
          label: m.planScope === 'structure' ? '刷新' : '刷新规划',
          onClick: () => onPlanUpdated?.(),
        })
      }
      if (actions.length === 0) return m
      return { ...m, actions, done: true }
    })
  }, [history, scope, onPlanUpdated])

  const statusBar = useMemo(() => {
    const runningStep = steps.find((s) => s.status === 'running')
    if (sessionSaveError) {
      return {
        label: '会话保存失败',
        detail: sessionSaveError,
        running: false,
      }
    }
    if (pendingAction?.systemAction?.action) {
      return {
        label: taskLabel(systemActionTask(pendingAction.systemAction.action)),
        detail: '待确认',
        running: false,
      }
    }
    if (executing || busy) {
      return {
        label: activeTask?.label || 'Agent',
        detail: runningStep?.label || (busy ? '思考中…' : '执行中…'),
        running: true,
      }
    }
    if (activeTask?.status === 'awaiting_input') {
      return { label: activeTask.label, detail: '等待补充', running: false }
    }
    if (activeTask?.status === 'done' && activeTask.label) {
      return { label: activeTask.label, detail: '已完成', running: false }
    }
    return null
  }, [pendingAction, executing, busy, activeTask, steps, sessionSaveError])

  const actionConfirm = pendingAction ? (
    <AgentActionConfirm
      title={pendingAction.confirmTitle}
      summary={pendingAction.confirmSummary}
      confirmLabel="立即执行"
      cancelLabel="继续聊"
      compact={scope !== 'plan'}
      autoCountdownSeconds={scope === 'plan' ? 0 : AGENT_CONFIRM_COUNTDOWN_SEC}
      onConfirm={confirmPending}
      onCancel={() => setPendingAction(null)}
      disabled={busy || executing}
    />
  ) : (retryPlanAction?.systemAction?.action === 'generate_plan'
      || retryPlanAction?.systemAction?.action === 'plot_plan_work')
    && activeTask?.status === 'error' ? (
    <AgentActionConfirm
      title={retryPlanAction?.systemAction?.action === 'plot_plan_work' ? '结构规划失败' : '剧情规划失败'}
      summary="上次执行未成功，可重试"
      confirmLabel="重试"
      cancelLabel="取消"
      compact={scope !== 'plan'}
      autoCountdownSeconds={scope === 'plan' ? 0 : AGENT_CONFIRM_COUNTDOWN_SEC}
      onConfirm={() => {
        if (retryPlanAction) runSystemAction(retryPlanAction.systemAction, retryPlanAction.meta)
      }}
      onCancel={() => {
        setRetryPlanAction(null)
        setActiveTask((prev) => (prev?.status === 'error' ? null : prev))
      }}
      disabled={busy || executing}
    />
  ) : null

  const handleApplyEntityEnrichSuggestion = async (msgId, enrichMsg) => {
    const msg = enrichMsg || historyRef.current.find((m) => m.id === msgId)
    if (!msg || msg.applied) return
    const uiEntityId = String(entityId || entityCard?.entity_id || entityCard?.id || msg.entityId || '').trim()
    const targetCheck = validateEntityPatchTarget({
      suggestEntityId: msg.entityId,
      uiEntityId,
      suggestEntityName: msg.entityName,
      uiEntityName: entityCard?.name,
    })
    if (!targetCheck.ok) {
      setHistory((p) => [...p, { id: `e-${Date.now()}`, role: 'error', content: targetCheck.message }])
      return
    }
    const enrichText = String(msg.enrichSummary || msg.streamText || '').trim()
    const parsed = parseEntityEnrichSuggestionsDetailed(enrichText)
    const entityFields = parsed.entityFields
    const fieldCount = countEntityFieldLeaves(entityFields)
    const tableRows = parsed.tableRows || countEntityEnrichTableRows(enrichText)
    if (!fieldCount) {
      const hints = []
      if (parsed.unrecognized?.length) {
        hints.push(`未识别字段：${parsed.unrecognized.slice(0, 4).join('、')}${parsed.unrecognized.length > 4 ? '…' : ''}`)
      }
      if (parsed.skipped?.length) {
        hints.push(`${parsed.skipped.length} 项为「待补充」或空值`)
      }
      setHistory((p) => [...p, {
        id: `e-${Date.now()}`,
        role: 'error',
        content: tableRows
          ? `未能解析出可写入字段。${hints.join('；') || '表格中的字段均为「待补充」或格式无法识别。'}请重新运行分析，或手动说明要写入的字段。`
          : '无法从补全分析结果解析出可写入字段。请确认输出包含「字段 | 建议值」表格后重试。',
      }])
      return
    }
    try {
      setEntityPatchApplyBusyId(msgId)
      await runSystemAction(
        {
          action: 'entity_patch',
          params: {
            entity_id: targetCheck.entityId,
            entity_type: entityType || memEntityType || 'characters',
            entity_fields: entityFields,
            user_hint: '从 entity_enrich 建议确认落盘',
          },
        },
        { task: 'entity_patch', taskLabel: taskLabel('entity_patch') },
      )
      setHistory((p) => p.map((m) => (
        m.id === msgId
          ? freezeEntityEnrichStreamMessage(m, m.streamText || enrichText, {
            enrichSummary: enrichText,
            entityId: targetCheck.entityId,
            entityName: String(entityCard?.name || msg.entityName || '').trim(),
            applied: true,
            appliedCount: fieldCount,
            userHint: m.userHint,
          })
          : m
      )))
      if (tableRows > fieldCount || parsed.skipped?.length || parsed.unrecognized?.length) {
        const parts = [`已落盘 ${fieldCount} 个字段。`]
        if (parsed.skipped?.length) {
          parts.push(`${parsed.skipped.length} 项为「待补充」或空值未写入。`)
        }
        if (parsed.unrecognized?.length) {
          parts.push(`未识别字段：${parsed.unrecognized.slice(0, 5).join('、')}${parsed.unrecognized.length > 5 ? '…' : ''}。`)
        }
        setHistory((p) => [...p, {
          id: `warn-${Date.now()}`,
          role: 'assistant',
          content: parts.join(''),
        }])
      }
    } catch (e) {
      setHistory((p) => [...p, {
        id: `e-${Date.now()}`,
        role: 'error',
        content: `落盘失败：${e?.message || '未知错误'}`,
      }])
    } finally {
      setEntityPatchApplyBusyId('')
    }
  }

  const handleApplyTracePatchSuggestion = async (msgId, suggestions, chapterNumOverride) => {
    if (!msgId || !Array.isArray(suggestions) || suggestions.length === 0) return
    if (typeof onAgentTracePatch !== 'function') {
      setHistory((p) => [...p, {
        id: `e-${Date.now()}`,
        role: 'error',
        content: '当前上下文不支持落盘追踪补录',
      }])
      return
    }
    const suggestChapter = Number(chapterNumOverride)
    const targetCheck = validateTracePatchTarget({
      suggestChapter,
      uiChapter: realChapter,
    })
    if (!targetCheck.ok) {
      setHistory((p) => [...p, { id: `e-${Date.now()}`, role: 'error', content: targetCheck.message }])
      return
    }
    const chapterNum = targetCheck.chapterNum
    try {
      setTracePatchApplyBusyId(msgId)
      const result = await onAgentTracePatch({
        chapter_num: chapterNum,
        trace_suggestions: suggestions,
        user_hint: '从 trace_patch_suggest 建议落盘',
      })
      const applied = Number(result?.applied_count ?? 0) || 0
      const patchErrors = Array.isArray(result?.errors) ? result.errors.filter(Boolean) : []
      if (applied <= 0) {
        setHistory((p) => [...p, {
          id: `e-${Date.now()}`,
          role: 'error',
          content: patchErrors.length
            ? `落盘失败，${patchErrors.length} 项均未写入：\n${patchErrors.slice(0, 5).join('\n')}`
            : '落盘失败：没有任何补录项被写入，请重新生成补录建议。',
        }])
        return
      }
      setHistory((p) => p.map((m) => (
        m.id === msgId
          ? freezeTracePatchSuggestStreamMessage(m, m.streamText || '', {
            traceSuggestions: suggestions,
            chapterNum,
            applied: true,
            appliedCount: applied,
            userHint: m.userHint,
          })
          : m
      )))
      appendExecutionMemory(setHistory, 'trace_patch', patchErrors.length
        ? `✓ 部分落盘 ${applied} 项；失败 ${patchErrors.length} 项`
        : `✓ 已落盘 ${applied} 项`, {
        chapterNum,
        appliedCount: applied,
        errors: patchErrors,
      })
      if (patchErrors.length) {
        setHistory((p) => [...p, {
          id: `e-${Date.now()}`,
          role: 'error',
          content: `部分落盘成功（${applied} 项），以下 ${patchErrors.length} 项失败：\n${patchErrors.slice(0, 5).join('\n')}`,
        }])
      }
      await onScopedDataRefresh?.('trace_patch', { chapterNum })
    } catch (e) {
      setHistory((p) => [...p, {
        id: `e-${Date.now()}`,
        role: 'error',
        content: `落盘失败：${e?.message || '未知错误'}`,
      }])
    } finally {
      setTracePatchApplyBusyId('')
    }
  }

  const handleClearHistory = async () => {
    if (busy || executing) return
    const previousSnapshot = persistSnapshotRef.current
    clearTimeout(persistTimerRef.current)
    persistTimerRef.current = null
    persistSkipRef.current = true
    setHistory([])
    setChatInput('')
    setPendingTaskHint('')
    setPendingAction(null)
    setSteps([])
    setRetryPlanAction(null)
    activePlanMsgIdRef.current = null
    activeStructureMsgIdRef.current = null
    activeStateMsgIdRef.current = null
    activeTraceReviewMsgIdRef.current = null
    activeTracePatchSuggestMsgIdRef.current = null
    seqRef.current = 0
    const emptySnap = {
      history: [],
      chatInput: '',
      pendingTaskHint: '',
      loadedPlanContext: null,
      neighborContextConfig: { ...DEFAULT_NEIGHBOR_CONTEXT_CONFIG },
      seq: 0,
      cleared: true,
    }
    if (scope === 'plan' && planSessionTarget) {
      const key = planMemoryKey
      try {
        await enqueueSessionPersist(
          key,
          () => clearWorkbenchPlanChat(novelName, planSessionTarget),
        )
        setSessionSaveError('')
      } catch (error) {
        setSessionSaveError(String(error?.message || '规划 Agent 会话清空失败'))
        restoreFromSnapshot({
          chatHistory: previousSnapshot.history || [],
          chatInput: previousSnapshot.chatInput || '',
          pendingTaskHint: previousSnapshot.pendingTaskHint || '',
          loadedPlanContext: previousSnapshot.loadedPlanContext || null,
          neighborContextConfig: previousSnapshot.neighborContextConfig,
          seq: previousSnapshot.seq || 0,
        })
        persistSkipRef.current = false
        return
      }
      loadedCtxKeyRef.current = key
      sessionStoreRef.current[key] = emptySnap
      persistSkipRef.current = false
      return
    }
    if (scope === 'state' && stateSessionTarget) {
      try {
        await clearWorkbenchStateChat(novelName, stateSessionTarget)
      } catch {
        /* noop */
      }
      loadedCtxKeyRef.current = stateMemoryKey
      sessionStoreRef.current[stateMemoryKey] = emptySnap
      persistSkipRef.current = false
      return
    }
    if (scope === 'memory' && memorySessionTarget) {
      try {
        await clearWorkbenchMemoryChat(novelName)
      } catch {
        /* noop */
      }
      loadedCtxKeyRef.current = memoryMemoryKey
      sessionStoreRef.current[memoryMemoryKey] = emptySnap
      persistSkipRef.current = false
      return
    }
    if (novelName && realChapter != null && realChapter >= 1) {
      const key = `${novelName}:${scope}:${realChapter}`
      try {
        await clearWorkbenchChapterChat(novelName, realChapter, scope)
      } catch {
        /* noop */
      }
      loadedCtxKeyRef.current = key
      sessionStoreRef.current[key] = emptySnap
    }
    persistSkipRef.current = false
  }

  return (
    <AgentChat
      title={title || SCOPE_TITLE[scope] || 'AI Agent'}
      subtitle={subtitle}
      messages={displayMessages}
      sending={busy || executing}
      placeholder={SCOPE_PLACEHOLDER[scope] || ''}
      inputValue={chatInput}
      setInputValue={(v) => {
        setChatInput(v)
        if (!String(v || '').trim()) setPendingTaskHint('')
      }}
      onSend={(text) => {
        const hint = pendingTaskHint
        setPendingTaskHint('')
        handleSend(text, hint)
      }}
      onStop={() => {
        const interruptedPlanId = activePlanMsgIdRef.current
        const interruptedStructureId = activeStructureMsgIdRef.current
        streamEpochRef.current += 1
        try { stopRef.current?.() } catch { /* noop */ }
        try { structureStopRef.current?.() } catch { /* noop */ }
        stopRef.current = null
        structureStopRef.current = null
        activePlanMsgIdRef.current = null
        activeStructureMsgIdRef.current = null
        if (interruptedPlanId || interruptedStructureId) {
          setHistory((messages) => messages.map((message) => {
            if (message.id !== interruptedPlanId && message.id !== interruptedStructureId) return message
            return freezePlanStreamMessage(
              message,
              message.streamText || '（操作已停止）',
              {
                chapterNum: realChapter,
                planScope: message.id === interruptedStructureId ? 'structure' : 'chapter',
                scopeLabel: message.scopeLabel,
                userHint: message.userHint,
                applied: false,
              },
            )
          }))
        }
        setBusy(false)
        setExecuting(false)
      }}
      quickActions={quickActions}
      onQuickAction={handleQuick}
      onClearHistory={handleClearHistory}
      emptyHint={resolvedEmptyHint}
      statusBar={statusBar}
      actionConfirm={actionConfirm}
      inputToolbarItems={scope === 'memory' ? memoryInputToolbar : planInputToolbar}
      sendDisabled={sendDisabled}
      sendDisabledReason={sendDisabledReason}
      onApplyTracePatchSuggestion={handleApplyTracePatchSuggestion}
      tracePatchApplyBusyId={tracePatchApplyBusyId}
      onApplyEntityEnrichSuggestion={handleApplyEntityEnrichSuggestion}
      entityPatchApplyBusyId={entityPatchApplyBusyId}
      inputPopover={neighborPickerOpen ? (
        <div className="agent-refine-picker-popover">
          <NeighborContextPicker
            pickerMode
            value={neighborContextConfig}
            onChange={setNeighborContextConfig}
            onClose={() => setNeighborPickerOpen(false)}
          />
        </div>
      ) : entityContextPickerOpen ? (
        <div className="agent-refine-picker-popover">
          <EntityContextSpanPicker
            pickerMode
            value={entityContextPrevSpan}
            entityCard={entityCard}
            onChange={setEntityContextPrevSpan}
            onClose={() => setEntityContextPickerOpen(false)}
          />
        </div>
      ) : null}
    />
  )
}
