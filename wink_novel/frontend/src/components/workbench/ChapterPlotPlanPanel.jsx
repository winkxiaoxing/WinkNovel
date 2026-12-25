import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  formatApiErrorMessage,
  patchChapterPlanField,
  sseDrawChapterPlanCards,
  sseGenerateSingleChapterPlan,
} from '../../api'
import { extractStreamingPlanDisplay } from '../../streamDisplayUtils'
import { getChapterPlotPlanCard } from '../../novelStructureNav'
import PlanFieldsForm from './PlanFieldsForm'
import PlotCardPicker from './PlotCardPicker'
import {
  PLAN_FIELDS,
  EMPTY_PLAN_DRAFT,
  draftFromCard,
  draftFromDrawOption,
  mergePlanDraftWithExisting,
  countFilledFields,
} from './planFieldConfig'

const MODES = [
  { key: 'edit', label: '手写编辑', icon: '✎', desc: '自己逐字段填写', accent: 'edit' },
  { key: 'generate', label: 'AI 填写', icon: '✦', desc: 'AI 自动生成规划', accent: 'ai' },
  { key: 'draw', label: '剧情抽卡', icon: '◈', desc: '3 个方向任选', accent: 'draw' },
]

function AiStreamPanel({ running, thinking, streamText, collapsed, emptyHint }) {
  const bodyRef = useRef(null)

  useEffect(() => {
    const el = bodyRef.current
    if (el && running) el.scrollTop = el.scrollHeight
  }, [streamText, running])

  if (!running && !streamText && !thinking) {
    return (
      <div className="plot-panel__stream plot-panel__stream--idle">
        <span className="plot-panel__stream-idle-icon" aria-hidden>◇</span>
        <p>{emptyHint}</p>
      </div>
    )
  }

  if (collapsed && streamText) {
    return (
      <details className="plot-panel__stream-collapse">
        <summary>查看 AI 原始输出</summary>
        <pre className="plot-panel__stream-body">{streamText}</pre>
      </details>
    )
  }

  return (
    <div className={`plot-panel__stream${running ? ' is-running' : ' is-done'}`}>
      <div className="plot-panel__stream-head">
        <span className="plot-panel__stream-label">生成过程</span>
        {running && <span className="plot-panel__stream-badge">生成中</span>}
        {!running && streamText && <span className="plot-panel__stream-badge plot-panel__stream-badge--done">完成</span>}
      </div>
      {thinking && <p className="plot-panel__stream-thinking">{thinking}</p>}
      <pre ref={bodyRef} className="plot-panel__stream-body">{streamText || '…'}</pre>
    </div>
  )
}

export default function ChapterPlotPlanPanel({
  open,
  onClose,
  novelName,
  chapterNum,
  volKey,
  blockIndex,
  blockOutlines,
  isWritten = false,
  onPlotUpdated,
  onGoToPlotPlan,
}) {
  const [draft, setDraft] = useState(EMPTY_PLAN_DRAFT)
  const [aiPreview, setAiPreview] = useState(null)
  const [drawPreview, setDrawPreview] = useState(null)
  const [pickedCardId, setPickedCardId] = useState(null)
  const [pickedCardTitle, setPickedCardTitle] = useState('')
  const [extraNote, setExtraNote] = useState('')
  const [tab, setTab] = useState('edit')
  const [generating, setGenerating] = useState(false)
  const [drawing, setDrawing] = useState(false)
  const [cards, setCards] = useState([])
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [aiStreamText, setAiStreamText] = useState('')
  const [aiThinking, setAiThinking] = useState('')
  const stopRef = useRef(null)

  const loadFromOutlines = useCallback(() => {
    if (!chapterNum) return
    const card = getChapterPlotPlanCard(blockOutlines, chapterNum) || {}
    setDraft(draftFromCard(card))
  }, [blockOutlines, chapterNum])

  useEffect(() => {
    if (open) {
      loadFromOutlines()
      setMsg('')
      setErr('')
      setExtraNote('')
      setCards([])
      setAiPreview(null)
      setDrawPreview(null)
      setPickedCardId(null)
      setPickedCardTitle('')
      setAiStreamText('')
      setAiThinking('')
      setTab('edit')
    }
    return () => {
      try { stopRef.current?.() } catch { /* noop */ }
      stopRef.current = null
    }
  }, [open, loadFromOutlines])

  const hasPlan = useMemo(() => Boolean((draft.本章剧情 || '').trim()), [draft])
  const filledCount = useMemo(() => countFilledFields(draft), [draft])
  const aiFilledCount = useMemo(
    () => (aiPreview ? countFilledFields(aiPreview) : 0),
    [aiPreview],
  )
  const drawFilledCount = useMemo(
    () => (drawPreview ? countFilledFields(drawPreview) : 0),
    [drawPreview],
  )
  const aiBusy = generating || drawing

  const resetStream = () => {
    setAiStreamText('')
    setAiThinking('')
  }

  const persist = async (nextDraft) => {
    if (!novelName || !volKey || chapterNum == null || blockIndex == null) {
      setErr('缺少卷/块上下文，无法保存')
      return false
    }
    setSaving(true)
    setErr('')
    setMsg('')
    try {
      await patchChapterPlanField(novelName, {
        vol_key: volKey,
        block_index: blockIndex,
        scope: 'chapter',
        chapter_num: chapterNum,
        value: String(nextDraft.本章剧情 || '').trim(),
      })
      for (const f of PLAN_FIELDS) {
        if (f.key === '本章剧情') continue
        const v = String(nextDraft[f.key] || '').trim()
        if (!v) continue
        await patchChapterPlanField(novelName, {
          vol_key: volKey,
          block_index: blockIndex,
          scope: 'chapter',
          chapter_num: chapterNum,
          field: f.key,
          value: v,
        }).catch(() => null)
      }
      setDraft({ ...nextDraft })
      setMsg('已保存到本章规划卡')
      await onPlotUpdated?.()
      return true
    } catch (e) {
      setErr(formatApiErrorMessage(e, '保存失败'))
      return false
    } finally {
      setSaving(false)
    }
  }

  const handleSaveActive = async () => {
    if (tab === 'generate' && aiPreview) {
      const ok = await persist(aiPreview)
      if (ok) setAiPreview({ ...aiPreview })
      return
    }
    if (tab === 'draw' && drawPreview) {
      const ok = await persist(drawPreview)
      if (ok) {
        setDrawPreview(null)
        setPickedCardId(null)
      }
      return
    }
    await persist(draft)
  }

  const handleGenerate = () => {
    if (!novelName || chapterNum == null || generating) return
    setGenerating(true)
    setErr('')
    setMsg('')
    setAiPreview(null)
    resetStream()
    try { stopRef.current?.() } catch { /* noop */ }

    let raw = ''
    let display = ''
    stopRef.current = sseGenerateSingleChapterPlan(
      novelName,
      {
        vol_key: volKey,
        block_index: blockIndex,
        chapter_num: chapterNum,
        user_hint: extraNote,
        base_plan: draft,
      },
      (evt) => {
        const t = String(evt?.type || '')
        if (t === 'thinking') {
          setAiThinking(String(evt.message || 'AI 正在生成…'))
        } else if (t === 'display_delta') {
          display += String(evt.delta || '')
          setAiStreamText(display)
        } else if (t === 'delta') {
          raw += String(evt.delta || '')
          if (!display) {
            setAiStreamText(extractStreamingPlanDisplay(raw) || raw)
          }
        } else if (t === 'done') {
          setAiPreview(mergePlanDraftWithExisting(draftFromCard(evt.chapter_card || {}), draft))
          setMsg('AI 填写完成，请在下方检查并修改，满意后点「保存」')
          setGenerating(false)
          stopRef.current = null
        } else if (t === 'error') {
          setErr(String(evt.message || '生成失败'))
          setGenerating(false)
          stopRef.current = null
        }
      },
      (e) => {
        setErr(e?.message || '生成失败')
        setGenerating(false)
        stopRef.current = null
      },
    )
  }

  const handleDrawCards = () => {
    if (!novelName || chapterNum == null || drawing) return
    setDrawing(true)
    setErr('')
    setMsg('')
    setCards([])
    setDrawPreview(null)
    setPickedCardId(null)
    setPickedCardTitle('')
    resetStream()
    try { stopRef.current?.() } catch { /* noop */ }

    let raw = ''
    stopRef.current = sseDrawChapterPlanCards(
      novelName,
      {
        vol_key: volKey,
        block_index: blockIndex,
        chapter_num: chapterNum,
        user_hint: extraNote,
        base_plan: draft,
      },
      (evt) => {
        const t = String(evt?.type || '')
        if (t === 'thinking') {
          setAiThinking(String(evt.message || 'AI 正在抽卡…'))
        } else if (t === 'delta') {
          raw += String(evt.delta || '')
          setAiStreamText(raw)
        } else if (t === 'done') {
          setCards(evt.options || [])
          setMsg('请选择一个方向，在下方编辑后保存')
          setDrawing(false)
          stopRef.current = null
        } else if (t === 'error') {
          setErr(String(evt.message || '抽卡失败'))
          setDrawing(false)
          stopRef.current = null
        }
      },
      (e) => {
        setErr(e?.message || '抽卡失败')
        setDrawing(false)
        stopRef.current = null
      },
    )
  }

  const handlePickCard = (opt) => {
    setDrawPreview(mergePlanDraftWithExisting(draftFromDrawOption(opt), draft))
    setPickedCardId(opt?.id || null)
    setPickedCardTitle(String(opt?.title || '').trim())
    setMsg(`已选用「${opt?.title || '方案'}」，可在下方继续编辑`)
  }

  const switchTab = (key) => {
    if (tab !== key) {
      resetStream()
      try { stopRef.current?.() } catch { /* noop */ }
      stopRef.current = null
      setGenerating(false)
      setDrawing(false)
    }
    setTab(key)
  }

  if (!open) return null

  const activeMode = MODES.find((m) => m.key === tab) || MODES[0]
  const activeSaveDraft = tab === 'generate' ? aiPreview : tab === 'draw' ? drawPreview : draft
  const canSave = Boolean(String(activeSaveDraft?.本章剧情 || '').trim())

  return (
    <div className="plot-panel-overlay" role="presentation" onClick={onClose}>
      <div
        className="plot-panel plot-panel--lg plot-panel--pro plot-panel--tabbed"
        role="dialog"
        aria-labelledby="chapter-plot-panel-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="plot-panel__accent-bar" aria-hidden />

        <header className="plot-panel__head plot-panel__head--pro">
          <div className="plot-panel__head-main">
            <div className="plot-panel__head-row">
              <span className="plot-panel__eyebrow">章节剧情规划</span>
              <span className={`plot-panel__status${hasPlan ? ' is-planned' : ''}`}>
                {hasPlan ? '已规划' : '待填写'}
              </span>
              <span className="plot-panel__progress-inline">{filledCount}/{PLAN_FIELDS.length} 字段</span>
            </div>
            <h3 id="chapter-plot-panel-title">第 {chapterNum} 章</h3>
          </div>
          <button type="button" className="plot-panel__close" onClick={onClose} aria-label="关闭">✕</button>
        </header>

        <nav className="plot-panel__mode-switch" role="tablist" aria-label="规划方式">
          {MODES.map((m) => (
            <button
              key={m.key}
              type="button"
              role="tab"
              aria-selected={tab === m.key}
              className={`plot-panel__mode-btn plot-panel__mode-btn--${m.accent}${tab === m.key ? ' is-active' : ''}`}
              onClick={() => switchTab(m.key)}
            >
              <span className="plot-panel__mode-icon">{m.icon}</span>
              <span className="plot-panel__mode-label">{m.label}</span>
              <span className="plot-panel__mode-desc">{m.desc}</span>
            </button>
          ))}
        </nav>

        <p className="plot-panel__hint-line">
          {activeMode.key === 'edit' && '① 填写各字段 → ② 点底部「保存本章规划」'}
          {activeMode.key === 'generate' && '① 点开始 AI 填写 → ② 在下方预览区修改 → ③ 保存'}
          {activeMode.key === 'draw' && '① 开始抽卡 → ② 选一张卡片 → ③ 在下方编辑并保存'}
        </p>

        <div className="plot-panel__body">
          {isWritten && (
            <div className="plot-panel__warn" role="note">
              若该章已有正文，修改规划不会自动改正文。
            </div>
          )}

          {tab === 'edit' && (
            <PlanFieldsForm
              values={draft}
              onChange={setDraft}
              idPrefix="edit"
              title="手写编辑"
              subtitle="直接填写或修改各规划字段"
            />
          )}

          {tab === 'generate' && (
            <section className="plot-panel__section plot-panel__section--ai">
              <div className="plot-panel__ai-toolbar">
                <div className="plot-panel__ai-toolbar-text">
                  <h4 className="plot-panel__ai-title">AI 智能填写</h4>
                  <p className="plot-panel__ai-desc">
                    {hasPlan ? '在现有规划基础上完善。' : '依据卷纲与上一章承接自动生成。'}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-small btn-primary plot-panel__ai-run"
                  onClick={handleGenerate}
                  disabled={aiBusy}
                >
                  {generating ? '生成中…' : (aiPreview ? '重新生成' : '开始 AI 填写')}
                </button>
              </div>
              <label className="plot-panel__label" htmlFor="plot-extra-note-gen">补充诉求（可选）</label>
              <textarea
                id="plot-extra-note-gen"
                className="plot-panel__textarea plot-panel__textarea--compact"
                value={extraNote}
                onChange={(e) => setExtraNote(e.target.value)}
                rows={2}
                placeholder="例：节奏更快、加强互动、铺垫伏笔…"
                disabled={aiBusy}
              />

              {generating && (
                <AiStreamPanel
                  running={generating}
                  thinking={aiThinking}
                  streamText={aiStreamText}
                  collapsed={false}
                  emptyHint=""
                />
              )}
              {!generating && aiPreview && (
                <>
                  <AiStreamPanel
                    running={false}
                    streamText={aiStreamText}
                    collapsed
                    emptyHint=""
                  />
                  <div className="plot-panel__result-block">
                    <PlanFieldsForm
                      values={aiPreview}
                      onChange={setAiPreview}
                      idPrefix="ai"
                      badge="AI 草稿"
                      title="预览与编辑"
                      subtitle={`已填 ${aiFilledCount}/${PLAN_FIELDS.length} 个字段 · 可直接修改后保存`}
                    />
                  </div>
                </>
              )}
              {!generating && !aiPreview && (
                <AiStreamPanel
                  running={false}
                  streamText=""
                  emptyHint="点击「开始 AI 填写」，生成完成后将在此显示可编辑的结构化预览"
                />
              )}
            </section>
          )}

          {tab === 'draw' && (
            <section className="plot-panel__section plot-panel__section--ai">
              <div className="plot-panel__ai-toolbar">
                <div className="plot-panel__ai-toolbar-text">
                  <h4 className="plot-panel__ai-title">剧情方向抽卡</h4>
                  <p className="plot-panel__ai-desc">生成 3 个不同方向，选用后在下方编辑。</p>
                </div>
                <button
                  type="button"
                  className="btn-small btn-primary plot-panel__ai-run plot-panel__ai-run--draw"
                  onClick={handleDrawCards}
                  disabled={aiBusy}
                >
                  {drawing ? '抽卡中…' : (cards.length ? '重新抽卡' : '开始抽卡')}
                </button>
              </div>
              <label className="plot-panel__label" htmlFor="plot-extra-note-draw">风格偏好（可选）</label>
              <textarea
                id="plot-extra-note-draw"
                className="plot-panel__textarea plot-panel__textarea--compact"
                value={extraNote}
                onChange={(e) => setExtraNote(e.target.value)}
                rows={2}
                placeholder="例：偏热血、偏权谋、加一场反转…"
                disabled={aiBusy}
              />

              {drawing && (
                <AiStreamPanel
                  running={drawing}
                  thinking={aiThinking}
                  streamText={aiStreamText}
                  collapsed={false}
                  emptyHint=""
                />
              )}
              {!drawing && aiStreamText && cards.length > 0 && (
                <AiStreamPanel running={false} streamText={aiStreamText} collapsed emptyHint="" />
              )}

              {(drawing || cards.length > 0) && (
                <PlotCardPicker
                  options={cards}
                  loading={drawing && cards.length === 0}
                  pickedId={pickedCardId}
                  onPickForEdit={handlePickCard}
                  onRedraw={handleDrawCards}
                />
              )}

              {drawPreview && (
                <div className="plot-panel__result-block plot-panel__result-block--draw">
                  <PlanFieldsForm
                    values={drawPreview}
                    onChange={setDrawPreview}
                    idPrefix="draw"
                    badge="所选方案"
                    title={pickedCardTitle || '编辑所选方案'}
                    subtitle={`已填 ${drawFilledCount}/${PLAN_FIELDS.length} 个字段 · 修改后保存`}
                  />
                </div>
              )}

              {!drawing && cards.length === 0 && (
                <AiStreamPanel
                  running={false}
                  streamText=""
                  emptyHint="点击「开始抽卡」，完成后将显示 3 张结构化剧情卡片"
                />
              )}
            </section>
          )}

          {msg && <p className="plot-panel__msg" role="status">{msg}</p>}
          {err && <p className="plot-panel__err" role="alert">{err}</p>}
        </div>

        <footer className="plot-panel__foot">
          <div className="plot-panel__foot-hint">
            {tab === 'edit' && (canSave ? '填写完成后保存' : '请先填写「本章剧情」')}
            {tab === 'generate' && (aiPreview ? '在预览区修改满意后保存' : '生成后可在本页直接编辑')}
            {tab === 'draw' && (drawPreview ? '编辑所选方案后保存' : '请先抽卡并选择一个方向')}
          </div>
          <div className="plot-panel__foot-actions">
            {onGoToPlotPlan && (
              <button
                type="button"
                className="btn-small btn-ghost"
                onClick={() => onGoToPlotPlan(volKey, blockIndex)}
              >
                卷/块规划 →
              </button>
            )}
            <button
              type="button"
              className="btn-small btn-primary"
              onClick={handleSaveActive}
              disabled={saving || !canSave}
            >
              {saving ? '保存中…' : '保存本章规划'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
