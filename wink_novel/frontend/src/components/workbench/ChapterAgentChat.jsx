import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { showAppError } from '../../appNotice'
import {
  clearWorkbenchChapterChat,
  getWorkbenchChapterChat,
  saveWorkbenchChapterChat,
  sseWorkbenchChat,
} from '../../api'
import { BOOK_AGENTS, buildEffectiveAgentMapFromStore, getAgentReadiness } from '../../bookAgents'
import {
  appendExecutionMemory,
  buildChatHistoryForAgent,
  buildPlanDiscussionContext,
  enrichPlanUserHint,
  DEFAULT_NEIGHBOR_CONTEXT_CONFIG,
  formatNeighborContextMeta,
  neighborContextConfigForApi,
  normalizeNeighborContextConfig,
  enrichSystemUserHint,
  formatLogicReviewForChat,
  formatPlanFields,
  formatStateUpdateForChat,
  freezeLogicStreamMessage,
  freezePlanStreamMessage,
  freezeStateStreamMessage,
  freezeRefineStreamMessage,
  normalizeAgentMeta,
  resolveStreamDisplay,
  isLogicRecheckRequest,
  taskLabel,
} from '../../workbenchAgentUtils'
import { patchListItemById } from '../../utils/streamingState'
import {
  buildWorkbenchSessionPayload,
  pickChatHistoryForRestore,
  restoreWorkbenchSession,
} from '../../workbenchChatPersist'
import {
  executeChapterSystemAction,
  systemActionTask,
} from '../../workbenchSystemActions'
import { countChapterChars } from '../../textUtils'
import RefinePromptPanel from '../RefinePromptPanel'
import WriterPromptPicker from '../WriterPromptPicker'
import AgentActionConfirm, { AGENT_CONFIRM_COUNTDOWN_SEC } from './AgentActionConfirm'
import AgentChat from './AgentChat'
import NeighborContextPicker from './NeighborContextPicker'

function emptyChapterSession() {
  return {
    chatHistory: [],
    chatInput: '',
    pendingTaskHint: '',
    activeTask: null,
    pendingAction: null,
    steps: [],
    lastRefineHint: '',
    lastStateHint: '',
    loadedPlanContext: null,
    neighborContextConfig: { ...DEFAULT_NEIGHBOR_CONTEXT_CONFIG },
    seq: 0,
  }
}

export const CHAPTER_QUICK = [
  { key: 'plan_patch', label: '剧情规划', icon: '🧩', taskHint: 'plan_patch', prompt: '我想规划本章剧情，请先帮我理清方向和关键节拍。' },
  { key: 'plot_analysis', label: '剧情分析', icon: '🧭', taskHint: 'plot_analysis', prompt: '请从主线、伏笔和冲突曲线分析当前剧情走向。' },
  { key: 'write', label: '正文编写', icon: '✍', taskHint: 'write', prompt: '我想写本章正文，请先帮我理清要写什么、有哪些需要注意的。' },
  { key: 'chapter_analysis', label: '章节检验', icon: '🔬', taskHint: 'chapter_analysis', prompt: '请执行逻辑检验对本章的结构、节奏和连贯性进行检验，指出问题与改法。' },
  { key: 'refine', label: '正文润色', icon: '✨', taskHint: 'refine', prompt: '我想润色本章，请先确认润色范围和重点。' },
  { key: 'state_update', label: '状态更新', icon: '📊', taskHint: 'state_update', prompt: '请分析本章应更新哪些状态，并说明是否建议跑系统更新。' },
]

function upsertChatMessage(setter, id, msg) {
  setter((p) => {
    const idx = p.findIndex((m) => m.id === id)
    if (idx < 0) return [...p, { ...msg, id }]
    const next = p.slice()
    next[idx] = { ...next[idx], ...msg, id }
    return next
  })
}

export default forwardRef(function ChapterAgentChat({
  novelName,
  selectedChapter,
  volKey = null,
  blockIndex = null,
  onApplyPlanFields,
  onSystemWrite,
  onWriteStart,
  onWriteEnd,
  onSystemRefine,
  onPrepareLogicCheck,
  onLogicCheckDone,
  onLogicCheckError,
  onPrepareStateUpdate,
  onStateUpdateDone,
  onStateUpdateError,
  ensurePlotPlan,
  refineRunning,
  refineDone,
  refineText,
  onReplaceWithRefine,
  onOpenRefineCompare,
  onRefinePromptUpdated,
  onWriterPromptUpdated,
  refinePromptLabel = '',
  refinePromptSource = '',
  writerPromptLabel = '',
  writerPromptSource = '',
  isLogicRecheckBusy,
  isRefreshingStateMemory,
  isGenControlsDisabled,
  savingContent,
  running,
  agentMaps,
  chapterSnapshot = '',
  activeWorkflowId = '',
  onQuickActionsChange,
}, ref) {
  const [chatHistory, setChatHistory] = useState([])
  const [chatBusy, setChatBusy] = useState(false)
  const [executing, setExecuting] = useState(false)
  const [chatInput, setChatInput] = useState('')
  const [pendingTaskHint, setPendingTaskHint] = useState('')
  const [activeTask, setActiveTask] = useState(null)
  const [pendingAction, setPendingAction] = useState(null)
  const [steps, setSteps] = useState([])
  const lastRefineHintRef = useRef('')
  const lastStateHintRef = useRef('')
  const activeRefineMsgIdRef = useRef(null)
  const activePlanMsgIdRef = useRef(null)
  const activeLogicMsgIdRef = useRef(null)
  const activeStateMsgIdRef = useRef(null)
  const lastSendTextRef = useRef('')
  const [retryPlanAction, setRetryPlanAction] = useState(null)
  const sessionStoreRef = useRef({})
  const prevChapterCtxRef = useRef({ novel: '', chapter: null })
  const persistTimerRef = useRef(null)
  const loadedChapterKeyRef = useRef('')
  const persistSkipRef = useRef(false)
  const stopRef = useRef(null)
  const seqRef = useRef(0)
  const [loadedPlanContext, setLoadedPlanContext] = useState(null)
  const [neighborContextConfig, setNeighborContextConfig] = useState(
    () => ({ ...DEFAULT_NEIGHBOR_CONTEXT_CONFIG }),
  )
  const [refinePickerOpen, setRefinePickerOpen] = useState(false)
  const [writerPickerOpen, setWriterPickerOpen] = useState(false)
  const [neighborPickerOpen, setNeighborPickerOpen] = useState(false)
  const chatHistoryRef = useRef(chatHistory)
  const persistSnapshotRef = useRef({})

  useEffect(() => {
    chatHistoryRef.current = chatHistory
  }, [chatHistory])

  useEffect(() => {
    persistSnapshotRef.current = {
      chatHistory,
      chatInput,
      pendingTaskHint,
      lastRefineHint: lastRefineHintRef.current,
      lastStateHint: lastStateHintRef.current,
      loadedPlanContext,
      neighborContextConfig,
      seq: seqRef.current,
      activeTask,
      pendingAction,
      steps,
    }
  }, [
    chatHistory,
    chatInput,
    pendingTaskHint,
    loadedPlanContext,
    neighborContextConfig,
    activeTask,
    pendingAction,
    steps,
  ])

  const restoreSession = useCallback((saved) => {
    const s = saved || emptyChapterSession()
    setChatHistory(s.chatHistory || [])
    setChatInput(s.chatInput || '')
    setPendingTaskHint(s.pendingTaskHint || '')
    setActiveTask(s.activeTask || null)
    setPendingAction(s.pendingAction || null)
    setSteps(s.steps || [])
    setChatBusy(false)
    setExecuting(false)
    lastRefineHintRef.current = s.lastRefineHint || ''
    lastStateHintRef.current = s.lastStateHint || ''
    setLoadedPlanContext(s.loadedPlanContext || null)
    setNeighborContextConfig(
      normalizeNeighborContextConfig(s.neighborContextConfig || DEFAULT_NEIGHBOR_CONTEXT_CONFIG),
    )
    activeRefineMsgIdRef.current = null
    activePlanMsgIdRef.current = null
    activeLogicMsgIdRef.current = null
    activeStateMsgIdRef.current = null
    seqRef.current = s.seq || 0
  }, [])

  const flushPersistSession = useCallback(async (novel, chapter, snapshot) => {
    if (!novel || chapter == null) return
    const payload = buildWorkbenchSessionPayload({
      messages: snapshot.chatHistory,
      chatInput: snapshot.chatInput,
      pendingTaskHint: snapshot.pendingTaskHint,
      lastRefineHint: snapshot.lastRefineHint,
      lastStateHint: snapshot.lastStateHint,
      loadedPlanContext: snapshot.loadedPlanContext,
      neighborContextConfig: snapshot.neighborContextConfig,
      seq: snapshot.seq,
    })
    try {
      await saveWorkbenchChapterChat(novel, {
        chapter_num: chapter,
        scope: 'chapter',
        ...payload,
      })
    } catch {
      /* 离线或后端未就绪时忽略 */
    }
  }, [])

  useEffect(() => {
    let cancelled = false

    const run = async () => {
      const prev = prevChapterCtxRef.current
      const switched = prev.novel !== novelName || prev.chapter !== selectedChapter

      if (switched && prev.novel && prev.chapter != null) {
        const snapshot = persistSnapshotRef.current
        await flushPersistSession(prev.novel, prev.chapter, snapshot)
        sessionStoreRef.current[`${prev.novel}:${prev.chapter}`] = {
          ...snapshot,
        }
        try { stopRef.current?.() } catch { /* noop */ }
        stopRef.current = null
      }

      if (prev.novel !== novelName) {
        sessionStoreRef.current = {}
      }

      if (!novelName || selectedChapter == null) {
        persistSkipRef.current = true
        restoreSession(null)
        loadedChapterKeyRef.current = ''
        persistSkipRef.current = false
        prevChapterCtxRef.current = { novel: novelName, chapter: selectedChapter }
        return
      }

      const key = `${novelName}:${selectedChapter}`
      const mem = sessionStoreRef.current[key]

      try {
        const r = await getWorkbenchChapterChat(novelName, selectedChapter, 'chapter')
        if (cancelled) return
        const restored = restoreWorkbenchSession(r?.data || {})
        const mergedHistory = pickChatHistoryForRestore(mem?.chatHistory, restored.chatHistory)
        persistSkipRef.current = true
        restoreSession({
          ...restored,
          chatHistory: mergedHistory,
          activeTask: null,
          pendingAction: null,
          steps: [],
        })
        loadedChapterKeyRef.current = key
        sessionStoreRef.current[key] = {
          chatHistory: mergedHistory,
          chatInput: restored.chatInput,
          pendingTaskHint: restored.pendingTaskHint,
          activeTask: null,
          pendingAction: null,
          steps: [],
          lastRefineHint: restored.lastRefineHint || mem?.lastRefineHint || '',
          lastStateHint: restored.lastStateHint || mem?.lastStateHint || '',
          loadedPlanContext: restored.loadedPlanContext ?? mem?.loadedPlanContext ?? null,
          neighborContextConfig: restored.neighborContextConfig ?? mem?.neighborContextConfig,
          seq: restored.seq || mem?.seq || 0,
        }
      } catch {
        if (cancelled) return
        persistSkipRef.current = true
        restoreSession(mem || null)
        loadedChapterKeyRef.current = key
      }
      persistSkipRef.current = false
      prevChapterCtxRef.current = { novel: novelName, chapter: selectedChapter }
    }

    run()
    return () => { cancelled = true }
  }, [novelName, selectedChapter, flushPersistSession, restoreSession])

  useEffect(() => {
    if (!novelName || selectedChapter == null) return
    const key = `${novelName}:${selectedChapter}`
    if (loadedChapterKeyRef.current !== key) return
    if (persistSkipRef.current) return

    clearTimeout(persistTimerRef.current)
    persistTimerRef.current = setTimeout(() => {
      flushPersistSession(novelName, selectedChapter, {
        chatHistory,
        chatInput,
        pendingTaskHint,
        lastRefineHint: lastRefineHintRef.current,
        lastStateHint: lastStateHintRef.current,
        loadedPlanContext,
        neighborContextConfig,
        seq: seqRef.current,
      })
      sessionStoreRef.current[key] = {
        ...(sessionStoreRef.current[key] || {}),
        chatHistory,
        chatInput,
        pendingTaskHint,
        lastRefineHint: lastRefineHintRef.current,
        lastStateHint: lastStateHintRef.current,
        loadedPlanContext,
        neighborContextConfig,
        seq: seqRef.current,
      }
    }, 800)

    return () => clearTimeout(persistTimerRef.current)
  }, [
    chatHistory,
    chatInput,
    pendingTaskHint,
    loadedPlanContext,
    neighborContextConfig,
    novelName,
    selectedChapter,
    flushPersistSession,
  ])

  useEffect(() => () => {
    clearTimeout(persistTimerRef.current)
    const ctx = prevChapterCtxRef.current
    if (!ctx.novel || ctx.chapter == null) return
    const snap = persistSnapshotRef.current
    const key = `${ctx.novel}:${ctx.chapter}`
    sessionStoreRef.current[key] = {
      ...(sessionStoreRef.current[key] || {}),
      ...snap,
      activeTask: null,
      pendingAction: null,
      steps: [],
    }
    flushPersistSession(ctx.novel, ctx.chapter, snap)
  }, [flushPersistSession])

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

  const writerAgentLabel = BOOK_AGENTS.find((a) => a.key === 'WriterAgent')?.label || '正文写作 Agent'
  const writerReady = useMemo(() => {
    const effective = buildEffectiveAgentMapFromStore(agentMaps)
    return getAgentReadiness(effective, 'WriterAgent', agentMaps?.validModelIds || [])
  }, [agentMaps])

  const handleAgentMeta = (meta, historySnapshot = chatHistory) => {
    const norm = normalizeAgentMeta(meta, 'chapter')
    setActiveTask({
      id: `task-${seqRef.current}`,
      task: norm.task,
      status: norm.needsInput ? 'awaiting_input' : norm.needsExecute ? 'ready' : 'done',
      label: norm.taskLabel,
    })

    if (norm.needsExecute && norm.systemAction) {
      const action = norm.systemAction
      const systemActionToQueue = action.action === 'generate_plan'
        ? {
          ...action,
          params: {
            ...(action.params || {}),
            user_hint: enrichPlanUserHint(
              action.params?.user_hint || '',
              historySnapshot,
              loadedPlanContext,
            ),
          },
        }
        : action
      setPendingAction({
        systemAction: systemActionToQueue,
        meta: norm,
        confirmTitle: norm.confirmTitle,
        confirmSummary: norm.confirmSummary,
      })
      return
    }

    if (isLogicRecheckRequest(lastSendTextRef.current)) {
      setPendingAction({
        systemAction: {
          action: 'logic_check',
          params: { user_hint: '按当前正文重新执行逻辑检验' },
        },
        meta: norm,
        confirmTitle: '逻辑检验',
        confirmSummary: '调用系统逻辑检验工作流，按当前章节正文重新检验',
      })
      setActiveTask((prev) => ({
        ...prev,
        task: 'logic_check',
        status: 'ready',
        label: taskLabel('logic_check'),
      }))
      return
    }

    setPendingAction(null)
  }

  const runSystemAction = async (systemAction, meta) => {
    if (!systemAction?.action) return
    setExecuting(true)
    setPendingAction(null)
    const execTask = systemActionTask(systemAction.action)
    const execLabel = taskLabel(execTask)
    let hint = String(
      systemAction.params?.user_hint || systemAction.params?.requirement || '',
    ).trim()
    if (systemAction.action === 'generate_plan') {
      hint = enrichPlanUserHint(hint, chatHistory, loadedPlanContext)
    } else if (
      systemAction.action === 'write_chapter'
      || systemAction.action === 'refine_chapter'
      || systemAction.action === 'logic_check'
      || systemAction.action === 'state_update'
    ) {
      hint = enrichSystemUserHint(hint, chatHistory, systemAction.action)
    }
    setRetryPlanAction(null)

    if (systemAction.action === 'refine_chapter') {
      lastRefineHintRef.current = hint
      const msgId = `refine-${Date.now()}`
      activeRefineMsgIdRef.current = msgId
      setChatHistory((p) => [
        ...p,
        {
          id: msgId,
          kind: 'refine_stream',
          running: true,
          done: false,
          frozen: false,
          streamText: '',
          promptLabel: refinePromptLabel || '未配置',
          promptSource: refinePromptSource,
          userHint: hint,
        },
      ])
    }

    if (systemAction.action === 'generate_plan') {
      const msgId = `plan-${Date.now()}`
      activePlanMsgIdRef.current = msgId
      setChatHistory((p) => [
        ...p,
        {
          id: msgId,
          kind: 'plan_stream',
          running: true,
          done: false,
          frozen: false,
          streamText: '',
          chapterNum: selectedChapter,
          userHint: hint,
        },
      ])
    }

    if (systemAction.action === 'logic_check') {
      const msgId = `logic-${Date.now()}`
      activeLogicMsgIdRef.current = msgId
      setChatHistory((p) => [
        ...p,
        {
          id: msgId,
          kind: 'logic_stream',
          running: true,
          done: false,
          frozen: false,
          streamText: '',
          chapterNum: selectedChapter,
        },
      ])
    }

    if (systemAction.action === 'state_update') {
      lastStateHintRef.current = hint
      const msgId = `state-${Date.now()}`
      activeStateMsgIdRef.current = msgId
      setChatHistory((p) => [
        ...p,
        {
          id: msgId,
          kind: 'state_stream',
          running: true,
          done: false,
          frozen: false,
          streamText: '',
          chapterNum: selectedChapter,
          userHint: hint,
        },
      ])
    }

    setActiveTask({
      id: `exec-${Date.now()}`,
      task: execTask,
      status: 'running',
      label: execLabel,
    })
    try {
      const result = await executeChapterSystemAction(
        systemAction.action,
        { ...systemAction.params, user_hint: hint },
        {
          novelName,
          chapterNum: selectedChapter,
          volKey,
          blockIndex,
          activeWorkflowId,
          chatHistory,
          loadedPlanContext,
          neighborContextConfig,
          ensurePlotPlan,
          onWriteStart,
          onWriteEnd,
          onStep: upsertStep,
          onApplyPlanFields: async (fields) => {
            await onApplyPlanFields?.(fields)
            const planMsgId = activePlanMsgIdRef.current
            if (planMsgId) {
              setChatHistory((p) => p.map((m) => (
                m.id === planMsgId
                  ? freezePlanStreamMessage(m, m.streamText || '', {
                    planSummary: formatPlanFields(fields),
                    chapterNum: selectedChapter,
                    userHint: hint,
                  })
                  : m
              )))
              activePlanMsgIdRef.current = null
            }
          },
          onPlanStream: (patch) => {
            const msgId = activePlanMsgIdRef.current
            if (!msgId) return
            const update = {
              kind: 'plan_stream',
              running: patch.running !== false,
              done: Boolean(patch.done),
              frozen: false,
              chapterNum: selectedChapter,
              userHint: hint,
            }
            if (patch.streamText != null) update.streamText = patch.streamText
            if (patch.streamDisplay != null) update.streamDisplay = patch.streamDisplay
            if (patch.thinking != null) update.thinking = patch.thinking
            upsertChatMessage(setChatHistory, msgId, update)
          },
          onSystemWrite: (h) => onSystemWrite?.(h),
          onSystemRefine: (h) => onSystemRefine?.(h),
          prepareLogicCheck: () => onPrepareLogicCheck?.(),
          onLogicStream: (patch) => {
            const msgId = activeLogicMsgIdRef.current
            if (!msgId) return
            const update = {
              kind: 'logic_stream',
              running: patch.running !== false,
              done: Boolean(patch.done),
              frozen: false,
              chapterNum: selectedChapter,
            }
            if (patch.streamText != null) update.streamText = patch.streamText
            if (patch.streamDisplay != null) update.streamDisplay = patch.streamDisplay
            if (patch.thinking != null) update.thinking = patch.thinking
            upsertChatMessage(setChatHistory, msgId, update)
          },
          onLogicCheckDone: async (review) => {
            await onLogicCheckDone?.(review)
            const msgId = activeLogicMsgIdRef.current
            if (msgId && review) {
              setChatHistory((p) => p.map((m) => (
                m.id === msgId
                  ? freezeLogicStreamMessage(m, m.streamText || '', {
                    logicSummary: formatLogicReviewForChat(review),
                    chapterNum: selectedChapter,
                  })
                  : m
              )))
              appendExecutionMemory(setChatHistory, 'logic_check')
              activeLogicMsgIdRef.current = null
            }
          },
          onLogicCheckError: async (e) => {
            await onLogicCheckError?.(e)
            const msgId = activeLogicMsgIdRef.current
            if (msgId) {
              setChatHistory((p) => p.map((m) => (
                m.id === msgId
                  ? freezeLogicStreamMessage(m, m.streamText || `（检验失败：${e?.message || '未知错误'}）`, {
                    chapterNum: selectedChapter,
                  })
                  : m
              )))
              activeLogicMsgIdRef.current = null
            }
          },
          prepareStateUpdate: () => onPrepareStateUpdate?.(),
          onStateStream: (patch) => {
            const msgId = activeStateMsgIdRef.current
            if (!msgId) return
            const update = {
              kind: 'state_stream',
              running: patch.running !== false,
              done: Boolean(patch.done),
              frozen: false,
              chapterNum: selectedChapter,
              userHint: lastStateHintRef.current,
            }
            if (patch.streamText != null) update.streamText = patch.streamText
            if (patch.streamDisplay != null) update.streamDisplay = patch.streamDisplay
            if (patch.thinking != null) update.thinking = patch.thinking
            upsertChatMessage(setChatHistory, msgId, update)
          },
          onStateUpdateDone: async (result) => {
            await onStateUpdateDone?.(result)
            const msgId = activeStateMsgIdRef.current
            if (msgId) {
              setChatHistory((p) => p.map((m) => (
                m.id === msgId
                  ? freezeStateStreamMessage(m, m.streamText || '', {
                    stateSummary: formatStateUpdateForChat(result),
                    chapterNum: selectedChapter,
                    userHint: lastStateHintRef.current,
                  })
                  : m
              )))
              appendExecutionMemory(setChatHistory, 'state_update')
              activeStateMsgIdRef.current = null
            }
          },
          onStateUpdateError: async (e) => {
            await onStateUpdateError?.(e)
            const msgId = activeStateMsgIdRef.current
            if (msgId) {
              setChatHistory((p) => p.map((m) => (
                m.id === msgId
                  ? freezeStateStreamMessage(m, m.streamText || `（更新失败：${e?.message || '未知错误'}）`, {
                    chapterNum: selectedChapter,
                  })
                  : m
              )))
              activeStateMsgIdRef.current = null
            }
          },
        },
      )
      if (result?.cancelled) {
        setActiveTask((prev) => (prev ? { ...prev, status: 'cancelled', label: execLabel } : prev))
        if (systemAction.action === 'refine_chapter' && activeRefineMsgIdRef.current) {
          const msgId = activeRefineMsgIdRef.current
          setChatHistory((p) => p.map((m) => (
            m.id === msgId
              ? { ...m, running: false, done: false, frozen: true, streamText: m.streamText || '（已取消）' }
              : m
          )))
          activeRefineMsgIdRef.current = null
        }
        if (systemAction.action === 'generate_plan' && activePlanMsgIdRef.current) {
          const msgId = activePlanMsgIdRef.current
          setChatHistory((p) => p.map((m) => (
            m.id === msgId
              ? freezePlanStreamMessage(m, m.streamText || '（已取消）', {
                chapterNum: selectedChapter,
                userHint: hint,
              })
              : m
          )))
          activePlanMsgIdRef.current = null
        }
        if (systemAction.action === 'logic_check' && activeLogicMsgIdRef.current) {
          const msgId = activeLogicMsgIdRef.current
          setChatHistory((p) => p.map((m) => (
            m.id === msgId
              ? freezeLogicStreamMessage(m, m.streamText || '（已取消）', { chapterNum: selectedChapter })
              : m
          )))
          activeLogicMsgIdRef.current = null
        }
        if (systemAction.action === 'state_update' && activeStateMsgIdRef.current) {
          const msgId = activeStateMsgIdRef.current
          setChatHistory((p) => p.map((m) => (
            m.id === msgId
              ? freezeStateStreamMessage(m, m.streamText || '（已取消）', { chapterNum: selectedChapter })
              : m
          )))
          activeStateMsgIdRef.current = null
        }
        return
      }
      setActiveTask((prev) => (prev ? {
        ...prev,
        status: 'done',
        applied: Boolean(result?.applied),
      } : prev))
      if (systemAction.action === 'load_plan_context' && result?.loaded?.context) {
        setLoadedPlanContext(result.loaded.context)
        const stats = result.loaded.context.章数统计 || {}
        appendExecutionMemory(
          setChatHistory,
          'load_plan_context',
          '',
          {
            rangeLabel: result.loaded.context.读取范围,
            planCount: stats.规划卡数,
            traceCount: stats.状态追踪数,
            summary: result.loaded.summary,
          },
        )
      } else if (
        systemAction.action !== 'refine_chapter'
        && systemAction.action !== 'logic_check'
        && systemAction.action !== 'state_update'
        && systemAction.action !== 'generate_plan'
      ) {
        appendExecutionMemory(
          setChatHistory,
          systemAction.action,
          hint,
        )
      } else if (systemAction.action === 'generate_plan') {
        appendExecutionMemory(setChatHistory, 'generate_plan')
      }
    } catch (e) {
      if (systemAction.action === 'refine_chapter' && activeRefineMsgIdRef.current) {
        const msgId = activeRefineMsgIdRef.current
        setChatHistory((p) => p.map((m) => (
          m.id === msgId
            ? {
              ...m,
              running: false,
              done: false,
              frozen: true,
              streamText: m.streamText || `（润色失败：${e?.message || '未知错误'}）`,
            }
            : m
        )))
        activeRefineMsgIdRef.current = null
      }
      if (systemAction.action === 'generate_plan' && activePlanMsgIdRef.current) {
        const msgId = activePlanMsgIdRef.current
        setChatHistory((p) => p.map((m) => (
          m.id === msgId
            ? freezePlanStreamMessage(m, m.streamText || `（规划失败：${e?.message || '未知错误'}）`, {
              chapterNum: selectedChapter,
              userHint: hint,
            })
            : m
        )))
        activePlanMsgIdRef.current = null
      }
      if (systemAction.action === 'generate_plan') {
        setRetryPlanAction({
          systemAction: { ...systemAction, params: { ...systemAction.params, user_hint: hint } },
          meta,
        })
      }
      const errMsg = String(e?.message || '系统执行失败')
      const canRetry = systemAction.action === 'generate_plan'
      setChatHistory((p) => [
        ...p,
        {
          id: `e-${Date.now()}`,
          role: 'error',
          content: canRetry
            ? `${errMsg}\n\n可点击上方状态栏旁的「重试规划」，或输入「重试」再次生成。`
            : errMsg,
        },
      ])
      setActiveTask((prev) => (prev ? { ...prev, status: 'error' } : prev))
    } finally {
      setExecuting(false)
    }
  }

  const confirmPending = () => {
    if (!pendingAction?.systemAction) return
    runSystemAction(pendingAction.systemAction, pendingAction.meta)
  }

  const sendAgentMessage = (text, taskHint = '') => {
    const msg = String(text || '').trim()
    if (!msg || chatBusy || executing || !novelName) return

    if (/^重试(?:规划)?$/i.test(msg) && retryPlanAction?.systemAction) {
      runSystemAction(retryPlanAction.systemAction, retryPlanAction.meta)
      return
    }
    if (isLogicRecheckRequest(msg)) {
      lastSendTextRef.current = msg
      setPendingAction(null)
      setSteps([])
      const userId = `u-${++seqRef.current}-${Date.now()}`
      setChatHistory((p) => [
        ...p,
        { id: userId, role: 'user', content: msg },
        {
          id: `a-${seqRef.current}-${Date.now()}`,
          role: 'assistant',
          content: '将按当前章节正文重新执行系统逻辑检验。请在下方确认后执行。',
        },
      ])
      setPendingAction({
        systemAction: {
          action: 'logic_check',
          params: { user_hint: '按当前正文重新执行逻辑检验' },
        },
        meta: { task: 'logic_check', taskLabel: taskLabel('logic_check') },
        confirmTitle: '逻辑检验',
        confirmSummary: '调用系统逻辑检验工作流，按当前章节正文重新检验',
      })
      setActiveTask({
        id: `task-${seqRef.current}`,
        task: 'logic_check',
        status: 'ready',
        label: taskLabel('logic_check'),
      })
      return
    }
    if (!writerReady.ready) {
      const reason = writerReady.reason === 'invalid'
        ? `${writerAgentLabel} 模型已失效，请重新配置`
        : `${writerAgentLabel} 未配置`
      setChatHistory((p) => [...p, { id: `e-${Date.now()}`, role: 'error', content: reason }])
      return
    }

    lastSendTextRef.current = msg
    setPendingAction(null)
    setSteps([])
    const userId = `u-${++seqRef.current}-${Date.now()}`
    const aid = `a-${seqRef.current}-${Date.now()}`
    const baseHistory = buildChatHistoryForAgent(chatHistory)

    setChatHistory((p) => [
      ...p,
      { id: userId, role: 'user', content: msg },
      { id: aid, role: 'assistant', content: '' },
    ])
    setChatBusy(true)
    setActiveTask({
      id: `task-${seqRef.current}`,
      task: taskHint || 'chat',
      status: 'running',
      label: taskLabel(taskHint || 'chat'),
    })

    let chunks = ''
    let thinkingChunks = ''
    let lastMeta = null
    const stop = sseWorkbenchChat(
      novelName,
      {
        scope: 'chapter',
        message: msg,
        history: baseHistory,
        chapter_num: selectedChapter || null,
        vol_key: volKey || undefined,
        block_index: blockIndex ?? undefined,
        task_hint: taskHint || '',
        extra: {
          task_hint: taskHint || '',
          ...(String(chapterSnapshot || '').trim()
            ? { chapter_snapshot: String(chapterSnapshot).trim() }
            : {}),
          ...(loadedPlanContext ? { loaded_plan_context: loadedPlanContext } : {}),
          ...(neighborContextConfigForApi(neighborContextConfig)
            ? { neighbor_context_config: neighborContextConfigForApi(neighborContextConfig) }
            : {}),
          ...(taskHint === 'plan_patch'
            ? { plan_discussion: buildPlanDiscussionContext(chatHistory) }
            : {}),
        },
      },
      (evt) => {
        const t = String(evt?.type || '')
        if (t === 'step') upsertStep(evt.step)
        else if (t === 'thinking') {
          setChatHistory((p) => patchListItemById(p, aid, { thinking: 'Agent 正在理解你的意图…' }))
        } else if (t === 'thinking_delta') {
          thinkingChunks += String(evt.delta || '')
          setChatHistory((p) => patchListItemById(p, aid, { thinking: thinkingChunks }))
        } else if (t === 'delta') {
          chunks += String(evt.delta || '')
          const content = resolveStreamDisplay(evt, chunks)
          const patch = { content, streamRaw: chunks }
          if (String(content || '').trim()) patch.thinking = ''
          setChatHistory((p) => patchListItemById(p, aid, patch))
        } else if (t === 'message') {
          const display = String(evt.message || resolveStreamDisplay(evt, chunks) || chunks)
          lastMeta = evt.task || lastMeta
          setChatHistory((p) => p.map((m) => (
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
          if (lastMeta) handleAgentMeta(lastMeta, chatHistoryRef.current)
          setChatBusy(false)
          stopRef.current = null
        } else if (t === 'error') {
          const message = String(evt.message || 'Agent 请求失败')
          setChatHistory((p) => [
            ...p.filter((m) => m.id !== aid),
            { id: `e-${Date.now()}`, role: 'error', content: message },
          ])
          showAppError(message, 'Agent 请求失败', {
            id: 'chapter-agent-chat-error',
            title: 'Agent 调用未完成',
          })
          setActiveTask((prev) => (prev ? { ...prev, status: 'error' } : prev))
          setChatBusy(false)
        }
      },
      (err) => {
        const message = String(err?.message || 'Agent 请求失败')
        setChatHistory((p) => [
          ...p.filter((m) => m.id !== aid),
          { id: `e-${Date.now()}`, role: 'error', content: message },
        ])
        showAppError(message, 'Agent 请求失败', {
          id: 'chapter-agent-chat-error',
          title: 'Agent 调用未完成',
        })
        setChatBusy(false)
      },
    )
    stopRef.current = stop
  }

  // 进行中润色：同步流式文本；完成后冻结快照，永久留在聊天记录
  useEffect(() => {
    const msgId = activeRefineMsgIdRef.current
    if (!msgId) return

    if (refineRunning) {
      upsertChatMessage(setChatHistory, msgId, {
        kind: 'refine_stream',
        streamText: refineText,
        running: true,
        done: false,
        frozen: false,
        promptLabel: refinePromptLabel || '未配置',
        promptSource: refinePromptSource,
        userHint: lastRefineHintRef.current,
      })
      return
    }

    if (refineDone && refineText?.trim()) {
      setChatHistory((p) => p.map((m) => (
        m.id === msgId
          ? freezeRefineStreamMessage(m, refineText, {
            promptLabel: refinePromptLabel || '未配置',
            promptSource: refinePromptSource,
            userHint: lastRefineHintRef.current,
          })
          : m
      )))
      appendExecutionMemory(
        setChatHistory,
        'refine_chapter',
        lastRefineHintRef.current,
        { wordCount: countChapterChars(refineText) },
      )
      activeRefineMsgIdRef.current = null
    }
  }, [refineDone, refineRunning, refineText, refinePromptLabel, refinePromptSource])

  const displayMessages = useMemo(() => {
    const latestRefineMsg = [...chatHistory].reverse().find(
      (m) => m.kind === 'refine_stream' && String(m.streamText || '').trim(),
    )
    const liveRefineReady = refineDone && !refineRunning && Boolean(refineText?.trim())
    return chatHistory.map((m) => {
      if (m.kind !== 'refine_stream') return m
      const body = String(m.streamText || '').trim()
      const canShowActions = Boolean(
        body
        && latestRefineMsg?.id === m.id
        && !m.running
        && (liveRefineReady || (m.frozen && m.done)),
      )
      if (!canShowActions) return m
      const useLive = liveRefineReady && latestRefineMsg?.id === m.id
      const refinedBody = useLive ? refineText : body
      return {
        ...m,
        actions: [
          {
            label: '对比查看',
            onClick: () => {
              if (!useLive && refinedBody) onOpenRefineCompare?.(refinedBody)
              else onOpenRefineCompare?.()
            },
          },
          {
            label: '采用润色稿',
            onClick: () => {
              if (!useLive && refinedBody) onReplaceWithRefine?.(refinedBody)
              else onReplaceWithRefine?.()
            },
            disabled: savingContent,
          },
        ],
      }
    })
  }, [
    chatHistory,
    refineDone,
    refineRunning,
    refineText,
    savingContent,
    onOpenRefineCompare,
    onReplaceWithRefine,
  ])

  const [inputFocusNonce, setInputFocusNonce] = useState(0)

  const quickActions = useMemo(() => CHAPTER_QUICK.map((q) => ({
    ...q,
    disabled: !selectedChapter
      || chatBusy
      || executing
      || running
      || ((q.key === 'write' || q.key === 'refine') && isGenControlsDisabled)
      || (q.key === 'state_update' && isRefreshingStateMemory),
  })), [
    selectedChapter,
    chatBusy,
    executing,
    running,
    isGenControlsDisabled,
    isRefreshingStateMemory,
  ])

  useEffect(() => {
    onQuickActionsChange?.(quickActions)
  }, [quickActions, onQuickActionsChange])

  useImperativeHandle(ref, () => ({
    applyQuickAction(item) {
      if (!item || item.disabled) return
      const prompt = String(item.prompt || '').trim()
      if (prompt) {
        setChatInput(prompt)
        setInputFocusNonce((n) => n + 1)
      }
      const found = CHAPTER_QUICK.find((q) => q.key === item.key)
      setPendingTaskHint(found?.taskHint || item.key)
    },
  }), [])

  const statusBar = useMemo(() => {
    const runningStep = steps.find((s) => s.status === 'running')
    if (pendingAction?.systemAction?.action) {
      const act = pendingAction.systemAction.action
      return {
        label: taskLabel(systemActionTask(act)),
        detail: '待确认',
        running: false,
      }
    }
    if (executing || chatBusy || refineRunning || isLogicRecheckBusy || isRefreshingStateMemory || running) {
      const label = activeTask?.label || 'Agent'
      const detail = runningStep?.label
        || (running ? '正文编写中…'
          : refineRunning ? '润色中…'
            : isLogicRecheckBusy ? '检验中…'
              : isRefreshingStateMemory ? '状态更新中…'
                : chatBusy ? '思考中…' : '执行中…')
      return { label, detail, running: true }
    }
    if (activeTask?.status === 'awaiting_input') {
      return { label: activeTask.label, detail: '等待补充', running: false }
    }
    if (activeTask?.status === 'done' && activeTask.label) {
      return { label: activeTask.label, detail: '已完成', running: false }
    }
    return null
  }, [
    pendingAction,
    executing,
    chatBusy,
    refineRunning,
    isLogicRecheckBusy,
    isRefreshingStateMemory,
    running,
    activeTask,
    steps,
  ])

  const inputToolbarItems = useMemo(() => {
    const refineMeta = refinePromptLabel
      ? `${refinePromptLabel}${refinePromptSource ? ` · ${refinePromptSource}` : ''}`
      : '未配置'
    const writerMeta = writerPromptLabel
      ? `${writerPromptLabel}${writerPromptSource ? ` · ${writerPromptSource}` : ''}`
      : '未配置'
    const neighborMeta = formatNeighborContextMeta(neighborContextConfig)
    return [
      {
        key: 'refine-prompt',
        label: '润色提示词',
        meta: refineMeta,
        active: refinePickerOpen,
        title: '选择本书润色提示词预设',
        onClick: () => {
          setWriterPickerOpen(false)
          setNeighborPickerOpen(false)
          setRefinePickerOpen((v) => !v)
        },
      },
      {
        key: 'neighbor-context',
        label: '邻章上下文',
        meta: neighborMeta,
        active: neighborPickerOpen,
        title: '设置每次聊天加载的剧情规划与状态追踪范围',
        onClick: () => {
          setRefinePickerOpen(false)
          setWriterPickerOpen(false)
          setNeighborPickerOpen((v) => !v)
        },
      },
    ]
  }, [
    refinePromptLabel,
    refinePromptSource,
    refinePickerOpen,
    writerPromptLabel,
    writerPromptSource,
    writerPickerOpen,
    neighborContextConfig,
    neighborPickerOpen,
  ])

  return (
    <AgentChat
      title="正文 Agent"
      subtitle={selectedChapter ? `第 ${selectedChapter} 章` : '选择章节'}
      quickActions={[]}
      messages={displayMessages}
      statusBar={statusBar}
      inputToolbarItems={inputToolbarItems}
      inputFocusNonce={inputFocusNonce}
      inputPopover={(refinePickerOpen || writerPickerOpen || neighborPickerOpen) ? (
        <div className="agent-refine-picker-popover">
          {refinePickerOpen && (
            <RefinePromptPanel
              novelName={novelName}
              pickerMode
              onClose={() => setRefinePickerOpen(false)}
              onChanged={() => onRefinePromptUpdated?.()}
            />
          )}
          {writerPickerOpen && (
            <WriterPromptPicker
              novelName={novelName}
              pickerMode
              onClose={() => setWriterPickerOpen(false)}
              onChanged={() => onWriterPromptUpdated?.()}
            />
          )}
          {neighborPickerOpen && (
            <NeighborContextPicker
              pickerMode
              value={neighborContextConfig}
              onChange={setNeighborContextConfig}
              onClose={() => setNeighborPickerOpen(false)}
            />
          )}
        </div>
      ) : null}
      actionConfirm={pendingAction ? (
        <AgentActionConfirm
          title={pendingAction.confirmTitle}
          summary={pendingAction.confirmSummary}
          confirmLabel="立即执行"
          cancelLabel="继续聊"
          autoCountdownSeconds={AGENT_CONFIRM_COUNTDOWN_SEC}
          onConfirm={confirmPending}
          onCancel={() => setPendingAction(null)}
          disabled={chatBusy || executing}
        />
      ) : retryPlanAction?.systemAction?.action === 'generate_plan' && activeTask?.status === 'error' ? (
        <AgentActionConfirm
          title="剧情规划失败"
          summary="上次生成未成功，可重试"
          confirmLabel="重试规划"
          cancelLabel="取消"
          autoCountdownSeconds={AGENT_CONFIRM_COUNTDOWN_SEC}
          onConfirm={() => {
            if (retryPlanAction) runSystemAction(retryPlanAction.systemAction, retryPlanAction.meta)
          }}
          onCancel={() => {
            setRetryPlanAction(null)
            setActiveTask((prev) => (prev?.status === 'error' ? null : prev))
          }}
          disabled={chatBusy || executing}
        />
      ) : null}
      inputValue={chatInput}
      setInputValue={(v) => {
        setChatInput(v)
        if (!String(v || '').trim()) setPendingTaskHint('')
      }}
      onSend={(text) => {
        const hint = pendingTaskHint
        setPendingTaskHint('')
        sendAgentMessage(text, hint)
      }}
      onStop={() => {
        try { stopRef.current?.() } catch { /* noop */ }
        stopRef.current = null
        setChatBusy(false)
        setExecuting(false)
      }}
      sending={chatBusy || executing || refineRunning || isLogicRecheckBusy || isRefreshingStateMemory}
      onClearHistory={async () => {
        setChatHistory([])
        setPendingAction(null)
        setSteps([])
        setRetryPlanAction(null)
        lastRefineHintRef.current = ''
        activeRefineMsgIdRef.current = null
        activePlanMsgIdRef.current = null
        activeLogicMsgIdRef.current = null
        activeStateMsgIdRef.current = null
        if (novelName && selectedChapter != null) {
          try {
            await clearWorkbenchChapterChat(novelName, selectedChapter, 'chapter')
          } catch {
            /* noop */
          }
          sessionStoreRef.current[`${novelName}:${selectedChapter}`] = emptyChapterSession()
          loadedChapterKeyRef.current = `${novelName}:${selectedChapter}`
        }
      }}
      placeholder="描述需求… Agent 会先帮你理清，再调用系统能力执行"
      emptyHint={(
        <>
          <span className="agent-chat__empty-title">写作助手: 帮你理清需求，再调用系统能力执行</span>
          一般化执行流程：剧情分析→正文写作→逻辑检验→润色→状态更新。
        </>
      )}
    />
  )
})
