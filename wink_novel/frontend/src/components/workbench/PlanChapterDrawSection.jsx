import { useEffect, useRef, useState } from 'react'
import { formatApiErrorMessage, patchChapterPlanField, sseDrawChapterPlanCards } from '../../api'
import { draftFromDrawOption, mergePlanDraftWithExisting, PLAN_FIELDS } from './planFieldConfig'
import PlanFieldsForm from './PlanFieldsForm'
import PlotCardPicker from './PlotCardPicker'
import { AiStreamPanel } from './PlanDrawShared'

/**
 * 与 ChapterPlotPlanPanel「剧情抽卡」Tab 一致的 inline 抽卡区
 */
export default function PlanChapterDrawSection({
  novelName,
  volKey,
  blockIndex,
  chapterNum,
  baseDraft,
  onSaved,
  onCancel,
}) {
  const [extraNote, setExtraNote] = useState('')
  const [drawing, setDrawing] = useState(false)
  const [cards, setCards] = useState([])
  const [drawPreview, setDrawPreview] = useState(null)
  const [pickedCardId, setPickedCardId] = useState(null)
  const [pickedCardTitle, setPickedCardTitle] = useState('')
  const [aiStreamText, setAiStreamText] = useState('')
  const [aiThinking, setAiThinking] = useState('')
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const stopRef = useRef(null)

  useEffect(() => () => {
    try { stopRef.current?.() } catch { /* noop */ }
  }, [])

  const resetStream = () => {
    setAiStreamText('')
    setAiThinking('')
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
        base_plan: baseDraft,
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
    setPickedCardId(opt?.id || null)
    setPickedCardTitle(opt?.title || '所选方案')
    setDrawPreview(mergePlanDraftWithExisting(draftFromDrawOption(opt), baseDraft))
    setMsg(`已选用「${opt?.title || '方案'}」，可在下方编辑后保存`)
  }

  const handleSave = async () => {
    if (!drawPreview || !novelName || chapterNum == null || blockIndex == null) return
    setSaving(true)
    setErr('')
    setMsg('')
    try {
      await patchChapterPlanField(novelName, {
        vol_key: volKey,
        block_index: blockIndex,
        scope: 'chapter',
        chapter_num: chapterNum,
        value: String(drawPreview.本章剧情 || '').trim(),
      })
      const failedFields = []
      for (const f of PLAN_FIELDS) {
        if (f.key === '本章剧情') continue
        const v = String(drawPreview[f.key] || '').trim()
        if (!v) continue
        try {
          await patchChapterPlanField(novelName, {
            vol_key: volKey,
            block_index: blockIndex,
            scope: 'chapter',
            chapter_num: chapterNum,
            field: f.key,
            value: v,
          })
        } catch {
          failedFields.push(f.label || f.key)
        }
      }
      if (failedFields.length) {
        setErr(`本章剧情已保存，但部分字段失败：${failedFields.join('、')}`)
      } else {
        setMsg('已保存到本章规划卡')
      }
      onSaved?.(drawPreview)
    } catch (e) {
      setErr(formatApiErrorMessage(e, '保存失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="plot-panel__section plot-panel__section--ai plan-scope-draw-inline">
      <div className="plot-panel__ai-toolbar">
        <div className="plot-panel__ai-toolbar-text">
          <h4 className="plot-panel__ai-title">剧情方向抽卡</h4>
          <p className="plot-panel__ai-desc">生成 3 个不同方向，选用后在下方编辑并保存。</p>
        </div>
        <button
          type="button"
          className="btn-small btn-primary plot-panel__ai-run plot-panel__ai-run--draw"
          onClick={handleDrawCards}
          disabled={drawing}
        >
          {drawing ? '抽卡中…' : (cards.length ? '重新抽卡' : '开始抽卡')}
        </button>
      </div>
      <label className="plot-panel__label" htmlFor="plan-chapter-draw-note">风格偏好（可选）</label>
      <textarea
        id="plan-chapter-draw-note"
        className="plot-panel__textarea plot-panel__textarea--compact"
        value={extraNote}
        onChange={(e) => setExtraNote(e.target.value)}
        rows={2}
        placeholder="例：偏热血、偏权谋、加一场反转…"
        disabled={drawing}
      />

      {drawing && (
        <AiStreamPanel running={drawing} thinking={aiThinking} streamText={aiStreamText} collapsed={false} emptyHint="" />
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

      {!drawing && cards.length === 0 && (
        <AiStreamPanel
          running={false}
          streamText=""
          emptyHint="点击「开始抽卡」，完成后将显示 3 张结构化剧情卡片"
        />
      )}

      {drawPreview && (
        <div className="plot-panel__result-block plot-panel__result-block--draw">
          <PlanFieldsForm
            values={drawPreview}
            onChange={setDrawPreview}
            idPrefix="plan-draw"
            badge="所选方案"
            title={pickedCardTitle || '编辑所选方案'}
            subtitle="确认无误后保存到本章规划卡"
          />
        </div>
      )}

      <div className="plan-scope-zone plan-scope-zone--actions" style={{ marginTop: 10 }}>
        {onCancel && (
          <button type="button" className="btn-small" onClick={onCancel}>收起抽卡</button>
        )}
        <button
          type="button"
          className="btn-small btn-primary"
          onClick={handleSave}
          disabled={saving || !drawPreview || !(drawPreview.本章剧情 || '').trim()}
        >
          {saving ? '保存中…' : '保存所选方案'}
        </button>
      </div>
      {msg && <p className="plot-panel__msg">{msg}</p>}
      {err && <p className="plot-panel__err">{err}</p>}
    </section>
  )
}
