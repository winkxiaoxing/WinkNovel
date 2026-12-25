import { useEffect, useRef, useState } from 'react'
import QuestionnaireForm, { clearQuestionnaireDraft } from '../QuestionnaireForm'
import OutlineEditablePreview from './OutlineEditablePreview'
import StagedOutlineProgress from './StagedOutlineProgress'
import { OUTLINE_GENERATION_STAGES, answersToContextText, runStagedOutlineStream } from './outlineStageUtils'
import {
  clearTemplateBuildState,
  readTemplateBuildState,
  saveTemplateBuildState,
} from './studioPersistUtils'
import { formatApiErrorMessage, getOutlineDraftOutlineLatest } from '../../api'

export default function TemplateBuildPanel({ onSuccess, onProgressChange }) {
  const [stage, setStage] = useState('form')
  const [answers, setAnswers] = useState(null)
  const [outline, setOutline] = useState(null)
  const [draftId, setDraftId] = useState('')
  const [hydrated, setHydrated] = useState(false)
  const [error, setError] = useState('')
  const persistTimerRef = useRef(null)
  const onProgressChangeRef = useRef(onProgressChange)
  const [stagedIndex, setStagedIndex] = useState(0)
  const [stageStatus, setStageStatus] = useState({})
  const [streamLog, setStreamLog] = useState([])
  const [streamMessage, setStreamMessage] = useState('')
  const [liveStream, setLiveStream] = useState(null)
  const [stepResults, setStepResults] = useState([])
  const [aborting, setAborting] = useState(false)
  const abortRef = useRef({ aborted: false, current: null })

  onProgressChangeRef.current = onProgressChange

  useEffect(() => {
    let cancelled = false
    const restore = async () => {
      const saved = readTemplateBuildState()
      if (!saved) {
        if (!cancelled) setHydrated(true)
        return
      }
      if (saved.answers) setAnswers(saved.answers)
      const id = String(saved.draftId || '').trim()
      if (id) setDraftId(id)
      let nextOutline = saved.outline || null
      if (!nextOutline && id) {
        try {
          const latest = await getOutlineDraftOutlineLatest(id)
          nextOutline = latest?.data?.outline || null
        } catch {
          // ignore
        }
      }
      if (saved.stage === 'confirm' && nextOutline) {
        setOutline(nextOutline)
        setStage('confirm')
        onProgressChangeRef.current?.({ label: '大纲预览', value: 100, meta: '已恢复上次生成的大纲预览' })
      }
      if (!cancelled) setHydrated(true)
    }
    restore()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!hydrated) return
    if (stage !== 'confirm' || !outline) return
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current)
    persistTimerRef.current = setTimeout(() => {
      persistTimerRef.current = null
      saveTemplateBuildState({ stage, answers, outline, draftId })
    }, 450)
    return () => {
      if (persistTimerRef.current) clearTimeout(persistTimerRef.current)
    }
  }, [hydrated, stage, answers, outline, draftId])

  const appendStreamLog = (line) => {
    if (!line) return
    setStreamLog((prev) => [...prev.slice(-40), line])
  }

  const handleAbort = () => {
    setAborting(true)
    abortRef.current.aborted = true
    abortRef.current.abort?.()
  }

  const handleSubmitAnswers = async (formAnswers) => {
    setAnswers(formAnswers)
    setStage('generating')
    setStagedIndex(0)
    setStageStatus({})
    setStreamLog([])
    setStepResults([])
    setLiveStream(null)
    setStreamMessage('根据问卷初始化分步生成…')
    setError('')
    setAborting(false)
    abortRef.current = { aborted: false, current: null }
    onProgressChange?.({ label: '大纲生成', value: 0, meta: '分步构建大纲结构…' })

    try {
      const contextText = answersToContextText(formAnswers)
      const result = await runStagedOutlineStream({
        taskLabel: '模板构建',
        contextText,
        abortRef: abortRef.current,
        onStageStart: (s, index) => {
          setStagedIndex(index)
          setStageStatus((prev) => ({ ...prev, [s.id]: 'running' }))
          setStreamMessage(`正在生成：${s.title}`)
          appendStreamLog(`▶ 开始 ${s.title}`)
        },
        onEvent: (s, event) => {
          if (event.type === 'thinking') appendStreamLog(`💭 ${s.title}：思考中…`)
          else if (event.type === 'stage_progress') {
            const fields = (event.fields_updated || []).join('、')
            if (fields) appendStreamLog(`✓ ${s.title}：已写入 ${fields}`)
          } else if (event.type === 'work') {
            const msg = event?.message?.message || ''
            const prefix = event.fallback ? '⚠' : '✓'
            if (msg) appendStreamLog(`${prefix} ${s.title}：${msg.slice(0, 80)}`)
            else if (event.fallback) appendStreamLog(`⚠ ${s.title}：解析未完全符合模板，已降级保存`)
          }
        },
        onStageDone: (s, event) => {
          setStageStatus((prev) => ({ ...prev, [s.id]: event?.fallback ? 'warn' : 'done' }))
        },
        onStreamUpdate: (u) => setLiveStream(u),
        onStepResult: (r) => {
          setStepResults((prev) => {
            const rest = prev.filter((x) => x.stageId !== r.stageId)
            return [...rest, r]
          })
        },
        onProgress: (p) => onProgressChange?.(p),
        onError: (e, s) => {
          if (e?.name === 'AbortError') return
          if (s) setStageStatus((prev) => ({ ...prev, [s.id]: 'error' }))
        },
      })

      setOutline(result.outline)
      setDraftId(result.draftId || '')
      setStage('confirm')
      saveTemplateBuildState({
        stage: 'confirm',
        answers: formAnswers,
        outline: result.outline,
        draftId: result.draftId,
      })
      onProgressChange?.({ label: '大纲预览', value: 100, meta: '分步生成完成，请确认后创建工作空间' })
    } catch (e) {
      if (e?.name === 'AbortError') {
        setError('已中断生成，可重新提交问卷或从当前步重试')
        setStage('generating')
      } else {
        setError(formatApiErrorMessage(e, '生成失败'))
        setStage('form')
        onProgressChange?.(null)
      }
    } finally {
      setAborting(false)
    }
  }

  const handleFooterSuccess = async (name) => {
    await clearQuestionnaireDraft()
    clearTemplateBuildState()
    onSuccess?.(name)
  }

  if (stage === 'generating') {
    return (
      <StagedOutlineProgress
        stages={OUTLINE_GENERATION_STAGES}
        currentIndex={stagedIndex}
        stageStatus={stageStatus}
        streamLog={streamLog}
        currentMessage={streamMessage}
        liveStream={liveStream}
        stepResults={stepResults}
        aborting={aborting}
        onAbort={handleAbort}
        onRetry={() => handleSubmitAnswers(answers)}
        title="AI 正在分步构建大纲"
      />
    )
  }

  if (stage === 'confirm') {
    return (
      <OutlineEditablePreview
        outline={outline}
        onOutlineChange={setOutline}
        onSuccess={handleFooterSuccess}
        onRegenerate={() => {
          setStage('form')
          setOutline(null)
          clearTemplateBuildState()
          onProgressChange?.(null)
        }}
        error={error}
        answers={answers}
        draftId={draftId}
        onProgressChange={onProgressChange}
        pipelineContext={answers ? answersToContextText(answers) : ''}
      />
    )
  }

  return (
    <QuestionnaireForm
      embedded
      onSubmit={handleSubmitAnswers}
      error={error}
      onProgressChange={onProgressChange}
    />
  )
}
