import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { extractStreamingMaintainMessage } from './outlineAgentStreamUtils'
import PlanDrawModal from '../workbench/PlanDrawModal'
import { normalizeBlockId, resolveMaintainBlockKey } from './outlineBlockRegistry'
import {
  SECTION_AI_PRESETS,
  SECTION_DRAW_PRESETS,
  SECTION_META,
  buildSectionAiHint,
  buildSectionMaintainPatch,
  buildSectionMergePatch,
  buildSectionPreviewFromPatch,
  extractSectionPatchFromStream,
  getDefaultManualForm,
  manualFormToPatch,
  tryExtractMaintainPatchFromStream,
} from './outlineSectionUtils'
import { OutlineSectionPreviewFromOutline } from './OutlineSectionStructuredPreview'
import {
  ExpandableSectionPreview,
  OutlineSectionPreviewExpandModal,
  PreviewExpandButton,
} from './OutlineSectionPreviewExpand'
import { executeOutlineMaintain } from './outlineDraftExecute'
import {
  formatApiErrorMessage,
  getGlobalAgentModels,
  getGatewayInfo,
  mergeOutlineDraftPatch,
  sseOutlineDraftDraw,
} from '../../api'
import { buildCatalogMaps } from '../../catalogUtils'
import {
  formatOutlineMaintainAgentStatus,
  getOutlineMaintainAgentReadiness,
} from '../../outlineMaintainAgent'
import { useAppNotice } from '../common/useAppNotice'

const TABS = [
  { id: 'manual', label: '手动填写', icon: '✎', hint: '像表单一样改字段', accent: 'edit' },
  { id: 'ai', label: 'AI 填写', icon: '✦', hint: '描述想怎么改', accent: 'ai' },
  { id: 'draw', label: '抽卡', icon: '◈', hint: '3 个方向选一', accent: 'draw' },
]

function PresetChips({ items, onPick, disabled }) {
  if (!items?.length) return null
  return (
    <div className="outline-sec-modal__chips">
      {items.map((p) => (
        <button key={p} type="button" className="outline-sec-modal__chip" onClick={() => onPick(p)} disabled={disabled}>
          {p}
        </button>
      ))}
    </div>
  )
}

function ManualSectionForm({ sectionKey, form, setForm, disabled }) {
  if (sectionKey === 'info') {
    return (
      <div className="outline-sec-modal__form-grid">
        {['书名', '类型', '主题', '总章节数'].map((k) => (
          <label key={k} className="outline-sec-modal__field">
            <span>{k}</span>
            <input value={form[k] || ''} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} disabled={disabled} />
          </label>
        ))}
      </div>
    )
  }
  if (sectionKey === 'skeleton') {
    return (
      <div className="outline-sec-modal__form-grid">
        <label className="outline-sec-modal__field">
          <span>结构模型</span>
          <select value={form.结构模型 || ''} onChange={(e) => setForm((f) => ({ ...f, 结构模型: e.target.value }))} disabled={disabled}>
            <option value="">请选择</option>
            <option value="总分总连花式">总分总连花式</option>
            <option value="递进阶梯拼图式">递进阶梯拼图式</option>
            <option value="并列无线式">并列无线式</option>
          </select>
        </label>
        <label className="outline-sec-modal__field outline-sec-modal__field--wide">
          <span>读者欲望入口</span>
          <input value={form.读者欲望入口 || ''} onChange={(e) => setForm((f) => ({ ...f, 读者欲望入口: e.target.value }))} disabled={disabled} placeholder="如：逆袭、复仇、探案" />
        </label>
        <label className="outline-sec-modal__field outline-sec-modal__field--wide">
          <span>选型依据</span>
          <textarea rows={2} value={form.选型依据 || ''} onChange={(e) => setForm((f) => ({ ...f, 选型依据: e.target.value }))} disabled={disabled} />
        </label>
      </div>
    )
  }
  if (sectionKey === 'story' || sectionKey === 'ending') {
    return (
      <label className="outline-sec-modal__field outline-sec-modal__field--wide">
        <span>{sectionKey === 'story' ? '全书故事' : '完美结局画面'}</span>
        <textarea rows={8} value={form.text || ''} onChange={(e) => setForm({ text: e.target.value })} disabled={disabled} />
      </label>
    )
  }
  if (sectionKey === 'world') {
    return (
      <div className="outline-sec-modal__form-grid">
        {['世界运行规则', '核心矛盾来源', '硬限制与代价', '认知层级'].map((k) => (
          <label key={k} className="outline-sec-modal__field outline-sec-modal__field--wide">
            <span>{k}</span>
            <textarea rows={2} value={form[k] || ''} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} disabled={disabled} />
          </label>
        ))}
      </div>
    )
  }
  if (sectionKey === 'cheat') {
    return (
      <div className="outline-sec-modal__form-grid">
        {['名称', '作用', '使用限制'].map((k) => (
          <label key={k} className="outline-sec-modal__field outline-sec-modal__field--wide">
            <span>{k}</span>
            <textarea rows={k === '名称' ? 1 : 2} value={form[k] || ''} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} disabled={disabled} />
          </label>
        ))}
      </div>
    )
  }
  if (sectionKey === 'basic' || sectionKey === 'characters' || sectionKey === 'volumes' || sectionKey === 'power') {
    return (
      <p className="outline-sec-modal__tip">
        此块包含多个子字段，建议在预览区<strong>双击字段</strong>精细编辑；或使用 AI 填写 / 抽卡维护整块。
      </p>
    )
  }
  return (
    <p className="outline-sec-modal__tip">
      此区块结构较复杂，建议在预览区<strong>双击字段</strong>直接编辑；或使用 AI 填写 / 抽卡。
    </p>
  )
}

function AiLiveStreamPanel({ thinking, streamText, running, statusText }) {
  const thinkingRef = useRef(null)
  const rawRef = useRef(null)
  const liveMsg = useMemo(() => extractStreamingMaintainMessage(streamText), [streamText])

  useEffect(() => {
    if (!running) return
    ;[thinkingRef, rawRef].forEach((ref) => {
      if (ref.current) ref.current.scrollTop = ref.current.scrollHeight
    })
  }, [thinking, streamText, running])

  if (!running && !thinking && !streamText) return null

  return (
    <div className={`outline-sec-modal__live${running ? ' is-running' : ''}`}>
      <div className="outline-sec-modal__live-head">
        <span>{statusText || (running ? 'AI 正在维护本区块…' : 'AI 输出记录')}</span>
        {running ? <span className="outline-sec-modal__badge">实时</span> : null}
      </div>
      {thinking ? (
        <section className="outline-sec-modal__live-block">
          <div className="outline-sec-modal__live-label">思考过程</div>
          <pre ref={thinkingRef} className="outline-sec-modal__live-scroll">{thinking}</pre>
        </section>
      ) : null}
      {streamText ? (
        <section className="outline-sec-modal__live-block">
          <div className="outline-sec-modal__live-label">AI 原始输出</div>
          <pre ref={rawRef} className="outline-sec-modal__live-scroll outline-sec-modal__live-scroll--mono">{streamText}</pre>
        </section>
      ) : null}
      {liveMsg ? (
        <section className="outline-sec-modal__live-block">
          <div className="outline-sec-modal__live-label">AI 说明）</div>
          <p className="outline-sec-modal__live-msg">{liveMsg}</p>
        </section>
      ) : null}
    </div>
  )
}

function DrawCardSkeleton({ index }) {
  return (
    <div className="outline-sec-modal__card outline-sec-modal__card--skeleton" aria-hidden>
      <div className="outline-sec-modal__card-head">
        <strong>方向 {index + 1}</strong>
        <span>生成中…</span>
      </div>
      <div className="outline-sec-modal__card-skeleton-body">
        <span className="outline-sec-modal__card-skeleton-line" />
        <span className="outline-sec-modal__card-skeleton-line" />
        <span className="outline-sec-modal__card-skeleton-line outline-sec-modal__card-skeleton-line--short" />
      </div>
    </div>
  )
}

function DrawCardsGrid({
  cards,
  busy,
  pickedId,
  onPick,
  outline,
  maintainBlockKey,
  userHint = '',
}) {
  const [expandedPreview, setExpandedPreview] = useState(null)
  const slots = useMemo(() => {
    if (cards.length > 0) {
      const filled = cards.slice(0, 3).map((c) => ({ kind: 'card', card: c }))
      while (filled.length < 3) filled.push({ kind: 'placeholder' })
      return filled
    }
    if (busy) return [0, 1, 2].map((i) => ({ kind: 'skeleton', index: i }))
    return []
  }, [cards, busy])

  if (!slots.length) return null

  return (
    <div className="outline-sec-modal__cards">
      {slots.map((slot, idx) => {
        if (slot.kind === 'skeleton') {
          return <DrawCardSkeleton key={`sk-${slot.index}`} index={slot.index} />
        }
        if (slot.kind === 'placeholder') {
          return (
            <div key={`ph-${idx}`} className="outline-sec-modal__card outline-sec-modal__card--placeholder" aria-hidden>
              <div className="outline-sec-modal__card-head">
                <strong>—</strong>
                <span>暂无</span>
              </div>
              <p className="outline-sec-modal__card-summary">本次未解析出更多方向，可重新抽卡。</p>
            </div>
          )
        }
        const c = slot.card
        const cardScoped = buildSectionMaintainPatch(c.patch, maintainBlockKey, { userHint })
        const previewOutline = buildSectionPreviewFromPatch(outline, cardScoped, maintainBlockKey, { userHint })
        return (
          <div
            key={c.id || idx}
            role="button"
            tabIndex={0}
            className={`outline-sec-modal__card${pickedId === c.id ? ' is-picked' : ''}`}
            onClick={() => onPick(c.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onPick(c.id)
              }
            }}
          >
            <div className="outline-sec-modal__card-head">
              <strong>{c.title}</strong>
              <span>{pickedId === c.id ? '已选' : '点击选择'}</span>
            </div>
            <p className="outline-sec-modal__card-summary">{c.summary}</p>
            {previewOutline ? (
              <div className="outline-sec-modal__card-preview">
                <div className="outline-sec-preview-wrap__head outline-sec-preview-wrap__head--card">
                  <strong className="outline-sec-preview-wrap__head-mini">方向预览</strong>
                  <PreviewExpandButton
                    onClick={(e) => {
                      e.stopPropagation()
                      setExpandedPreview({ outline: previewOutline, title: c.title || '方向预览' })
                    }}
                  />
                </div>
                <OutlineSectionPreviewFromOutline
                  outline={previewOutline}
                  sectionKey={maintainBlockKey}
                  title=""
                  tag=""
                />
              </div>
            ) : (
              <p className="outline-sec-modal__card-summary outline-sec-modal__card-summary--muted">暂无预览</p>
            )}
          </div>
        )
      })}
      <OutlineSectionPreviewExpandModal
        open={Boolean(expandedPreview)}
        onClose={() => setExpandedPreview(null)}
        title={expandedPreview?.title || '方向预览'}
        outline={expandedPreview?.outline}
        sectionKey={maintainBlockKey}
      />
    </div>
  )
}

function AiResultPreview({
  sectionKey,
  baseOutline,
  streamText,
  running,
  previewOutline,
  summary,
  awaitingConfirm,
  userHint = '',
}) {
  const [expanded, setExpanded] = useState(false)
  const streamPatch = useMemo(
    () => extractSectionPatchFromStream(streamText, sectionKey, { userHint, aiSummary: summary }),
    [streamText, sectionKey, userHint, summary],
  )
  const mergedStreamPreview = useMemo(
    () => (streamPatch ? buildSectionPreviewFromPatch(baseOutline, streamPatch, sectionKey) : null),
    [baseOutline, streamPatch, sectionKey],
  )
  const sectionPatch = previewOutline || mergedStreamPreview

  if (!running && !sectionPatch && !summary && !awaitingConfirm) {
    return (
      <div className="outline-sec-modal__result outline-sec-modal__result--idle">
        <span aria-hidden>◇</span>
        <p>填写要求后点「开始 AI 填写」，结构化预览将显示在此处</p>
      </div>
    )
  }

  return (
    <div className={`outline-sec-modal__result${running ? ' is-running' : ''}`}>
      <div className="outline-sec-modal__result-head">
        <span>本区块预览（写回前确认）</span>
        <div className="outline-sec-modal__result-head-actions">
          {running && <span className="outline-sec-modal__badge">解析中</span>}
          {awaitingConfirm && sectionPatch && <span className="outline-sec-modal__badge is-done">待确认</span>}
          {!running && !awaitingConfirm && sectionPatch && <span className="outline-sec-modal__badge is-done">本区块</span>}
          {sectionPatch ? (
            <PreviewExpandButton onClick={() => setExpanded(true)} label="放大预览" />
          ) : null}
        </div>
      </div>
      {summary && !running ? (
        <p className="outline-sec-modal__summary">{summary}</p>
      ) : null}
      {sectionPatch ? (
        <div className="outline-sec-modal__result-preview">
          <OutlineSectionPreviewFromOutline
            outline={sectionPatch}
            sectionKey={sectionKey}
            title=""
            tag=""
          />
        </div>
      ) : (
        <p className="outline-sec-modal__waiting">{running ? '正在解析本区块结构…' : '未能解析本区块结果，请重试'}</p>
      )}
      <OutlineSectionPreviewExpandModal
        open={expanded}
        onClose={() => setExpanded(false)}
        title="本区块预览（写回前确认）"
        outline={sectionPatch}
        sectionKey={sectionKey}
      />
    </div>
  )
}

export default function OutlineSectionAiModal({
  open,
  onClose,
  sectionKey = 'basic',
  draftId,
  outline,
  onOutlineChange,
  novelName = '',
  contextSummary = '',
  referenceMaterials = [],
  pipelineContext = '',
}) {
  const [tab, setTab] = useState('ai')
  const [userHint, setUserHint] = useState('')
  const [manualForm, setManualForm] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useAppNotice(error, {
    id: 'outline-section-ai-error',
    title: '区块操作未完成',
  })
  const [statusText, setStatusText] = useState('')
  const [aiThinking, setAiThinking] = useState('')
  const [_aiStream, setAiStream] = useState('')
  const [aiSummary, setAiSummary] = useState('')
  const [pendingMergePatch, setPendingMergePatch] = useState(null)
  const [pendingPreview, setPendingPreview] = useState(null)
  const [cards, setCards] = useState([])
  const [pickedId, setPickedId] = useState('')
  const stopRef = useRef(null)
  const aiStreamRef = useRef('')
  const [aiStreamDisplay, setAiStreamDisplay] = useState('')
  const [agentStatusText, setAgentStatusText] = useState('')
  const [parseWarning, setParseWarning] = useState('')

  const appendAiStream = useCallback((delta = '') => {
    if (!delta) return
    aiStreamRef.current += delta
    setAiStreamDisplay(aiStreamRef.current)
  }, [])

  const maintainBlockKey = useMemo(() => resolveMaintainBlockKey(sectionKey), [sectionKey])
  const meta = SECTION_META[maintainBlockKey] || { label: maintainBlockKey, icon: '✦' }
  const blockId = normalizeBlockId(maintainBlockKey)
  const stageId = blockId
  const maintainSection = useMemo(() => {
    const key = String(sectionKey || '').trim()
    const subSections = new Set(['info', 'skeleton', 'story', 'ending', 'world', 'romance'])
    return subSections.has(key) ? key : blockId
  }, [sectionKey, blockId])
  const aiPresets = SECTION_AI_PRESETS[maintainBlockKey] || []
  const drawPresets = SECTION_DRAW_PRESETS[maintainBlockKey] || []
  const activeTab = TABS.find((t) => t.id === tab) || TABS[1]

  useEffect(() => {
    if (!open) return
    setTab('ai')
    setUserHint('')
    setError('')
    setStatusText('')
    setAiThinking('')
    setAiStream('')
    setAiStreamDisplay('')
    aiStreamRef.current = ''
    setAiSummary('')
    setPendingMergePatch(null)
    setPendingPreview(null)
    setCards([])
    setPickedId('')
    setManualForm(getDefaultManualForm(maintainBlockKey, outline))
    setParseWarning('')
    setAgentStatusText('')
  }, [open, maintainBlockKey, outline])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    ;(async () => {
      try {
        const [gRes, gatewayRes] = await Promise.all([getGlobalAgentModels(), getGatewayInfo()])
        if (cancelled) return
        const globalMap = gRes?.data?.agent_models || {}
        const { ids, byId } = buildCatalogMaps(gatewayRes?.data || {})
        const labelById = Object.fromEntries(Object.values(byId).map((o) => [o.id, o.label || o.id]))
        const readiness = getOutlineMaintainAgentReadiness(globalMap, ids)
        setAgentStatusText(formatOutlineMaintainAgentStatus(readiness, labelById))
      } catch {
        if (!cancelled) setAgentStatusText('无法加载全局 Agent 配置')
      }
    })()
    return () => { cancelled = true }
  }, [open])

  useEffect(() => () => {
    try { stopRef.current?.() } catch { /* noop */ }
  }, [])

  const applyPatch = async (patch) => {
    if (!draftId || !patch || typeof patch !== 'object') return
    setBusy(true)
    setError('')
    setStatusText('正在写入大纲…')
    try {
      const res = await mergeOutlineDraftPatch(draftId, {
        patch,
        source: 'section_modal',
        message: `section_${maintainBlockKey}`,
      })
      const merged = res?.data?.outline
      if (merged && typeof merged === 'object') {
        onOutlineChange?.(merged, { skipMerge: true, source: 'section_modal' })
      } else {
        onOutlineChange?.(null, { skipMerge: true, refreshDraftId: draftId, source: 'section_modal' })
      }
      onClose?.()
    } catch (e) {
      setError(formatApiErrorMessage(e, '写入失败'))
    } finally {
      setBusy(false)
      setStatusText('')
    }
  }

  const resolveAiWorkResult = (event, streamText) => {
    const rawPatch = event?.patch || event?.message?.outline
    const maintainOpts = {
      userHint,
      aiSummary: String(event?.message?.message || '').trim(),
    }
    let scopedPatch = null
    if (rawPatch && typeof rawPatch === 'object') {
      scopedPatch = buildSectionMaintainPatch(rawPatch, maintainBlockKey, maintainOpts)
    } else {
      scopedPatch = tryExtractMaintainPatchFromStream(streamText, maintainBlockKey, maintainOpts)
    }
    const preview = buildSectionPreviewFromPatch(outline, scopedPatch, maintainBlockKey, maintainOpts)
    const mergePatch = buildSectionMergePatch(outline, scopedPatch, maintainBlockKey, maintainOpts)
    return {
      summary: maintainOpts.aiSummary,
      mergePatch: mergePatch || scopedPatch,
      preview,
    }
  }

  const pickAiPreset = useCallback((preset) => {
    const text = String(preset || '').trim()
    if (!text) return
    setUserHint((prev) => {
      const p = String(prev || '').trim()
      return p ? `${p}\n${text}` : text
    })
  }, [])

  const discardAiPreview = () => {
    setPendingMergePatch(null)
    setPendingPreview(null)
    setAiSummary('')
    setAiStream('')
    setAiThinking('')
    setStatusText('')
  }

  const confirmAiPatch = () => {
    if (!pendingMergePatch) return
    applyPatch(pendingMergePatch)
  }

  const runAiGenerate = (preset = '') => {
    if (!draftId || busy) return
    const hint = buildSectionAiHint(maintainBlockKey, userHint, preset)
    setBusy(true)
    setError('')
    setParseWarning('')
    setStatusText('AI 正在优化本区块…')
    setAiThinking('')
    setAiStream('')
    setAiStreamDisplay('')
    aiStreamRef.current = ''
    setAiSummary('')
    setPendingMergePatch(null)
    setPendingPreview(null)
    try { stopRef.current?.() } catch { /* noop */ }

    stopRef.current = executeOutlineMaintain({
      draftId,
      systemAction: {
        params: {
          stage: stageId,
          section: maintainSection,
          user_hint: hint,
          mode: 'maintain',
          pipeline_mode: 'section_maintain',
        },
      },
      contextSummary,
      referenceMaterials,
      pipelineContext,
      novelName,
      onEvent: async (event) => {
        if (event.type === 'thinking') {
          setStatusText(String(event.message || '思考中…'))
          setAiThinking(String(event.message || ''))
        } else if (event.type === 'thinking_delta') {
          setAiThinking((p) => p + (event.delta || ''))
        } else if (event.type === 'delta') {
          appendAiStream(event.delta || '')
          setAiStream(aiStreamRef.current)
        } else if (event.type === 'chating') {
          const summary = String(event?.message?.message || '').trim()
          setAiSummary(summary || 'AI 已回复')
          setPendingMergePatch(null)
          setPendingPreview(null)
          setBusy(false)
          setStatusText('本轮为答疑，未生成可写回内容')
        } else if (event.type === 'work') {
          const { summary, mergePatch, preview } = resolveAiWorkResult(event, aiStreamRef.current)
          const fallbackReason = String(event?.fallback_reason || '').trim()
          setParseWarning(event?.fallback ? (fallbackReason || 'AI 输出格式不完全符合模板，已尽力恢复') : '')
          setAiSummary(summary)
          setPendingMergePatch(mergePatch)
          setPendingPreview(preview)
          setBusy(false)
          if (preview) {
            setStatusText(event?.fallback ? '已恢复部分内容，请核对后确认写回' : '生成完成，请确认是否写回本区块')
          } else {
            setStatusText('未能解析本区块结果，请重试或改用更明确的描述')
          }
        } else if (event.type === 'error') {
          setError(event.message || '生成失败')
          setBusy(false)
          setStatusText('')
        }
      },
      onError: (e) => {
        if (e?.name !== 'AbortError') setError(e?.message || '生成失败')
        setBusy(false)
        setStatusText('')
      },
    })
  }

  const runDraw = (preset = '') => {
    if (!draftId || busy) return
    const hint = buildSectionAiHint(maintainBlockKey, userHint, preset)
    setBusy(true)
    setError('')
    setParseWarning('')
    setStatusText('正在抽取 3 个方向…')
    aiStreamRef.current = ''
    setAiStream('')
    setAiStreamDisplay('')
    setCards([])
    setPickedId('')
    try { stopRef.current?.() } catch { /* noop */ }

    stopRef.current = sseOutlineDraftDraw(
      {
        draft_id: draftId,
        stage: stageId,
        section: maintainSection,
        user_hint: hint,
        context_summary: contextSummary,
        reference_materials: referenceMaterials,
        pipeline_context: pipelineContext,
        novel_name: novelName,
      },
      (event) => {
        if (event.type === 'thinking') setStatusText(String(event.message || '抽卡中…'))
        else if (event.type === 'delta') {
          appendAiStream(event.delta || '')
        }
        else if (event.type === 'cards') {
          const list = Array.isArray(event.cards) ? event.cards : []
          setCards(list)
          setParseWarning(String(event.warning || '').trim())
          setBusy(false)
          setStatusText(list.length < 3
            ? `请选择一个方向（解析到 ${list.length} 个）`
            : '请选择一个方向')
        } else if (event.type === 'error') {
          setError(event.message || '抽卡失败')
          setBusy(false)
          setStatusText('')
        }
      },
      (e) => {
        if (e?.name !== 'AbortError') setError(e?.message || '抽卡失败')
        setBusy(false)
        setStatusText('')
      },
    )
  }

  const applyManual = () => {
    const patch = manualFormToPatch(maintainBlockKey, manualForm)
    if (!patch || !Object.keys(patch).length) {
      setError('当前区块请使用预览区双击编辑，或换 AI / 抽卡')
      return
    }
    applyPatch(patch)
  }

  const applyPickedCard = () => {
    const card = cards.find((c) => c.id === pickedId)
    if (!card?.patch) {
      setError('请先选择一个方向')
      return
    }
    const scoped = buildSectionMaintainPatch(card.patch, maintainBlockKey, { userHint })
    const mergePatch = buildSectionMergePatch(outline, scoped, maintainBlockKey, { userHint })
    if (!mergePatch || !Object.keys(mergePatch).length) {
      setError('选中方向未包含本块可写回内容')
      return
    }
    applyPatch(mergePatch)
  }

  if (!open) return null

  return (
    <PlanDrawModal
      open={open}
      title={`${meta.icon || '✦'} ${meta.label}`}
      subtitle=""
      onClose={onClose}
    >
      <div className="outline-sec-modal">
        <nav className="outline-sec-modal__tabs" role="tablist" aria-label="填写方式">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`outline-sec-modal__tab outline-sec-modal__tab--${t.accent}${tab === t.id ? ' is-active' : ''}`}
              onClick={() => setTab(t.id)}
              disabled={busy}
            >
              <span className="outline-sec-modal__tab-icon">{t.icon}</span>
              <span className="outline-sec-modal__tab-label">{t.label}</span>
              <span className="outline-sec-modal__tab-hint">{t.hint}</span>
            </button>
          ))}
        </nav>

        <p className="outline-sec-modal__guide">
          {activeTab.id === 'manual' && '① 修改字段 → ② 保存本区块'}
          {activeTab.id === 'ai' && '① 点快捷方向填入输入框 → ② 开始 AI 填写 → ③ 确认写回'}
          {activeTab.id === 'draw' && '① 抽 3 个方向 → ② 选一张 → ③ 写回本区块'}
        </p>

        <div className="outline-sec-modal__content">
          <ExpandableSectionPreview
            outline={outline}
            sectionKey={maintainBlockKey}
            title="当前内容"
            tag="只读预览"
            expandTitle={`${meta.label} · 当前内容`}
          />

          {(busy || statusText) && (
            <div className={`outline-sec-modal__status${busy ? ' is-busy' : ''}`}>
              {busy && <span className="outline-sec-modal__spinner" aria-hidden />}
              <span>{statusText || (busy ? 'AI 工作中…' : '')}</span>
            </div>
          )}

          {agentStatusText && (
            <p className="outline-sec-modal__agent-hint">{agentStatusText}</p>
          )}

          {parseWarning && (
            <div className="outline-sec-modal__warn-banner">{parseWarning}</div>
          )}

          {tab === 'manual' && (
            <div className="outline-sec-modal__pane">
              <ManualSectionForm sectionKey={maintainBlockKey} form={manualForm} setForm={setManualForm} disabled={busy} />
              <div className="outline-sec-modal__actions">
                <button type="button" className="btn-primary" onClick={applyManual} disabled={busy}>
                  保存本区块
                </button>
              </div>
            </div>
          )}

          {tab === 'ai' && (
            <div className="outline-sec-modal__pane">
              <div className="outline-sec-modal__section">
                <p className="outline-sec-modal__section-title">快捷方向（点击填入下方输入框）</p>
                <PresetChips items={aiPresets} onPick={pickAiPreset} disabled={false} />
              </div>
              <label className="outline-sec-modal__field outline-sec-modal__field--wide">
                <span>填写要求</span>
                <textarea
                  rows={3}
                  placeholder={`例如：把书名改成《新书名》；或让「${meta.label}」更偏热血…`}
                  value={userHint}
                  onChange={(e) => setUserHint(e.target.value)}
                />
              </label>
              <AiLiveStreamPanel
                thinking={aiThinking}
                streamText={aiStreamDisplay}
                running={busy}
                statusText={statusText}
              />
              <AiResultPreview
                sectionKey={maintainBlockKey}
                baseOutline={outline}
                streamText={aiStreamDisplay}
                running={busy}
                previewOutline={pendingPreview}
                summary={aiSummary}
                awaitingConfirm={Boolean(pendingMergePatch)}
                userHint={userHint}
              />
              <div className="outline-sec-modal__actions">
                {pendingMergePatch ? (
                  <>
                    <button type="button" className="btn-primary" onClick={confirmAiPatch} disabled={busy}>
                      确认写回本区块
                    </button>
                    <button type="button" className="btn-ghost" onClick={discardAiPreview} disabled={busy}>
                      放弃本次结果
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn-primary" onClick={() => runAiGenerate()} disabled={busy}>
                    {busy ? '填写中…' : '开始 AI 填写'}
                  </button>
                )}
              </div>
            </div>
          )}

          {tab === 'draw' && (
            <div className="outline-sec-modal__pane">
              <div className="outline-sec-modal__section">
                <p className="outline-sec-modal__section-title">预设风格（点一下直接抽卡）</p>
                <PresetChips items={drawPresets} onPick={(p) => runDraw(p)} disabled={busy} />
              </div>
              <label className="outline-sec-modal__field outline-sec-modal__field--wide">
                <span>额外约束（可选）</span>
                <textarea
                  rows={2}
                  placeholder="例如：不要系统流、要偏现实向…"
                  value={userHint}
                  onChange={(e) => setUserHint(e.target.value)}
                  disabled={busy}
                />
              </label>
              <div className="outline-sec-modal__actions outline-sec-modal__actions--inline">
                <button type="button" className="btn-ghost" onClick={() => runDraw()} disabled={busy}>
                  {busy ? '抽卡中…' : '抽取 3 个方向'}
                </button>
              </div>
              <AiLiveStreamPanel
                thinking=""
                streamText={aiStreamDisplay}
                running={busy}
                statusText={statusText}
              />
              <DrawCardsGrid
                cards={cards}
                busy={busy}
                pickedId={pickedId}
                onPick={setPickedId}
                outline={outline}
                maintainBlockKey={maintainBlockKey}
                userHint={userHint}
              />
              {cards.length > 0 && (
                <div className="outline-sec-modal__actions">
                  <button type="button" className="btn-primary" onClick={applyPickedCard} disabled={busy || !pickedId}>
                    采用选中方向
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </PlanDrawModal>
  )
}
