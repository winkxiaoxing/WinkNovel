import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import NovelCreateAction from './NovelCreateAction'
import {
  clearImportPanelState,
  readImportPanelState,
  saveImportPanelState,
} from './studioPersistUtils'
import {
  STUDIO_IMPORT_DRAFT_STORAGE_KEY,
  writeImportDraftId,
} from './studioDraftUtils'
import StudioConfirmModal from './StudioConfirmModal'
import OutlinePreviewWithAi from './OutlinePreviewWithAi'
import ResizableSplitLayout from './ResizableSplitLayout'
import StagedOutlineProgress from './StagedOutlineProgress'
import { computeOutlineCompleteness, EMPTY_OUTLINE, resolveNovelName, sanitizeNovelName } from './novelCreateUtils'
import { OUTLINE_GENERATION_STAGES, runStagedOutlineStream } from './outlineStageUtils'
import {
  createOutlineDraftSession,
  formatApiErrorMessage,
  getOutlineDraftOutlineLatest,
  listOutlineDraftSessions,
  mergeOutlineDraftPatch,
  sseOutlineDraftDeconstruct,
} from '../../api'
import { useAppNotice } from '../common/useAppNotice'

function cloneEmptyOutline() {
  try {
    return JSON.parse(JSON.stringify(EMPTY_OUTLINE))
  } catch {
    return { ...EMPTY_OUTLINE }
  }
}

const IMPORT_MODES = [
  {
    id: 'paste',
    label: '粘贴大纲',
    stepTitle: '① 粘贴材料',
    action: '解析大纲',
    desc: '把已有大纲、设定集或 bullet 列表粘贴进来，AI 一次性整理成标准结构（不是聊天，是格式化导入）。',
  },
  {
    id: 'deconstruct',
    label: '参考拆书',
    stepTitle: '① 上传参考书',
    action: '开始拆书',
    desc: '上传参考小说 TXT，AI 提炼节奏/爽点/结构规律并迁移到你的项目（不会复写原文）。',
  },
]

async function readTextFile(file) {
  return String(await file.text() || '')
}

export default function OutlineImportPanel({
  onSuccess,
  onProgressChange,
  onSwitchToCoCreate,
  importDraftId = '',
  onImportDraftIdChange,
  onCoCreateDraftHandoff,
}) {
  const [importMode, setImportMode] = useState('paste')
  const [draftId, setDraftId] = useState(importDraftId || '')
  const [outline, setOutline] = useState(null)
  const [pasteText, setPasteText] = useState('')
  const [refs, setRefs] = useState([])
  const [cards, setCards] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useAppNotice(error, {
    id: 'outline-import-error',
    title: '大纲导入未完成',
  })
  const [importStep, setImportStep] = useState(1)
  const [stagedIndex, setStagedIndex] = useState(0)
  const [stageStatus, setStageStatus] = useState({})
  const [streamLog, setStreamLog] = useState([])
  const [streamMessage, setStreamMessage] = useState('')
  const [liveStream, setLiveStream] = useState(null)
  const [stepResults, setStepResults] = useState([])
  const [aborting, setAborting] = useState(false)
  const [hydrated, setHydrated] = useState(false)
  const [confirmModal, setConfirmModal] = useState(null)
  const [leftPanelView, setLeftPanelView] = useState('input') // input | progress
  const [parseNotice, setParseNotice] = useState('')
  const [parsePhase, setParsePhase] = useState('idle') // idle | running | done | aborted
  const abortRef = useRef({ aborted: false, current: null })
  const persistTimerRef = useRef(null)

  const activeMode = IMPORT_MODES.find((m) => m.id === importMode) || IMPORT_MODES[0]
  const completeness = useMemo(() => computeOutlineCompleteness(outline), [outline])
  const novelName = useMemo(() => resolveNovelName(outline), [outline])

  const hasParseSession = useMemo(
    () => stepResults.length > 0
      || streamLog.length > 0
      || Object.keys(stageStatus).length > 0,
    [stepResults.length, streamLog.length, stageStatus],
  )

  const showProgressPanel = importMode === 'paste' && leftPanelView === 'progress' && (busy || hasParseSession || parsePhase !== 'idle')

  useEffect(() => {
    if (!parseNotice) return undefined
    const timer = setTimeout(() => setParseNotice(''), 8000)
    return () => clearTimeout(timer)
  }, [parseNotice])

  useEffect(() => {
    onProgressChange?.({
      label: '导入完整度',
      value: completeness.ratio,
      meta: importStep >= 2 ? completeness.meta : '完成导入解析后显示完整度',
    })
  }, [completeness, importStep, onProgressChange])

  useEffect(() => {
    const saved = readImportPanelState()
    if (saved) {
      setImportMode(saved.importMode)
      setPasteText(saved.pasteText || '')
      setRefs(saved.refs || [])
      setCards(saved.cards || [])
      setImportStep(saved.importStep || 1)
    }
    setHydrated(true)
  }, [])

  useEffect(() => {
    if (!hydrated) return
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current)
    persistTimerRef.current = setTimeout(() => {
      persistTimerRef.current = null
      saveImportPanelState({
        importMode,
        pasteText,
        refs,
        cards,
        importStep,
      })
    }, 450)
    return () => {
      if (persistTimerRef.current) clearTimeout(persistTimerRef.current)
    }
  }, [hydrated, importMode, pasteText, refs, cards, importStep])

  const refreshOutline = useCallback(async (id) => {
    try {
      const latest = await getOutlineDraftOutlineLatest(id)
      setOutline(latest?.data?.outline || EMPTY_OUTLINE)
    } catch {
      // ignore
    }
  }, [])

  const ensureDraft = useCallback(async () => {
    if (draftId) return draftId
    const res = await createOutlineDraftSession()
    const id = res.data.draft_id
    setDraftId(id)
    setOutline(res.data.outline || EMPTY_OUTLINE)
    onImportDraftIdChange?.(id)
    return id
  }, [draftId, onImportDraftIdChange])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const preferred = String(importDraftId || '').trim()
      if (preferred) {
        if (!cancelled) setDraftId(preferred)
        await refreshOutline(preferred)
        return
      }
      try {
        const saved = String(localStorage.getItem(STUDIO_IMPORT_DRAFT_STORAGE_KEY) || '').trim()
        if (!saved || cancelled) return
        setDraftId(saved)
        await refreshOutline(saved)
      } catch {
        // ignore
      }
    })()
    return () => { cancelled = true }
  }, [importDraftId, refreshOutline])

  useEffect(() => {
    if (!draftId) return
    try { localStorage.setItem(STUDIO_IMPORT_DRAFT_STORAGE_KEY, draftId) } catch { /* ignore */ }
    onImportDraftIdChange?.(draftId)
  }, [draftId, onImportDraftIdChange])

  const handleRefFiles = async (evt) => {
    const files = Array.from(evt.target.files || [])
    const next = []
    for (const f of files) {
      try {
        const content = await readTextFile(f)
        if (content.trim()) next.push({ name: f.name, content })
      } catch {
        // ignore
      }
    }
    if (next.length) setRefs((prev) => [...prev, ...next])
    evt.target.value = ''
  }

  const removeRef = (name) => setRefs((prev) => prev.filter((x) => x.name !== name))

  const appendStreamLog = (line) => {
    if (!line) return
    setStreamLog((prev) => [...prev.slice(-40), line])
  }

  const computeResumeIndex = useCallback((status = stageStatus) => {
    for (let i = 0; i < OUTLINE_GENERATION_STAGES.length; i += 1) {
      const id = OUTLINE_GENERATION_STAGES[i].id
      const st = status[id]
      if (st !== 'done' && st !== 'warn') return i
    }
    return OUTLINE_GENERATION_STAGES.length
  }, [stageStatus])

  const canContinueParse = useMemo(
    () => parsePhase === 'aborted' && computeResumeIndex() < OUTLINE_GENERATION_STAGES.length,
    [parsePhase, computeResumeIndex],
  )

  const finalizeParseStreamState = (phase, message) => {
    setParsePhase(phase)
    setStreamMessage(message)
    setLiveStream({ running: false, thinking: '', delta: '', stageId: null })
  }

  const runImportParse = async (startFromIndex = 0) => {
    const text = pasteText.trim()
    if (!text || busy) return
    setBusy(true)
    setError('')
    setParseNotice('')
    setImportStep(2)
    setLeftPanelView('progress')
    setParsePhase('running')
    if (startFromIndex === 0) {
      setStagedIndex(0)
      setStageStatus({})
      setStreamLog([])
      setStepResults([])
    } else {
      setStageStatus((prev) => {
        const next = { ...prev }
        for (let i = startFromIndex; i < OUTLINE_GENERATION_STAGES.length; i += 1) {
          const id = OUTLINE_GENERATION_STAGES[i].id
          if (next[id] === 'running' || next[id] === 'aborted' || next[id] === 'error') {
            delete next[id]
          }
        }
        return next
      })
      appendStreamLog(`↻ 从第 ${startFromIndex + 1} 步继续解析…`)
    }
    setLiveStream({ running: true, thinking: '', delta: '', stageId: null })
    setStreamMessage(startFromIndex > 0 ? '从上次中断处继续解析…' : '初始化分步解析…')
    setAborting(false)
    abortRef.current = { aborted: false, current: null }
    onProgressChange?.({ label: '导入解析', value: 0, meta: '分步整理大纲结构…' })

    try {
      const id = await ensureDraft()
      const contextText = [
        '【导入任务】请将以下大纲/设定文本整理为标准 Outline JSON 结构。',
        '保留原意，分阶段写入对应字段，不要闲聊。',
        '',
        text,
      ].join('\n')

      const result = await runStagedOutlineStream({
        draftId: id,
        taskLabel: '导入解析',
        contextText,
        referenceMaterials: refs,
        abortRef: abortRef.current,
        startFromIndex,
        onStageStart: (stage, index) => {
          setStagedIndex(index)
          setStageStatus((prev) => ({ ...prev, [stage.id]: 'running' }))
          setStreamMessage(`正在解析：${stage.title}`)
          appendStreamLog(`▶ 开始 ${stage.title}`)
        },
        onEvent: (stage, event) => {
          if (event.type === 'thinking') {
            appendStreamLog(`💭 ${stage.title}：思考中…`)
          } else if (event.type === 'stage_progress') {
            const fields = (event.fields_updated || []).join('、')
            if (fields) appendStreamLog(`✓ ${stage.title}：已写入 ${fields}`)
          } else if (event.type === 'work') {
            const msg = event?.message?.message || ''
            const prefix = event.fallback ? '⚠' : '✓'
            if (msg) appendStreamLog(`${prefix} ${stage.title}：${msg.slice(0, 80)}`)
            else if (event.fallback) appendStreamLog(`⚠ ${stage.title}：解析未完全符合模板，已降级保存`)
          }
        },
        onStageDone: async (stage, event) => {
          setStageStatus((prev) => ({ ...prev, [stage.id]: event?.fallback ? 'warn' : 'done' }))
          await refreshOutline(id)
        },
        onStreamUpdate: (u) => setLiveStream(u),
        onStepResult: (r) => {
          setStepResults((prev) => {
            const rest = prev.filter((x) => x.stageId !== r.stageId)
            return [...rest, r]
          })
        },
        onProgress: (s) => onProgressChange?.(s),
        onError: (e, stage) => {
          if (e?.name === 'AbortError') return
          if (stage) setStageStatus((prev) => ({ ...prev, [stage.id]: 'error' }))
        },
      })

      setOutline(result.outline || outline)
      setImportStep(3)
      setLeftPanelView('progress')
      setStageStatus((prev) => {
        const next = { ...prev }
        OUTLINE_GENERATION_STAGES.forEach((s) => {
          next[s.id] = prev[s.id] === 'warn' ? 'warn' : 'done'
        })
        return next
      })
      finalizeParseStreamState('done', '全部分步解析已完成')
      setParseNotice('解析完成，可在右侧预览结果，或切换回「编辑输入」修改材料后重新解析。')
      onProgressChange?.({
        label: '导入完整度',
        value: computeOutlineCompleteness(result.outline).ratio,
        meta: '分步解析完成',
      })
    } catch (e) {
      if (e?.name === 'AbortError') {
        setLeftPanelView('progress')
        setStageStatus((prev) => {
          const next = { ...prev }
          const idx = computeResumeIndex(prev)
          const stage = OUTLINE_GENERATION_STAGES[idx]
          if (stage && next[stage.id] === 'running') next[stage.id] = 'aborted'
          return next
        })
        finalizeParseStreamState('aborted', '解析已中断，可点击「继续解析」从上次进度接着完成')
        setParseNotice('解析已中断，已完成步骤的内容已保留在右侧预览中。')
      } else {
        setError(formatApiErrorMessage(e, '解析失败'))
        finalizeParseStreamState('idle', '')
      }
    } finally {
      setBusy(false)
      setAborting(false)
    }
  }

  const handlePasteImport = () => runImportParse(0)

  const handleContinueParse = () => {
    const idx = computeResumeIndex()
    if (idx >= OUTLINE_GENERATION_STAGES.length) return
    runImportParse(idx)
  }

  const handleAbortImport = () => {
    setAborting(true)
    abortRef.current.aborted = true
    abortRef.current.abort?.()
  }

  const handleDeconstruct = async () => {
    if (refs.length === 0 || busy) return
    setBusy(true)
    setError('')
    setCards([])
    setImportStep(2)
    try {
      const id = await ensureDraft()
      const stream = sseOutlineDraftDeconstruct(
        {
          draft_id: id,
          context_summary: '',
          reference_materials: refs,
        },
        async (event) => {
          if (event.type === 'work') {
            await refreshOutline(id)
            if (Array.isArray(event?.message?.deconstruction_cards)) {
              setCards(event.message.deconstruction_cards)
            }
            setImportStep(3)
            setBusy(false)
          } else if (event.type === 'error') {
            setError(event.message || '拆书失败')
            setBusy(false)
          }
        },
        (e) => {
          setError(e.message || '拆书失败')
          setBusy(false)
        },
      )
      await stream.promise
    } catch (e) {
      setError(formatApiErrorMessage(e, '拆书失败'))
      setBusy(false)
    }
  }

  const handleOutlineChange = useCallback(async (nextOutline, meta = {}) => {
    if (meta?.refreshDraftId) {
      await refreshOutline(meta.refreshDraftId)
      return
    }
    if (nextOutline && typeof nextOutline === 'object') {
      setOutline(nextOutline)
    }
    if (meta?.skipMerge) return

    const id = draftId || await ensureDraft().catch(() => '')
    if (!id || !nextOutline || typeof nextOutline !== 'object') return
    try {
      const res = await mergeOutlineDraftPatch(id, {
        patch: nextOutline,
        source: 'import_preview_edit',
        message: 'import_preview_edit',
      })
      if (res?.data?.outline) setOutline(res.data.outline)
    } catch {
      // ignore local edit sync errors
    }
  }, [draftId, ensureDraft, refreshOutline])

  const canHandoffToCoCreate = Boolean(onSwitchToCoCreate)

  const resetImportWorkspace = () => {
    clearImportPanelState()
    writeImportDraftId('')
    onImportDraftIdChange?.('')
    setDraftId('')
    setOutline(null)
    setPasteText('')
    setRefs([])
    setCards([])
    setImportStep(1)
    setLeftPanelView('input')
    setParsePhase('idle')
    setParseNotice('')
    setStagedIndex(0)
    setStageStatus({})
    setStreamLog([])
    setStreamMessage('')
    setLiveStream(null)
    setStepResults([])
    setError('')
    setAborting(false)
  }

  const performHandoffToCoCreate = async () => {
    const id = await ensureDraft()
    if (outline && id) {
      try {
        await mergeOutlineDraftPatch(id, { patch: outline, source: 'import_handoff', message: 'handoff_to_cocreate' })
      } catch {
        // ignore
      }
    }
    onCoCreateDraftHandoff?.(id)
    resetImportWorkspace()
    onSwitchToCoCreate()
  }

  const handleHandoffToCoCreate = async () => {
    if (!onSwitchToCoCreate || busy || !novelName) return
    try {
      const res = await listOutlineDraftSessions()
      const drafts = res?.data?.drafts || []
      const conflicts = drafts.filter((d) => {
        const otherId = String(d?.draft_id || '').trim()
        if (!otherId || otherId === draftId) return false
        return sanitizeNovelName(d?.novel_name) === novelName
      })
      if (conflicts.length > 0) {
        const lines = conflicts
          .slice(0, 5)
          .map((d) => `- ${d.novel_name || '（未命名）'} (${d.draft_id})`)
          .join('\n')
        setConfirmModal({
          tone: 'info',
          title: '书名与其他草案重复',
          message: `当前书名「${novelName}」与以下草案重复，继续带入 AI 共创可能导致混淆。`,
          detail: lines,
          confirmLabel: '仍要继续',
          onConfirm: () => {
            setConfirmModal(null)
            performHandoffToCoCreate()
          },
        })
        return
      }
      await performHandoffToCoCreate()
    } catch (e) {
      setError(formatApiErrorMessage(e, '检查草案冲突失败'))
    }
  }

  const handleFileUpload = async (evt) => {
    const files = Array.from(evt.target.files || [])
    const texts = []
    for (const f of files) {
      try {
        const content = await readTextFile(f)
        if (content.trim()) texts.push(content)
      } catch {
        // ignore
      }
    }
    if (texts.length) {
      setPasteText((prev) => (prev.trim() ? prev + '\n\n' + texts.join('\n\n') : texts.join('\n\n')))
    }
    evt.target.value = ''
  }

  const hasPreviewOutline = Boolean(outline && completeness.ratio > 0)

  const handleClearPreviewOutline = async () => {
    if (busy || !hasPreviewOutline) return
    setConfirmModal({
      tone: 'default',
      title: '清空大纲预览',
      message: '确定清空右侧大纲预览？将恢复为空模板，左侧粘贴内容将保留，可重新解析。',
      confirmLabel: '清空预览',
      onConfirm: async () => {
        setConfirmModal(null)
        const empty = cloneEmptyOutline()
        setOutline(empty)
        const id = draftId || await ensureDraft().catch(() => '')
        if (id) {
          try {
            const res = await mergeOutlineDraftPatch(id, {
              patch: empty,
              source: 'import_clear_preview',
              message: 'import_clear_preview',
            })
            if (res?.data?.outline) setOutline(res.data.outline)
            else await refreshOutline(id)
          } catch {
            // ignore
          }
        }
      },
    })
  }

  const resetPasteInput = () => {
    if (busy) return
    setPasteText('')
    setImportStep(1)
    setLeftPanelView('input')
    setError('')
    setParseNotice('')
    setParsePhase('idle')
    setStagedIndex(0)
    setStageStatus({})
    setStreamLog([])
    setStreamMessage('')
    setLiveStream(null)
    setStepResults([])
  }

  const renderPasteProgress = () => (
    <>
      {parseNotice ? (
        <div className="import-studio-notice" role="status">
          <span>{parseNotice}</span>
          <button type="button" className="import-studio-notice-close" onClick={() => setParseNotice('')} aria-label="关闭提示">×</button>
        </div>
      ) : null}
      <StagedOutlineProgress
        stages={OUTLINE_GENERATION_STAGES}
        currentIndex={stagedIndex}
        stageStatus={stageStatus}
        streamLog={streamLog}
        currentMessage={streamMessage}
        liveStream={liveStream}
        stepResults={stepResults}
        aborting={aborting}
        parsePhase={busy ? 'running' : parsePhase}
        onAbort={handleAbortImport}
        onContinue={handleContinueParse}
        canContinue={canContinueParse}
        title={busy ? 'AI 正在分步解析大纲' : '分步解析过程回顾'}
      />
    </>
  )

  return (
    <div className="import-studio">

      <ResizableSplitLayout
        className="import-studio-grid outline-split-layout"
        storageKey="importStudio:split"
        defaultLeftFr={1}
        defaultRightFr={1.15}
        left={(
        <div className="import-studio-input">
          <div className="import-studio-input-head">
            <h3>{activeMode.stepTitle}</h3>
            <p>{activeMode.desc}</p>
          </div>

          {importMode === 'paste' ? (
            <>
              {hasParseSession && !busy ? (
                <div className="import-studio-view-toggle" role="tablist" aria-label="左侧视图切换">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={leftPanelView === 'input'}
                    className={leftPanelView === 'input' ? 'active' : ''}
                    onClick={() => setLeftPanelView('input')}
                  >
                    编辑输入
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={leftPanelView === 'progress'}
                    className={leftPanelView === 'progress' ? 'active' : ''}
                    onClick={() => setLeftPanelView('progress')}
                  >
                    解析过程
                  </button>
                </div>
              ) : null}

              <div className="import-studio-input-scroll">
                {showProgressPanel ? (
                  renderPasteProgress()
                ) : busy ? (
                  <div className="import-studio-parsing">
                    <div className="create-generating-orb" aria-hidden>
                      <span className="create-generating-ring" />
                      <span className="create-generating-core">✦</span>
                    </div>
                    <div className="import-studio-parsing-text">
                      <div className="import-studio-parsing-title">AI 正在解析大纲</div>
                      <div className="import-studio-parsing-sub">整理结构并写入标准字段，请稍候…</div>
                    </div>
                  </div>
                ) : (
                  <textarea
                    placeholder="在此粘贴大纲全文、章纲、或设定文档…"
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                    disabled={busy}
                  />
                )}
              </div>

              <div className="import-studio-input-actions">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={handlePasteImport}
                  disabled={!pasteText.trim() || busy}
                >
                  {busy ? '解析中…' : `${activeMode.action} →`}
                </button>
                {!busy && (
                  <label className="btn-ghost import-studio-file-btn" title="从 TXT 文件导入内容">
                    📎 上传文件
                    <input
                      type="file"
                      accept=".txt,text/plain"
                      multiple
                      onChange={handleFileUpload}
                      style={{ display: 'none' }}
                    />
                  </label>
                )}
                <button type="button" className="btn-ghost" onClick={resetPasteInput} disabled={busy}>
                  清空
                </button>
              </div>
            </>
          ) : (
            <div className="import-studio-deconstruct">
              <label className="import-studio-upload btn-ghost">
                📎 选择参考 TXT（可多选）
                <input type="file" accept=".txt,text/plain" multiple onChange={handleRefFiles} style={{ display: 'none' }} />
              </label>
              {refs.length > 0 && (
                <div className="q-ref-list">
                  {refs.map((rf) => (
                    <span key={rf.name} className="q-ref-chip">
                      📄 {rf.name}
                      <button type="button" onClick={() => removeRef(rf.name)} disabled={busy}>×</button>
                    </span>
                  ))}
                </div>
              )}
              {busy && (
                <div className="import-studio-parsing">
                  <div className="create-generating-orb" aria-hidden>
                    <span className="create-generating-ring" />
                    <span className="create-generating-core">✦</span>
                  </div>
                  <div className="import-studio-parsing-text">
                    <div className="import-studio-parsing-title">AI 正在拆书分析</div>
                    <div className="import-studio-parsing-sub">提炼节奏与爽点结构，稍候…</div>
                  </div>
                </div>
              )}
              <div className="import-studio-input-actions">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={handleDeconstruct}
                  disabled={refs.length === 0 || busy}
                >
                  {busy ? '拆书中…' : `${activeMode.action} →`}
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

        </div>
        )}
        right={(
        <div className="import-studio-preview">
          <div className="import-studio-preview-head">
            <div className="studio-preview-head-row">
              <div className="studio-preview-head-main">
                <h3>标准大纲预览</h3>
                <p>导入结果实时映射到结构；<strong>双击</strong>编辑书名与字段，各块右上角 <strong>AI 填写 ✦</strong> 维护整块。</p>
              </div>
              <div className="studio-preview-head-actions">
                {canHandoffToCoCreate ? (
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={handleHandoffToCoCreate}
                    disabled={busy || !novelName}
                    title={novelName ? `将「${novelName}」带入 AI 共创；导入界面将重置为空` : '请先在预览区填写书名后再带入 AI 共创'}
                  >
                    AI 共创完善 →
                  </button>
                ) : null}
                {hasPreviewOutline ? (
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={handleClearPreviewOutline}
                    disabled={busy}
                    title="仅清空右侧大纲预览，保留左侧粘贴内容"
                  >
                    清空预览
                  </button>
                ) : null}
                <NovelCreateAction
                  outline={outline}
                  busy={busy}
                  onSuccess={(name) => {
                    clearImportPanelState()
                    writeImportDraftId('')
                    onImportDraftIdChange?.('')
                    onSuccess?.(name)
                  }}
                  onProgressChange={onProgressChange}
                />
              </div>
            </div>
          </div>
          <div className="import-studio-preview-body">
            <OutlinePreviewWithAi
              outline={outline || EMPTY_OUTLINE}
              onOutlineChange={handleOutlineChange}
              onDraftIdChange={(id) => {
                if (!id) return
                setDraftId(id)
                onImportDraftIdChange?.(id)
              }}
              draftId={draftId}
              pipelineContext={pasteText}
              referenceMaterials={refs}
            />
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
        busy={busy}
      />
    </div>
  )
}
