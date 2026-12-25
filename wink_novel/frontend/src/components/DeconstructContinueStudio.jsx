import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  formatApiErrorMessage,
  getWorldState,
  getVolumeOutlines,
  getStateTraces,
  getEntities,
  listChapters,
  getChapter,
  saveChapter,
  getContinueReadiness,
  getContinueProcessLog,
  getContinuePrepareTask,
  cancelContinuePrepareTask,
  getContinueOutlineChat,
  getContinueProject,
  getContinueAgentModels,
  parseContinueImportText,
  parseContinueImportBatch,
  importContinueChapters,
  createContinuePrepChapter,
  mergeContinueOutline,
  sseContinueOutlineBrainstorm,
  sseContinueOutlineDeconstruct,
  sseContinueSyncState,
  sseContinuePlotDeconstruct,
  updateVolumeOutline,
} from '../api'
import {
  getContinueSourceChapterCount,
  getContinueSourceChapterRows,
  getInitialContinueWorkspaceMode,
  getUtf8ByteLength,
  CONTINUE_IMPORT_MAX_FILE_BYTES,
  shouldApplyContinueChapterLoad,
  validateContinueImportFiles,
} from '../continueStudioUtils'
import OutlinePreviewWithAi from './createStudio/OutlinePreviewWithAi'
import ResizableSplitLayout from './createStudio/ResizableSplitLayout'
import ReadinessFlowchart from './ReadinessFlowchart'
import ContinueAiConfigPanel from './ContinueAiConfigPanel'
import SystemProcessTimeline, {
  pushProcessStep,
  patchProcessStep,
  reconcileProcessTimelineItems,
} from './SystemProcessTimeline'
import { VolumeOutlineCollapsible } from './OutlineShared'
import AgentConfigErrorHint, { AgentConfigMessage } from './AgentConfigErrorHint'
import VirtualList from './common/VirtualList'

const NovelDetail = lazy(() => import('./NovelDetail'))

const PREP_TABS = [
  { key: 'import', label: '导入章节', icon: '📥' },
  { key: 'outline', label: '大纲', icon: '📋' },
  { key: 'plot', label: '剧情规划', icon: '🎬' },
  { key: 'state', label: '状态记录', icon: '🧠' },
]

const OUTLINE_MODES = [
  { key: 'format', label: '粘贴已有大纲', sub: '对话发送已有大纲，AI 输出标准结构' },
  { key: 'deconstruct', label: '从正文反推', sub: '按批注入正文，逐批迭代反推全书大纲' },
]

const DEFAULT_BATCH_SIZE = 3

function clampBatchSize(value) {
  const n = parseInt(value, 10)
  if (!Number.isFinite(n)) return DEFAULT_BATCH_SIZE
  return Math.max(1, Math.min(50, n))
}

function countChars(text) {
  return String(text || '').replace(/\s/g, '').length
}

function getChapterCharCount(chapter, selectedChapter, chapterContent) {
  if (!chapter) return null
  if (chapter.chapter_number === selectedChapter) {
    return countChars(chapterContent)
  }
  if (typeof chapter.content === 'string') return countChars(chapter.content)
  return null
}

function getChapterLengthLabel(chapter, selectedChapter, chapterContent) {
  const count = getChapterCharCount(chapter, selectedChapter, chapterContent)
  if (count != null) return `${count} 字`
  return Number(chapter?.size || 0) > 0 ? '已有正文' : '空白章'
}

async function readTextFile(file) {
  const bytes = await file.arrayBuffer()
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('gb18030', { fatal: true }).decode(bytes)
    } catch {
      return new TextDecoder('utf-8').decode(bytes)
    }
  }
}

function _int(v) {
  const n = parseInt(v, 10)
  return Number.isFinite(n) ? n : 0
}

function normalizeVolumeOutline(vo) {
  if (!vo || typeof vo !== 'object') return vo
  let next = { ...vo }
  if (!next.章节段规划 && typeof next.生成内容 === 'string') {
    try {
      next = { ...JSON.parse(next.生成内容), ...next }
    } catch {
      /* ignore */
    }
  }
  const { 已写正文摘要: _digest, ...rest } = next
  return rest
}

function applyPersistedProcessStep(setter, event) {
  const step = event?.step
  if (!step) return
  if (event.reset) {
    setter([step])
    return
  }
  setter((prev) => {
    const idx = prev.findIndex((item) => item.id === step.id)
    if (idx >= 0) {
      const next = [...prev]
      next[idx] = { ...next[idx], ...step, streaming: Boolean(step.streaming) }
      return reconcileProcessTimelineItems(next)
    }

    const status = step.status || 'info'
    let next = [...prev]

    // step_done：合并到同标题的 active 步骤，避免重复条目
    if (status === 'done' && step.title) {
      const activeIdx = next.findIndex(
        (item) => item.status === 'active' && item.title === step.title,
      )
      if (activeIdx >= 0) {
        next[activeIdx] = {
          ...next[activeIdx],
          ...step,
          status: 'done',
          streaming: false,
        }
        return reconcileProcessTimelineItems(next)
      }
    }

    // 新 active：关闭此前未结束的 active 步骤
    if (status === 'active' || step.streaming) {
      next = next.map((item) => {
        if (item.status !== 'active' && !item.streaming) return item
        return { ...item, status: 'done', streaming: false }
      })
    }

    if (status === 'done' && step.title === '全部完成') {
      next = next.map((item) => {
        if (item.status !== 'active' && !item.streaming) return item
        return { ...item, status: 'done', streaming: false }
      })
    }

    return reconcileProcessTimelineItems([...next, { ...step, streaming: Boolean(step.streaming) }])
  })
}

export default function DeconstructContinueStudio({
  novel,
  onBack,
  onOpenPrompts,
  leaveGuardRef,
}) {
  const projectName = novel?.name || ''
  const initialDisplayName = String(novel?.display_name || projectName).trim() || projectName
  const [_workspacePath, setWorkspacePath] = useState('')
  const [workspaceMode, setWorkspaceMode] = useState(() => getInitialContinueWorkspaceMode(novel))
  const [prepTab, setPrepTab] = useState('import')
  const [readiness, setReadiness] = useState(null)
  const [readinessLoading, setReadinessLoading] = useState(false)
  const [loadError, setLoadError] = useState('')

  const [importText, setImportText] = useState('')
  const [parsedChapters, setParsedChapters] = useState([])
  const [importPreviewLabel, setImportPreviewLabel] = useState('')
  const [importBusy, setImportBusy] = useState(false)
  const [importMsg, setImportMsg] = useState('')
  const [chapters, setChapters] = useState([])
  const [selectedChapter, setSelectedChapter] = useState(null)
  const [chapterContent, setChapterContent] = useState('')
  const [loadingChapter, setLoadingChapter] = useState(false)
  const [chapterLoadFailed, setChapterLoadFailed] = useState(false)

  const [outline, setOutline] = useState(null)
  const displayName = String(
    outline?.小说信息?.书名 || initialDisplayName,
  ).trim() || initialDisplayName
  const [outlineMode, setOutlineMode] = useState('format')
  const [outlineBusy, setOutlineBusy] = useState(false)
  const [outlineError, setOutlineError] = useState('')
  const [formatInput, setFormatInput] = useState('')
  const [formatMessages, setFormatMessages] = useState([])
  const formatLogRef = useRef(null)
  const outlineSaveRequestRef = useRef(0)
  const outlineSaveChainRef = useRef(Promise.resolve())

  const [volumeOutlines, setVolumeOutlines] = useState({})
  const [currentPlot, setCurrentPlot] = useState(null)
  const [stateTraces, setStateTraces] = useState([])
  const [entityCount, setEntityCount] = useState(0)
  const [plotLoading, setPlotLoading] = useState(false)
  const [plotBusy, setPlotBusy] = useState(false)
  const [plotMsg, setPlotMsg] = useState('')

  const [syncBusy, setSyncBusy] = useState(false)
  const [syncMsg, setSyncMsg] = useState('')
  const [syncingChapter, setSyncingChapter] = useState(null)
  const [stateActivity, setStateActivity] = useState([])
  const [outlineActivity, setOutlineActivity] = useState([])
  const [plotActivity, setPlotActivity] = useState([])
  const [agentAlertOpen, setAgentAlertOpen] = useState(false)
  const [batchChapterSize, setBatchChapterSize] = useState(DEFAULT_BATCH_SIZE)
  const [activePrepTask, setActivePrepTask] = useState('')
  const [prepTaskCancelling, setPrepTaskCancelling] = useState(false)
  const prepStreamRef = useRef(null)
  const createLeaveGuardRef = useRef(null)

  const openAgentConfigTab = () => setAgentAlertOpen(true)

  const sourceChapters = useMemo(
    () => getContinueSourceChapterRows(chapters),
    [chapters],
  )
  const displayChapters = useMemo(() => {
    if (parsedChapters.length > 0) return parsedChapters
    return sourceChapters
  }, [parsedChapters, sourceChapters])
  const sourceChapterCount = useMemo(
    () => getContinueSourceChapterCount(chapters),
    [chapters],
  )
  const prepTaskBusy = Boolean(activePrepTask)

  const loadReadiness = useCallback(async () => {
    if (!projectName) return
    setReadinessLoading(true)
    try {
      const r = await getContinueReadiness(projectName)
      setReadiness(r?.data || null)
    } catch (e) {
      setReadiness(null)
      setLoadError(formatApiErrorMessage(e, '准备状态加载失败，请重试'))
    } finally {
      setReadinessLoading(false)
    }
  }, [projectName])

  const loadChapters = useCallback(async () => {
    if (!projectName) return
    try {
      const r = await listChapters(projectName)
      setChapters(r?.data?.chapters || [])
    } catch (e) {
      setChapters([])
      setLoadError(formatApiErrorMessage(e, '章节列表加载失败，请重试'))
    }
  }, [projectName])

  const loadOutline = useCallback(async () => {
    if (!projectName) return
    try {
      const r = await getWorldState(projectName)
      setOutline(r?.data?.大纲 || null)
      setCurrentPlot(r?.data?.当前剧情 || null)
    } catch (e) {
      setOutline(null)
      setCurrentPlot(null)
      setLoadError(formatApiErrorMessage(e, '大纲加载失败，请重试'))
    }
  }, [projectName])

  const loadPlotData = useCallback(async () => {
    if (!projectName) return
    setPlotLoading(true)
    try {
      const [volR, traceR, entR, stateR] = await Promise.all([
        getVolumeOutlines(projectName),
        getStateTraces(projectName),
        getEntities(projectName),
        getWorldState(projectName),
      ])
      setVolumeOutlines(volR?.data?.volume_outlines || {})
      setStateTraces(traceR?.data?.traces || [])
      setCurrentPlot(stateR?.data?.当前剧情 || null)
      const ents = entR?.data?.entities || {}
      const total = Object.values(ents).reduce((n, group) => {
        if (group && typeof group === 'object') return n + Object.keys(group).length
        return n
      }, 0)
      setEntityCount(total)
    } catch (e) {
      setVolumeOutlines({})
      setStateTraces([])
      setEntityCount(0)
      setLoadError(formatApiErrorMessage(e, '剧情与状态数据加载失败，请重试'))
    } finally {
      setPlotLoading(false)
    }
  }, [projectName])

  const chapterContentDirtyRef = useRef(false)
  const [chapterContentDirty, setChapterContentDirty] = useState(false)
  const selectedChapterRef = useRef(null)
  const chapterOpenRequestRef = useRef(0)
  const chapterEditRevisionRef = useRef(0)
  const chapterSaveChainRef = useRef(Promise.resolve())
  const queuedChapterSaveRef = useRef(null)
  const importBusyRef = useRef(false)

  const setChapterDirty = useCallback((dirty) => {
    chapterContentDirtyRef.current = Boolean(dirty)
    setChapterContentDirty(Boolean(dirty))
  }, [])

  const persistImportedChapter = useCallback(async (num, content) => {
    if (!projectName || !num) return false
    const saveKey = `${Number(num)}\u0000${String(content)}`
    if (queuedChapterSaveRef.current?.key === saveKey) {
      return queuedChapterSaveRef.current.promise
    }
    const revision = chapterEditRevisionRef.current
    const operation = chapterSaveChainRef.current
      .catch(() => false)
      .then(async () => {
        try {
          await saveChapter(projectName, num, content)
          await Promise.all([loadChapters(), loadReadiness()])
          if (
            revision === chapterEditRevisionRef.current
            && Number(selectedChapterRef.current) === Number(num)
          ) {
            setChapterDirty(false)
          }
          return true
        } catch (e) {
          setImportMsg(formatApiErrorMessage(e, `第 ${num} 章保存失败，修改仍保留`))
          return false
        }
      })
    chapterSaveChainRef.current = operation
    queuedChapterSaveRef.current = { key: saveKey, promise: operation }
    try {
      return await operation
    } finally {
      if (queuedChapterSaveRef.current?.promise === operation) {
        queuedChapterSaveRef.current = null
      }
    }
  }, [projectName, loadChapters, loadReadiness, setChapterDirty])

  const flushDirtySourceChapter = useCallback(async () => {
    if (!chapterContentDirtyRef.current || !selectedChapterRef.current) return true
    return persistImportedChapter(selectedChapterRef.current, chapterContent)
  }, [chapterContent, persistImportedChapter])

  const openChapter = useCallback(async (num) => {
    if (!projectName || !num) return
    if (
      Number(selectedChapterRef.current) === Number(num)
      && chapterContentDirtyRef.current
    ) return
    const requestId = ++chapterOpenRequestRef.current
    setChapterLoadFailed(false)
    if (
      selectedChapterRef.current
      && selectedChapterRef.current !== num
      && parsedChapters.length === 0
      && chapterContentDirtyRef.current
    ) {
      const saved = await persistImportedChapter(
        selectedChapterRef.current,
        chapterContent,
      )
      if (!saved || requestId !== chapterOpenRequestRef.current) return
    }
    const preview = parsedChapters.find((c) => c.chapter_number === num)
    if (preview?.content != null) {
      selectedChapterRef.current = num
      setSelectedChapter(num)
      setChapterContent(preview.content)
      setChapterDirty(false)
      setChapterLoadFailed(false)
      return
    }
    selectedChapterRef.current = num
    setSelectedChapter(num)
    setLoadingChapter(true)
    try {
      const r = await getChapter(projectName, num)
      if (!shouldApplyContinueChapterLoad({
        requestId,
        latestRequestId: chapterOpenRequestRef.current,
        chapterNumber: num,
        selectedChapter: selectedChapterRef.current,
      })) return
      const content = r?.data?.content || ''
      setChapterContent(content)
      setChapters((prev) => prev.map((c) => (
        c.chapter_number === num ? { ...c, content } : c
      )))
      setChapterDirty(false)
      setChapterLoadFailed(false)
    } catch (e) {
      if (!shouldApplyContinueChapterLoad({
        requestId,
        latestRequestId: chapterOpenRequestRef.current,
        chapterNumber: num,
        selectedChapter: selectedChapterRef.current,
      })) return
      setChapterContent('')
      setChapterDirty(false)
      setChapterLoadFailed(true)
      setImportMsg(formatApiErrorMessage(e, `第 ${num} 章加载失败，请重试`))
    } finally {
      if (requestId === chapterOpenRequestRef.current) setLoadingChapter(false)
    }
  }, [projectName, parsedChapters, chapterContent, persistImportedChapter, setChapterDirty])

  const handleChapterContentChange = useCallback((text) => {
    setChapterContent(text)
    chapterEditRevisionRef.current += 1
    const currentChapter = selectedChapterRef.current
    if (!currentChapter) return
    if (parsedChapters.length > 0) {
      setParsedChapters((prev) => {
        const idx = prev.findIndex((c) => c.chapter_number === currentChapter)
        if (idx < 0) return prev
        const next = [...prev]
        next[idx] = { ...next[idx], content: text }
        return next
      })
      return
    }
    setChapterDirty(true)
    setChapters((prev) => prev.map((c) => (
      c.chapter_number === currentChapter ? { ...c, content: text } : c
    )))
  }, [parsedChapters.length, setChapterDirty])

  useEffect(() => {
    if (!chapterContentDirty) return undefined
    const onBeforeUnload = (event) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [chapterContentDirty])

  useEffect(() => {
    setLoadError('')
    setWorkspaceMode(novel?.can_continue === true ? 'create' : 'prep')
    setSelectedChapter(null)
    selectedChapterRef.current = null
    setChapterContent('')
    setChapterLoadFailed(false)
    setChapterDirty(false)
    setParsedChapters([])
    setImportPreviewLabel('')
    setOutlineActivity([])
    setPlotActivity([])
    setStateActivity([])
    setFormatMessages([])
    loadReadiness()
    loadChapters()
    loadOutline()
    if (!projectName) return
    getContinuePrepareTask(projectName)
      .then((r) => {
        const task = r?.data?.task
        setActivePrepTask(r?.data?.running ? String(task?.kind || '准备任务') : '')
      })
      .catch((e) => {
        setLoadError(formatApiErrorMessage(e, '准备任务状态加载失败，请重试'))
      })
    getContinueProject(projectName)
      .then((r) => {
        setWorkspacePath(r?.data?.workspace_path || '')
        const saved = r?.data?.continue_meta?.batch_size
        if (saved != null) setBatchChapterSize(clampBatchSize(saved))
      })
      .catch((e) => {
        setWorkspacePath('')
        setLoadError((current) => current || formatApiErrorMessage(e, '项目配置加载失败，请重试'))
      })
    getContinueAgentModels(projectName)
      .then((r) => {
        if (!r?.data?.configured) setAgentAlertOpen(true)
      })
      .catch((e) => {
        setLoadError((current) => current || formatApiErrorMessage(e, 'Agent 配置状态加载失败，请重试'))
      })
    getContinueProcessLog(projectName)
      .then((r) => {
        const log = r?.data || {}
        setOutlineActivity(reconcileProcessTimelineItems(log.outline?.items || []))
        setPlotActivity(reconcileProcessTimelineItems(log.plot?.items || []))
        setStateActivity(reconcileProcessTimelineItems(log.state?.items || []))
      })
      .catch((e) => {
        setLoadError((current) => current || formatApiErrorMessage(e, '处理记录加载失败，请重试'))
      })
    getContinueOutlineChat(projectName)
      .then((r) => {
        const msgs = r?.data?.messages
        setFormatMessages(Array.isArray(msgs) ? msgs : [])
      })
      .catch((e) => {
        setLoadError((current) => current || formatApiErrorMessage(e, '大纲对话记录加载失败，请重试'))
      })
  }, [
    loadReadiness,
    loadChapters,
    loadOutline,
    novel?.can_continue,
    projectName,
    setChapterDirty,
  ])

  const refreshStateSnapshot = useCallback(async () => {
    await Promise.all([loadChapters(), loadPlotData(), loadReadiness()])
  }, [loadChapters, loadPlotData, loadReadiness])

  useEffect(() => {
    if (!activePrepTask || prepStreamRef.current || !projectName) return undefined
    let cancelled = false
    const timer = window.setInterval(() => {
      getContinuePrepareTask(projectName)
        .then((r) => {
          if (cancelled || r?.data?.running) return
          setActivePrepTask('')
          setPrepTaskCancelling(false)
          refreshStateSnapshot()
        })
        .catch((e) => {
          if (!cancelled) {
            setLoadError(formatApiErrorMessage(e, '准备任务状态刷新失败，请重试'))
          }
        })
    }, 1500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [activePrepTask, projectName, refreshStateSnapshot])

  useEffect(() => {
    if (prepTab === 'plot' || prepTab === 'state') loadPlotData()
  }, [prepTab, loadPlotData])

  useEffect(() => {
    if (formatLogRef.current) {
      formatLogRef.current.scrollTop = formatLogRef.current.scrollHeight
    }
  }, [formatMessages, outlineBusy])

  useEffect(() => {
    if (displayChapters.length && !selectedChapter) {
      openChapter(displayChapters[0].chapter_number)
    }
  }, [displayChapters, selectedChapter, openChapter])

  const performAutoImport = useCallback(async ({
    chapters: inputChapters,
    text = '',
    sourceLabel = '',
    alreadyBusy = false,
  } = {}) => {
    if (!projectName || prepTaskBusy || (importBusyRef.current && !alreadyBusy)) return
    if (!alreadyBusy) {
      importBusyRef.current = true
      setImportBusy(true)
    }
    setImportMsg('')
    try {
      let chapters = inputChapters
      if (!Array.isArray(chapters) || !chapters.length) {
        const raw = String(text || '').trim()
        if (!raw) return
        const r = await parseContinueImportText(projectName, raw)
        chapters = r?.data?.chapters || []
        if (!chapters.length) {
          setImportMsg('未能从文本中识别章节，请检查是否包含「第N章」标记')
          return
        }
      }
      const r = await importContinueChapters(projectName, {
        text: '',
        chapters,
        replace: false,
      })
      setReadiness(r?.data?.readiness || null)
      await loadChapters()
      await loadReadiness()
      const imported = r?.data?.imported ?? 0
      const skipped = r?.data?.skipped ?? Math.max(0, chapters.length - imported)
      const total = r?.data?.total_chapters ?? 0
      const prefix = sourceLabel ? `「${sourceLabel}」` : ''
      if (imported > 0) {
        setImportMsg(
          skipped > 0
            ? `${prefix}已导入 ${imported} 章（${skipped} 章已存在已跳过），共 ${total} 章`
            : `${prefix}已导入 ${imported} 章，共 ${total} 章`,
        )
        setImportText('')
        setParsedChapters([])
        setImportPreviewLabel('')
      } else {
        setImportMsg(`${prefix}识别 ${chapters.length} 章，均已存在，无需重复导入`)
      }
    } catch (e) {
      setImportMsg(formatApiErrorMessage(e, '导入失败'))
    } finally {
      importBusyRef.current = false
      setImportBusy(false)
    }
  }, [projectName, prepTaskBusy, loadChapters, loadReadiness])

  const handleImportPaste = useCallback(async () => {
    const raw = importText.trim()
    if (!raw || importBusyRef.current) return
    if (getUtf8ByteLength(raw) > CONTINUE_IMPORT_MAX_FILE_BYTES) {
      setImportMsg('粘贴内容超过 20 MB，请拆分后分批导入')
      return
    }
    await performAutoImport({ text: raw })
  }, [importText, performAutoImport])

  const handleCreateBlankChapter = useCallback(async () => {
    if (!projectName || importBusyRef.current || prepTaskBusy) return
    importBusyRef.current = true
    setImportBusy(true)
    setImportMsg('')
    try {
      if (selectedChapter && chapterContentDirtyRef.current) {
        const saved = await persistImportedChapter(selectedChapter, chapterContent)
        if (!saved) return
      }
      const r = await createContinuePrepChapter(projectName)
      const num = r?.data?.chapter_number
      setReadiness(r?.data?.readiness || null)
      await loadChapters()
      await loadReadiness()
      setParsedChapters([])
      if (num) {
        await openChapter(num)
      }
      setImportMsg(`已创建空白第 ${num} 章，可在右侧输入正文并保存`)
    } catch (e) {
      setImportMsg(formatApiErrorMessage(e, '创建空白章失败'))
    } finally {
      importBusyRef.current = false
      setImportBusy(false)
    }
  }, [
    projectName,
    selectedChapter,
    chapterContent,
    persistImportedChapter,
    loadChapters,
    loadReadiness,
    openChapter,
    prepTaskBusy,
  ])

  const handleSaveChapterContent = useCallback(async () => {
    if (!selectedChapter || importBusyRef.current) return
    importBusyRef.current = true
    setImportBusy(true)
    setImportMsg('')
    try {
      const ok = await persistImportedChapter(selectedChapter, chapterContent)
      if (ok) {
        setImportMsg(`第 ${selectedChapter} 章已保存`)
      } else {
        setImportMsg('保存失败，请稍后重试')
      }
    } finally {
      importBusyRef.current = false
      setImportBusy(false)
    }
  }, [selectedChapter, chapterContent, persistImportedChapter])

  const handleImportFiles = async (e) => {
    const files = Array.from(e.target.files || []).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
    )
    if (!files.length) return
    e.target.value = ''
    const validationError = validateContinueImportFiles(files)
    if (validationError) {
      setImportMsg(validationError)
      return
    }
    if (importBusyRef.current || prepTaskBusy) return
    importBusyRef.current = true
    setImportBusy(true)
    setImportMsg('')
    try {
      if (
        selectedChapter
        && parsedChapters.length === 0
        && chapterContentDirtyRef.current
      ) {
        const saved = await persistImportedChapter(selectedChapter, chapterContent)
        if (!saved) return
      }
      if (files.length === 1) {
        const file = files[0]
        const text = await readTextFile(file)
        const r = await parseContinueImportText(projectName, text, file.name)
        const parsed = r?.data?.chapters || []
        if (!parsed.length) {
          setImportMsg(`「${file.name}」未能识别章节`)
          return
        }
        const first = parsed[0]
        setParsedChapters(parsed)
        setImportPreviewLabel(file.name)
        selectedChapterRef.current = first.chapter_number
        setSelectedChapter(first.chapter_number)
        setChapterContent(first.content || '')
        setChapterDirty(false)
        setImportMsg(`「${file.name}」识别出 ${parsed.length} 章，请检查章节与正文后确认导入`)
      } else {
        const payload = []
        for (const file of files) {
          payload.push({
            filename: file.name,
            text: await readTextFile(file),
          })
        }
        const r = await parseContinueImportBatch(projectName, payload)
        const parsed = r?.data?.chapters || []
        if (!parsed.length) {
          setImportMsg(`所选 ${files.length} 个文件未能识别章节`)
          return
        }
        const first = parsed[0]
        setParsedChapters(parsed)
        setImportPreviewLabel(`${files.length} 个文件`)
        selectedChapterRef.current = first.chapter_number
        setSelectedChapter(first.chapter_number)
        setChapterContent(first.content || '')
        setChapterDirty(false)
        setImportMsg(`已识别 ${parsed.length} 章，请检查章节与正文后确认导入`)
      }
    } catch (err) {
      setImportMsg(formatApiErrorMessage(err, '读取文件失败'))
    } finally {
      importBusyRef.current = false
      setImportBusy(false)
    }
  }

  const handleOutlineStream = async (
    sseFn,
    body,
    userMsg,
    { persistLog = false, taskLabel = '大纲处理' } = {},
  ) => {
    if (prepStreamRef.current || prepTaskBusy || importBusyRef.current) return
    if (!await flushDirtySourceChapter()) return
    setActivePrepTask(taskLabel)
    setOutlineBusy(true)
    setOutlineError('')
    if (!persistLog) {
      setOutlineActivity([])
    }
    const streamId = persistLog ? null : pushProcessStep(setOutlineActivity, {
      status: 'active',
      typeLabel: '系统',
      title: '任务开始',
      message: userMsg ? '已收到你的大纲请求，准备调用模型' : '系统开始执行大纲处理任务',
    })
    if (userMsg) {
      setFormatMessages((prev) => [...prev, { role: 'user', content: userMsg }])
    }
    let deltaBuf = ''
    let stream = null
    const reportStreamError = (error) => {
      const message = formatApiErrorMessage(error, '请求失败')
      setOutlineError(message)
      if (streamId) {
        patchProcessStep(setOutlineActivity, streamId, {
          status: 'error',
          streaming: false,
          title: '请求异常',
          message,
        })
      }
    }
    try {
      stream = sseFn(projectName, body, (event) => {
        if (event.type === 'process_step' && event.channel === 'outline') {
          applyPersistedProcessStep(setOutlineActivity, event)
        }
        if (event.type === 'batch_progress' && event.channel === 'outline') {
          setOutlineError('')
        }
        if (event.type === 'thinking') {
          if (streamId) {
            patchProcessStep(setOutlineActivity, streamId, {
              status: 'active',
              title: '模型思考',
              message: event.message || 'AI 正在分析大纲结构与章节上下文…',
            })
          }
        }
        if (event.type === 'delta') {
          deltaBuf += event.delta || ''
          if (streamId) {
            patchProcessStep(setOutlineActivity, streamId, {
              status: 'active',
              title: '流式生成',
              message: '模型正在输出大纲 JSON',
              detail: deltaBuf.slice(-2000),
              streaming: true,
            })
          }
        }
        if (event.type === 'chating') {
          const msg = event.message?.message || ''
          if (streamId) {
            patchProcessStep(setOutlineActivity, streamId, { status: 'done', streaming: false })
            pushProcessStep(setOutlineActivity, {
              status: 'done',
              typeLabel: '对话',
              title: 'AI 回复',
              message: msg,
            })
          }
          setFormatMessages((prev) => [...prev, { role: 'assistant', content: msg }])
          getContinueOutlineChat(projectName).then((r) => {
            const msgs = r?.data?.messages
            if (Array.isArray(msgs) && msgs.length) setFormatMessages(msgs)
          }).catch(() => {})
        }
        if (event.type === 'work') {
          const msg = event.message?.message || '大纲已更新'
          if (event.message?.outline) setOutline(event.message.outline)
          if (event.readiness) setReadiness(event.readiness)
          if (streamId) {
            patchProcessStep(setOutlineActivity, streamId, {
              status: 'done',
              streaming: false,
              title: '解析完成',
              message: msg,
              detail: '',
            })
            pushProcessStep(setOutlineActivity, {
              status: 'done',
              typeLabel: '系统',
              title: '写入存储',
              message: '大纲 JSON 已合并并保存到 workspace',
            })
          }
          setFormatMessages((prev) => [...prev, { role: 'assistant', content: msg }])
          getContinueOutlineChat(projectName).then((r) => {
            const msgs = r?.data?.messages
            if (Array.isArray(msgs) && msgs.length) setFormatMessages(msgs)
          }).catch(() => {})
          loadOutline()
          loadReadiness()
        }
        if (event.type === 'done' && event.channel === 'outline') {
          if (event.readiness) setReadiness(event.readiness)
          loadOutline()
          loadReadiness()
        }
        if (event.type === 'error') {
          setOutlineError(event.message || '处理失败')
          if (streamId) {
            patchProcessStep(setOutlineActivity, streamId, {
              status: 'error',
              streaming: false,
              title: '任务失败',
              message: event.message || '处理失败',
            })
          }
        }
        if (event.type === 'cancelled') {
          setOutlineError(event.message || '任务已取消')
        }
      }, reportStreamError)
      prepStreamRef.current = stream
      await stream.promise
    } catch (e) {
      reportStreamError(e)
    } finally {
      if (prepStreamRef.current === stream) prepStreamRef.current = null
      setActivePrepTask('')
      setPrepTaskCancelling(false)
      setOutlineBusy(false)
    }
  }

  const handleFormatSend = async () => {
    const msg = formatInput.trim()
    if (!msg || outlineBusy || prepTaskBusy) return
    setFormatInput('')
    await handleOutlineStream(
      sseContinueOutlineBrainstorm,
      { message: msg, history: formatMessages },
      msg,
      { taskLabel: '大纲对话' },
    )
  }

  const handleDeconstructOutline = async () => {
    const batchSize = clampBatchSize(batchChapterSize)
    setBatchChapterSize(batchSize)
    await handleOutlineStream(
      sseContinueOutlineDeconstruct,
      {
        message: '根据已导入章节正文逐批反推并完善全书大纲',
        batch_size: batchSize,
      },
      null,
      { persistLog: true, taskLabel: '反推全书大纲' },
    )
  }

  const handleOutlineChange = async (nextOutline) => {
    const requestId = ++outlineSaveRequestRef.current
    setOutline(nextOutline)
    try {
      const request = outlineSaveChainRef.current
        .catch(() => {})
        .then(() => mergeContinueOutline(projectName, nextOutline))
      outlineSaveChainRef.current = request
      const r = await request
      if (requestId !== outlineSaveRequestRef.current) return
      if (r?.data?.outline) setOutline(r.data.outline)
      if (r?.data?.readiness) setReadiness(r.data.readiness)
      else await loadReadiness()
    } catch (e) {
      if (requestId === outlineSaveRequestRef.current) {
        setOutlineError(formatApiErrorMessage(e, '保存失败'))
      }
    }
  }

  const handlePlotDeconstruct = async () => {
    if (prepStreamRef.current || prepTaskBusy || importBusyRef.current) return
    if (!await flushDirtySourceChapter()) return
    const batchSize = clampBatchSize(batchChapterSize)
    setBatchChapterSize(batchSize)
    setActivePrepTask('反推剧情规划')
    setPlotBusy(true)
    setPlotMsg('正在从正文逐批反推剧情规划…')
    let stream = null
    const reportStreamError = (error) => {
      setPlotMsg(formatApiErrorMessage(error, '反推失败'))
    }
    try {
      stream = sseContinuePlotDeconstruct(projectName, { batch_size: batchSize }, (event) => {
        if (event.type === 'process_step' && event.channel === 'plot') {
          applyPersistedProcessStep(setPlotActivity, event)
        }
        if (event.type === 'batch_progress') {
          setPlotMsg(event.message || '')
        }
        if (event.type === 'progress') {
          setPlotMsg(event.message || '')
        }
        if (event.type === 'step_done' || event.type === 'batch_done') {
          setPlotMsg(event.message || '')
          loadPlotData()
          if (event.readiness) setReadiness(event.readiness)
        }
        if (event.readiness) setReadiness(event.readiness)
        if (event.type === 'done') {
          setPlotMsg(event.message || '剧情规划完成')
          loadPlotData()
          loadReadiness()
        }
        if (event.type === 'error') {
          setPlotMsg(event.message || '反推失败')
        }
        if (event.type === 'cancelled') {
          setPlotMsg(event.message || '任务已取消')
        }
      }, reportStreamError)
      prepStreamRef.current = stream
      await stream.promise
    } catch (e) {
      reportStreamError(e)
    } finally {
      if (prepStreamRef.current === stream) prepStreamRef.current = null
      setActivePrepTask('')
      setPrepTaskCancelling(false)
      setPlotBusy(false)
    }
  }

  const handleSyncState = async () => {
    if (prepStreamRef.current || prepTaskBusy || importBusyRef.current) return
    if (!await flushDirtySourceChapter()) return
    const batchSize = clampBatchSize(batchChapterSize)
    setBatchChapterSize(batchSize)
    setActivePrepTask('同步状态记录')
    setSyncBusy(true)
    setSyncMsg('正在批量同步状态…')
    setSyncingChapter(null)
    let stream = null
    const reportStreamError = (error) => {
      setSyncMsg(formatApiErrorMessage(error, '同步失败'))
    }
    try {
      stream = sseContinueSyncState(projectName, { batch_size: batchSize }, (event) => {
        if (event.type === 'process_step' && event.channel === 'state') {
          applyPersistedProcessStep(setStateActivity, event)
        }
        if (event.type === 'batch_progress') {
          setSyncMsg(event.message || '')
          setSyncingChapter(null)
        }
        if (event.type === 'progress') {
          setSyncMsg(event.message || '')
          setSyncingChapter(event.chapter_number || null)
        }
        if (event.type === 'step_done' || event.type === 'batch_done') {
          setSyncMsg(event.message || '')
          setSyncingChapter(null)
          if (event.type === 'step_done' && event.chapter_number) {
            setChapters((prev) => prev.map((c) => (
              c.chapter_number === event.chapter_number
                ? { ...c, state_updated: true }
                : c
            )))
          }
          refreshStateSnapshot()
          if (event.readiness) setReadiness(event.readiness)
        }
        if (event.type === 'skip') {
          pushProcessStep(setStateActivity, {
            status: 'skip',
            typeLabel: '系统',
            title: `第 ${event.chapter_number} 章`,
            message: event.message || '已跳过',
          })
        }
        if (event.readiness) setReadiness(event.readiness)
        if (event.type === 'done') {
          setSyncMsg(event.message || '同步完成')
          refreshStateSnapshot()
        }
        if (event.type === 'error') {
          setSyncMsg(event.message || '同步失败')
        }
        if (event.type === 'cancelled') {
          setSyncMsg(event.message || '任务已取消')
        }
      }, reportStreamError)
      prepStreamRef.current = stream
      await stream.promise
      await loadReadiness()
    } catch (e) {
      reportStreamError(e)
    } finally {
      if (prepStreamRef.current === stream) prepStreamRef.current = null
      setActivePrepTask('')
      setPrepTaskCancelling(false)
      setSyncBusy(false)
      setSyncingChapter(null)
    }
  }

  const renderBatchSizeControl = (disabled = false) => (
    <label className="continue-batch-size">
      <span className="continue-batch-size-label">每批章数</span>
      <input
        type="number"
        className="continue-batch-size-input"
        min={1}
        max={50}
        value={batchChapterSize}
        onChange={(e) => setBatchChapterSize(clampBatchSize(e.target.value))}
        disabled={disabled}
      />
      <span className="continue-batch-size-hint">1–50 章/批</span>
    </label>
  )

  const setActiveTaskMessage = useCallback((message) => {
    if (activePrepTask.includes('状态')) setSyncMsg(message)
    else if (activePrepTask.includes('剧情')) setPlotMsg(message)
    else setOutlineError(message)
  }, [activePrepTask])

  const handleCancelPrepTask = useCallback(async () => {
    if (!projectName || !activePrepTask || prepTaskCancelling) return
    setPrepTaskCancelling(true)
    try {
      const r = await cancelContinuePrepareTask(projectName)
      const message = r?.data?.message || '已发送取消请求'
      setActiveTaskMessage(message)
      if (!r?.data?.running) {
        prepStreamRef.current?.()
        prepStreamRef.current = null
        setActivePrepTask('')
        setPrepTaskCancelling(false)
      }
    } catch (e) {
      setActiveTaskMessage(formatApiErrorMessage(e, '取消失败'))
      setPrepTaskCancelling(false)
    }
  }, [
    projectName,
    activePrepTask,
    prepTaskCancelling,
    setActiveTaskMessage,
  ])

  const handleRetryLoad = useCallback(async () => {
    setLoadError('')
    await Promise.all([loadReadiness(), loadChapters(), loadOutline()])
  }, [loadReadiness, loadChapters, loadOutline])

  const guardCurrentWorkspace = useCallback(async () => {
    if (activePrepTask) {
      const shouldLeave = window.confirm(`「${activePrepTask}」仍在运行。离开将取消任务，是否继续？`)
      if (!shouldLeave) return false
      try {
        await cancelContinuePrepareTask(projectName)
      } catch (e) {
        setActiveTaskMessage(formatApiErrorMessage(e, '任务取消失败，已停止离开'))
        return false
      }
      prepStreamRef.current?.()
      prepStreamRef.current = null
      setActivePrepTask('')
    }
    if (workspaceMode === 'create') {
      const saved = await createLeaveGuardRef.current?.()
      if (saved === false) return false
    } else if (
      selectedChapterRef.current
      && chapterContentDirtyRef.current
      && parsedChapters.length === 0
    ) {
      const saved = await persistImportedChapter(
        selectedChapterRef.current,
        chapterContent,
      )
      if (!saved) return false
    }
    return true
  }, [
    activePrepTask,
    workspaceMode,
    projectName,
    parsedChapters.length,
    chapterContent,
    persistImportedChapter,
    setActiveTaskMessage,
  ])

  const handleWorkspaceModeChange = useCallback(async (nextMode) => {
    if (nextMode === workspaceMode) return
    if (workspaceMode === 'create') {
      const saved = await createLeaveGuardRef.current?.()
      if (saved === false) return
    }
    if (nextMode === 'create' && !readiness?.can_continue) return
    if (nextMode === 'prep') {
      await Promise.all([loadChapters(), loadReadiness(), loadOutline()])
    }
    setWorkspaceMode(nextMode)
  }, [
    workspaceMode,
    readiness?.can_continue,
    loadChapters,
    loadReadiness,
    loadOutline,
  ])

  const handleBack = useCallback(() => {
    onBack?.()
  }, [onBack])

  const handleOpenPrompts = useCallback(async () => {
    if (await guardCurrentWorkspace()) onOpenPrompts?.()
  }, [guardCurrentWorkspace, onOpenPrompts])

  useEffect(() => {
    if (!leaveGuardRef) return undefined
    leaveGuardRef.current = guardCurrentWorkspace
    return () => {
      if (leaveGuardRef.current === guardCurrentWorkspace) leaveGuardRef.current = null
    }
  }, [leaveGuardRef, guardCurrentWorkspace])

  useEffect(() => () => {
    if (!prepStreamRef.current) return
    cancelContinuePrepareTask(projectName).catch(() => {})
    prepStreamRef.current()
    prepStreamRef.current = null
  }, [projectName])

  const handleStepClick = async (tabKey) => {
    if (workspaceMode === 'create') {
      const saved = await createLeaveGuardRef.current?.()
      if (saved === false) return
    }
    setPrepTab(tabKey)
    setWorkspaceMode('prep')
  }

  const plotStats = useMemo(() => {
    const vols = Object.entries(volumeOutlines || {})
    let blocks = 0
    vols.forEach(([, vo]) => {
      const b = vo?.卷剧情块
      if (Array.isArray(b)) blocks += b.length
    })
    return { volumeCount: vols.length, blockCount: blocks }
  }, [volumeOutlines])

  const selectedChapterRow = displayChapters.find((c) => c.chapter_number === selectedChapter)

  return (
    <div className="refine-studio continue-studio">
      <header className="refine-studio-header continue-studio-header">
        <div className="refine-studio-header-text continue-studio-header-text">
          <button type="button" className="btn-ghost btn-small" onClick={handleBack}>← 返回</button>
          <p className="refine-studio-kicker">拆书续写</p>
          <h1 className="refine-studio-page-title">{displayName}</h1>
          {/* {workspacePath && (
            <p className="continue-workspace-path" title="小说数据保存位置">
              📁 {workspacePath}
            </p>
          )} */}
        </div>
        <div className="refine-studio-segment continue-studio-segment" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === 'prep'}
            className={`refine-segment-btn${workspaceMode === 'prep' ? ' is-active' : ''}`}
            onClick={() => handleWorkspaceModeChange('prep')}
          >
            准备
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === 'create'}
            className={`refine-segment-btn${workspaceMode === 'create' ? ' is-active' : ''}`}
            onClick={() => handleWorkspaceModeChange('create')}
            disabled={!readiness?.can_continue}
            title={readiness?.can_continue ? '进入完整创作界面' : '请先完成准备步骤'}
          >
            创作
          </button>
        </div>
      </header>

      {loadError && (
        <div className="continue-panel-error continue-studio-global-error" role="alert">
          <span>{loadError}</span>
          <button type="button" className="btn-small btn-ghost" onClick={handleRetryLoad}>
            重试
          </button>
        </div>
      )}
      {activePrepTask && (
        <div className="continue-panel-msg continue-studio-task-banner" role="status">
          <span>正在执行：{activePrepTask}</span>
          <button
            type="button"
            className="btn-small btn-ghost"
            disabled={prepTaskCancelling}
            onClick={handleCancelPrepTask}
          >
            {prepTaskCancelling ? '取消中…' : '取消任务'}
          </button>
        </div>
      )}

      {workspaceMode === 'prep' ? (
        <div className="continue-prep-layout">
          <div className="continue-prep-main refine-editor-panel">
            <nav className="q-mode-bar continue-prep-mode-bar">
              <div className="q-mode-track continue-prep-track" role="tablist">
                {PREP_TABS.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    role="tab"
                    aria-selected={prepTab === t.key}
                    className={`q-mode-btn continue-prep-mode${prepTab === t.key ? ' active' : ''}`}
                    onClick={() => setPrepTab(t.key)}
                  >
                    <span className="q-mode-icon" aria-hidden>{t.icon}</span>
                    <span className="q-mode-text">
                      <span className="q-mode-title">{t.label}</span>
                    </span>
                  </button>
                ))}
              </div>
            </nav>

            <div className="continue-prep-body">
              {prepTab === 'import' && (
                <div className="continue-tab-pane continue-import-layout">
                  <div className="continue-import-batch refine-nav-panel">
                    <div className="continue-panel-section-head">
                      <h2>批量导入</h2>
                      <p>选择多个 TXT 时每个文件对应一章；单文件可含多章。也可新建空白章手动输入正文。</p>
                    </div>
                    <div className="continue-import-toolbar">
                      <label className={`btn-small btn-ghost continue-file-btn${importBusy || prepTaskBusy ? ' is-disabled' : ''}`}>
                        {importBusy ? '导入中…' : '选择 TXT 文件'}
                        <input type="file" accept=".txt,text/plain" multiple hidden disabled={importBusy || prepTaskBusy} onChange={handleImportFiles} />
                      </label>
                      <button
                        type="button"
                        className="btn-small btn-primary"
                        disabled={importBusy || prepTaskBusy || !importText.trim()}
                        onClick={handleImportPaste}
                      >
                        {importBusy ? '导入中…' : '导入粘贴内容'}
                      </button>
                      {parsedChapters.length > 0 && (
                        <>
                          <button
                            type="button"
                            className="btn-small btn-primary"
                            disabled={importBusy || prepTaskBusy}
                            onClick={() => performAutoImport({
                              chapters: parsedChapters,
                              sourceLabel: importPreviewLabel,
                            })}
                          >
                            确认导入 {parsedChapters.length} 章
                          </button>
                          <button
                            type="button"
                            className="btn-small btn-ghost"
                            disabled={importBusy || prepTaskBusy}
                            onClick={() => {
                              setParsedChapters([])
                              setImportPreviewLabel('')
                              selectedChapterRef.current = null
                              setSelectedChapter(null)
                              setChapterContent('')
                              setChapterDirty(false)
                              setImportMsg('已取消本次导入预览')
                            }}
                          >
                            取消预览
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="btn-small btn-ghost"
                        disabled={importBusy || prepTaskBusy}
                        onClick={handleCreateBlankChapter}
                      >
                        新增空白章
                      </button>
                    </div>
                    {importMsg && <p className="continue-panel-msg">{importMsg}</p>}
                    <textarea
                      className="continue-import-textarea"
                      placeholder="粘贴章节正文（可含多章）…"
                      value={importText}
                      onChange={(e) => setImportText(e.target.value)}
                      disabled={importBusy || prepTaskBusy}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                          e.preventDefault()
                          handleImportPaste()
                        }
                      }}
                      rows={6}
                    />
                    <div className="continue-chapter-list-head">
                      <span>来源章节</span>
                      <span className="continue-chapter-list-count">{displayChapters.length} 章</span>
                    </div>
                    <VirtualList
                      className="continue-chapter-list"
                      items={displayChapters}
                      estimateSize={66}
                      overscan={10}
                      emptyHint={<div className="continue-chapter-empty">导入后将在此显示章节</div>}
                      renderItem={(c) => (
                        <button
                          type="button"
                          className={`continue-chapter-item${selectedChapter === c.chapter_number ? ' is-active' : ''}`}
                          disabled={importBusy || prepTaskBusy}
                          onClick={() => openChapter(c.chapter_number)}
                        >
                          <span className="continue-chapter-num">第{c.chapter_number}章</span>
                          <span className="continue-chapter-title">{c.title || ''}</span>
                          <span className="continue-chapter-meta">
                            {getChapterLengthLabel(c, selectedChapter, chapterContent)}
                            {c.state_updated === false && ' · 待同步'}
                            {c.state_updated && ' · ✓'}
                          </span>
                        </button>
                      )}
                    />
                  </div>
                  <div className="continue-import-reader refine-editor-panel">
                    <div className="continue-reader-head">
                      <h3>{selectedChapterRow?.title || (selectedChapter ? `第${selectedChapter}章` : '章节预览')}</h3>
                      <div className="continue-reader-head-actions">
                        {selectedChapter && (
                          <span className="continue-reader-meta">{countChars(chapterContent)} 字 · 可直接编辑</span>
                        )}
                        {selectedChapter ? (
                          <button
                            type="button"
                            className="btn-small btn-primary"
                            disabled={importBusy || prepTaskBusy || chapterLoadFailed || !chapterContentDirty}
                            onClick={handleSaveChapterContent}
                          >
                            保存正文
                          </button>
                        ) : null}
                      </div>
                    </div>
                    <div className="continue-reader-body">
                      {loadingChapter ? (
                        <p className="continue-panel-hint">加载中…</p>
                      ) : selectedChapter && chapterLoadFailed ? (
                        <div className="continue-chapter-load-error">
                          <p className="continue-panel-hint">本章正文加载失败，编辑器已锁定以避免覆盖原文。</p>
                          <button type="button" className="btn-small btn-ghost" onClick={() => openChapter(selectedChapter)}>
                            重新加载
                          </button>
                        </div>
                      ) : selectedChapter ? (
                        <textarea
                          className="continue-reader-text"
                          value={chapterContent}
                          disabled={importBusy || prepTaskBusy || chapterLoadFailed}
                          onChange={(e) => handleChapterContentChange(e.target.value)}
                          onBlur={(e) => {
                            if (!chapterLoadFailed && parsedChapters.length === 0 && chapterContentDirtyRef.current) {
                              persistImportedChapter(selectedChapter, e.target.value)
                            }
                          }}
                          placeholder="（暂无正文）"
                        />
                      ) : (
                        <p className="continue-panel-hint">选择左侧章节查看正文</p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {prepTab === 'outline' && (
                <div className="continue-tab-pane continue-outline-workbench">
                  <nav className="q-mode-bar">
                    <div className="q-mode-track" role="tablist">
                      {OUTLINE_MODES.map((m) => (
                        <button
                          key={m.key}
                          type="button"
                          className={`q-mode-btn${outlineMode === m.key ? ' active' : ''}`}
                          disabled={prepTaskBusy || importBusy}
                          onClick={() => setOutlineMode(m.key)}
                        >
                          <span className="q-mode-text">
                            <span className="q-mode-title">{m.label}</span>
                            <span className="q-mode-sub">{m.sub}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </nav>
                  {outlineError ? (
                    <AgentConfigErrorHint
                      message={outlineError}
                      context="continue"
                      onOpenConfig={openAgentConfigTab}
                    />
                  ) : null}
                  <SystemProcessTimeline
                    title="系统处理动态"
                    items={outlineActivity}
                    running={outlineBusy}
                    emptyHint="发送对话或反推大纲后，将按时间顺序显示系统正在执行的步骤。"
                  />
                  <ResizableSplitLayout
                    className="continue-outline-split outline-split-layout"
                    storageKey={`continueOutline:split:${projectName}`}
                    defaultLeftFr={1}
                    defaultRightFr={1.1}
                    left={(
                    <div className="continue-outline-chat refine-nav-panel">
                      {outlineMode === 'format' ? (
                        <>
                          <div className="continue-panel-section-head">
                            <h3>大纲对话</h3>
                            <p>将已有大纲粘贴到对话框发送，AI 会格式化为系统 Schema 并更新右侧预览</p>
                          </div>
                          <div className="continue-chat-log" ref={formatLogRef}>
                            {formatMessages.length === 0 && (
                              <p className="continue-chat-empty">示例：「以下是我的已有大纲，请帮我格式化：……」</p>
                            )}
                            {formatMessages.map((m, i) => (
                              <div key={i} className={`continue-chat-bubble is-${m.role}`}>
                                <span className="continue-chat-role">{m.role === 'user' ? '你' : 'AI'}</span>
                                <div className="continue-chat-content">{m.content}</div>
                              </div>
                            ))}
                          </div>
                          <div className="continue-chat-compose">
                            <textarea
                              rows={4}
                              placeholder="粘贴或描述你的已有大纲…"
                              value={formatInput}
                              onChange={(e) => setFormatInput(e.target.value)}
                              disabled={outlineBusy || prepTaskBusy || importBusy}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) handleFormatSend()
                              }}
                            />
                            <button type="button" className="btn-primary" disabled={outlineBusy || prepTaskBusy || importBusy || !formatInput.trim()} onClick={handleFormatSend}>
                              {outlineBusy ? '处理中…' : '发送'}
                            </button>
                          </div>
                        </>
                      ) : (
                        <div className="continue-deconstruct-card">
                          <div className="continue-panel-section-head">
                            <h3>从正文反推大纲</h3>
                            <p>读取已导入章节，归纳全书故事、卷结构与人物设定（需先完成章节导入）</p>
                          </div>
                          <div className="continue-deconstruct-stats">
                            <span>已导入有效正文 {sourceChapterCount} 章</span>
                            {renderBatchSizeControl(outlineBusy || prepTaskBusy)}
                          </div>
                          <button
                            type="button"
                            className="btn-primary"
                            disabled={outlineBusy || prepTaskBusy || importBusy || sourceChapterCount === 0}
                            onClick={handleDeconstructOutline}
                          >
                            {outlineBusy ? '反推中…' : '开始反推大纲'}
                          </button>
                        </div>
                      )}
                    </div>
                    )}
                    right={(
                    <div className="continue-outline-preview outline-draft-preview">
                      <div className="continue-panel-section-head">
                        <h3>大纲预览</h3>
                        <p>双击编辑；各块右上角 <strong>AI 填写 ✦</strong> 维护整块，保存后写入本书</p>
                      </div>
                      <OutlinePreviewWithAi
                        outline={outline}
                        onOutlineChange={handleOutlineChange}
                        novelName={projectName}
                        disabled={prepTaskBusy || importBusy}
                      />
                    </div>
                    )}
                  />
                </div>
              )}

              {prepTab === 'plot' && (
                <div className="continue-tab-pane continue-plot-workbench">
                  <div className="continue-plot-hero">
                    <div className="continue-plot-hero-text">
                      <h2>剧情规划</h2>
                      <p>基于<strong>已导入正文</strong>，按批维护各卷剧情块与衔接点，供续写时注入上下文。</p>
                    </div>
                    <div className="continue-plot-hero-actions">
                      {renderBatchSizeControl(plotBusy || prepTaskBusy)}
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={plotBusy || prepTaskBusy || importBusy || plotLoading || sourceChapterCount === 0}
                      onClick={handlePlotDeconstruct}
                    >
                      {plotBusy ? '反推中…' : '从正文反推剧情规划'}
                    </button>
                    </div>
                  </div>
                  {plotMsg ? (
                    <AgentConfigMessage
                      message={plotMsg}
                      context="continue"
                      onOpenConfig={openAgentConfigTab}
                    />
                  ) : null}
                  <SystemProcessTimeline
                    title="系统处理动态"
                    items={plotActivity}
                    running={plotBusy}
                    emptyHint="反推剧情规划时，将按时间顺序显示各卷的处理步骤。"
                  />
                  <div className="continue-plot-stats-row">
                    <div className="continue-stat-card">
                      <span className="continue-stat-value">{sourceChapterCount}</span>
                      <span className="continue-stat-label">已导入章节</span>
                    </div>
                    <div className="continue-stat-card">
                      <span className="continue-stat-value">{plotStats.volumeCount}</span>
                      <span className="continue-stat-label">卷纲</span>
                    </div>
                    <div className="continue-stat-card">
                      <span className="continue-stat-value">{plotStats.blockCount}</span>
                      <span className="continue-stat-label">剧情块</span>
                    </div>
                    <div className="continue-stat-card">
                      <span className="continue-stat-value">{Array.isArray(currentPlot?.活跃剧情弧) ? currentPlot.活跃剧情弧.length : 0}</span>
                      <span className="continue-stat-label">活跃剧情弧</span>
                    </div>
                  </div>
                  {plotLoading ? (
                    <p className="continue-panel-hint">加载中…</p>
                  ) : Object.keys(volumeOutlines).length === 0 ? (
                    <div className="continue-plot-empty refine-empty">
                      <span className="refine-empty-icon" aria-hidden>🎬</span>
                      <p className="refine-empty-title">暂无剧情规划</p>
                      <p className="refine-empty-hint">导入章节后，点击「从正文反推剧情规划」生成卷剧情块</p>
                    </div>
                  ) : (
                    <div className="outline-view continue-plot-volumes continue-plot-volumes--stack">
                      <div className="volume-outline-list">
                        {Object.entries(volumeOutlines).map(([key, rawVo]) => (
                          <VolumeOutlineCollapsible
                            key={key}
                            vol={key}
                            vo={normalizeVolumeOutline(rawVo)}
                            onSave={prepTaskBusy ? undefined : async (volKey, newVo) => {
                              const prevVo = volumeOutlines[volKey]
                              setVolumeOutlines((prev) => ({ ...prev, [volKey]: newVo }))
                              try {
                                await updateVolumeOutline(projectName, volKey, newVo)
                              } catch (e) {
                                setVolumeOutlines((prev) => ({ ...prev, [volKey]: prevVo }))
                                setPlotMsg(formatApiErrorMessage(e, '保存失败'))
                              }
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {prepTab === 'state' && (
                <div className="continue-tab-pane continue-state-workbench">
                  <div className="continue-plot-hero">
                    <div className="continue-plot-hero-text">
                      <h2>状态记录</h2>
                      <p>对已导入章节按批执行状态更新，写入章细纲、实体卡与剧情指针。</p>
                    </div>
                    <div className="continue-plot-hero-actions">
                      {renderBatchSizeControl(syncBusy || prepTaskBusy)}
                      <button type="button" className="btn-primary" disabled={syncBusy || prepTaskBusy || importBusy || sourceChapterCount === 0} onClick={handleSyncState}>
                        {syncBusy ? '同步中…' : '批量同步状态'}
                      </button>
                    </div>
                  </div>
                  {syncMsg ? (
                    <AgentConfigMessage
                      message={syncMsg}
                      context="continue"
                      onOpenConfig={openAgentConfigTab}
                    />
                  ) : null}
                  <SystemProcessTimeline
                    title="系统处理动态"
                    items={stateActivity}
                    running={syncBusy}
                    emptyHint="批量同步时，将按批显示状态更新步骤，每批内逐章写入 workspace。"
                  />
                  <div className="continue-plot-stats-row">
                    <div className="continue-stat-card">
                      <span className="continue-stat-value">{entityCount}</span>
                      <span className="continue-stat-label">实体卡</span>
                    </div>
                    <div className="continue-stat-card">
                      <span className="continue-stat-value">{Array.isArray(stateTraces) ? stateTraces.length : 0}</span>
                      <span className="continue-stat-label">状态追踪</span>
                    </div>
                    <div className="continue-stat-card">
                      <span className="continue-stat-value">{readiness?.synced_count ?? 0}/{readiness?.imported_count ?? sourceChapterCount}</span>
                      <span className="continue-stat-label">章节已同步</span>
                    </div>
                  </div>
                  <VirtualList
                    className="continue-state-list"
                    items={sourceChapters}
                    estimateSize={52}
                    overscan={12}
                    emptyHint={<div className="continue-panel-hint">暂无来源章节</div>}
                    renderItem={(c) => (
                      <div
                        className={[
                          'continue-state-row',
                          c.state_updated !== false ? 'is-done' : 'is-pending',
                          syncBusy && syncingChapter === c.chapter_number ? 'is-syncing' : '',
                        ].filter(Boolean).join(' ')}
                      >
                        <span className="continue-state-num">第{c.chapter_number}章</span>
                        <span className="continue-state-title">{c.title}</span>
                        <span className="continue-state-flag">
                          {syncBusy && syncingChapter === c.chapter_number
                            ? '同步中…'
                            : c.state_updated !== false ? '已同步' : '待同步'}
                        </span>
                      </div>
                    )}
                  />
                </div>
              )}
              {prepTab === 'settings' && (
                <div className="continue-tab-pane continue-settings-pane">
                <ContinueAiConfigPanel
                  projectName={projectName}
                  onSaved={(r) => {
                    if (r) setReadiness(r)
                    else loadReadiness()
                    getContinueAgentModels(projectName)
                      .then((res) => { if (res?.data?.configured) setAgentAlertOpen(false) })
                      .catch(() => {})
                  }}
                />
                </div>
              )}
            </div>
          </div>

          <aside className="continue-prep-sidebar">
            <ReadinessFlowchart
              readiness={readiness}
              loading={readinessLoading}
              onStepClick={handleStepClick}
              onStartContinue={() => handleWorkspaceModeChange('create')}
            />
          </aside>
        </div>
      ) : (
        <div className="continue-studio-create">
          <Suspense fallback={<p className="continue-panel-hint">正在加载创作工作台…</p>}>
            <NovelDetail
              novel={{ ...novel, source: 'deconstruct_continue' }}
              embedded
              onOpenPrompts={handleOpenPrompts}
              leaveGuardRef={createLeaveGuardRef}
            />
          </Suspense>
        </div>
      )}

      {agentAlertOpen && createPortal(
        <div
          className="agent-config-alert-overlay"
          role="dialog"
          aria-modal="true"
          onClick={() => setAgentAlertOpen(false)}
        >
          <div
            className="agent-config-alert-dialog agent-config-alert-dialog--wide"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="agent-config-alert-title">查看续写 AI 配置</h3>
            <p className="agent-config-alert-desc">
              《{displayName}》的续写准备与创作阶段统一使用顶部「AI 配置」中的全局 Agent。
            </p>
            <ContinueAiConfigPanel
              projectName={projectName}
              onSaved={(r) => {
                if (r) setReadiness(r)
                getContinueAgentModels(projectName)
                  .then((res) => { if (res?.data?.configured) setAgentAlertOpen(false) })
                  .catch(() => {})
              }}
            />
            <div className="agent-config-alert-actions">
              <button type="button" className="btn-ghost" onClick={() => setAgentAlertOpen(false)}>
                稍后配置
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
