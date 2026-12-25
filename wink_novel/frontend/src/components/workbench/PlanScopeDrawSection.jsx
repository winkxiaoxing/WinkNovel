import { useEffect, useRef, useState } from 'react'
import { sseDrawChapterPlanCards } from '../../api'
import PlotCardPicker from './PlotCardPicker'
import { PlanFieldEditor } from './PlanScopePanels'
import { AiStreamPanel } from './PlanDrawShared'

function mapDrawOptionToScope(scope, opt) {
  const fields = opt?.fields && typeof opt.fields === 'object' ? opt.fields : {}
  const plot = String(fields.本章剧情 || opt?.plot || '').trim()
  const summary = String(fields.本章目标 || opt?.summary || '').trim()
  const conflict = String(fields.冲突 || '').trim()
  const events = String(fields.关键事件 || '').trim()
  const title = String(opt?.title || '').trim()
  if (scope === 'block') {
    return {
      ...(title ? { 块标题: title } : {}),
      块故事: plot,
      块目标: summary,
      块冲突: conflict,
      关键事件: events,
    }
  }
  return {
    本卷故事: plot,
    主欲望层: summary,
    主要冲突: conflict,
  }
}

/**
 * 卷/块级剧情方向抽卡（复用章节抽卡 API，结果映射为卷/块字段）
 */
export default function PlanScopeDrawSection({
  scope,
  novelName,
  volKey,
  blockIndex,
  anchorChapter,
  blockFields,
  volFields,
  onApplyDraft,
  onCancel,
}) {
  const [extraNote, setExtraNote] = useState('')
  const [drawing, setDrawing] = useState(false)
  const [cards, setCards] = useState([])
  const [pickedId, setPickedId] = useState(null)
  const [pickedTitle, setPickedTitle] = useState('')
  const [draft, setDraft] = useState({})
  const [aiStreamText, setAiStreamText] = useState('')
  const [aiThinking, setAiThinking] = useState('')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const stopRef = useRef(null)

  const fields = scope === 'block' ? blockFields : volFields
  const scopeLabel = scope === 'block' ? '块故事' : '本卷故事'
  const primaryKey = fields?.find((f) => f?.primary)?.key || (scope === 'block' ? '块故事' : '本卷故事')

  useEffect(() => () => {
    try { stopRef.current?.() } catch { /* noop */ }
  }, [])

  const handleDrawCards = () => {
    if (!novelName || anchorChapter == null || drawing) return
    setDrawing(true)
    setErr('')
    setMsg('')
    setCards([])
    setPickedId(null)
    setPickedTitle('')
    setDraft({})
    setAiStreamText('')
    setAiThinking('')
    try { stopRef.current?.() } catch { /* noop */ }

    let raw = ''
    const hint = scope === 'block'
      ? `为当前剧情块生成3个互异的${scopeLabel}方向参考（块级宏观走向，非逐章细纲）。${extraNote}`.trim()
      : `为本卷生成3个互异的${scopeLabel}方向参考（卷级宏观走向）。${extraNote}`.trim()

    stopRef.current = sseDrawChapterPlanCards(
      novelName,
      {
        vol_key: volKey,
        block_index: blockIndex ?? 0,
        chapter_num: anchorChapter,
        user_hint: hint,
        base_plan: {},
      },
      (evt) => {
        const t = String(evt?.type || '')
        if (t === 'thinking') setAiThinking(String(evt.message || 'AI 正在抽卡…'))
        else if (t === 'delta') {
          raw += String(evt.delta || '')
          setAiStreamText(raw)
        } else if (t === 'done') {
          setCards(evt.options || [])
          setMsg('请选择一个方向，在下方编辑后应用到规划')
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

  const handlePick = (opt) => {
    setPickedId(opt?.id || null)
    setPickedTitle(opt?.title || '所选方案')
    setDraft(mapDrawOptionToScope(scope, opt))
    setMsg(`已选用「${opt?.title || '方案'}」，可在下方编辑后应用`)
  }

  return (
    <section className="plot-panel__section plot-panel__section--ai plan-scope-draw-inline">
      <div className="plot-panel__ai-toolbar">
        <div className="plot-panel__ai-toolbar-text">
          <h4 className="plot-panel__ai-title">{scopeLabel}方向抽卡</h4>
          <p className="plot-panel__ai-desc">
            生成 3 个互异方向作为{scope === 'block' ? '块' : '卷'}级参考，选用后映射到对应字段。
          </p>
        </div>
        <button
          type="button"
          className="btn-small btn-primary plot-panel__ai-run plot-panel__ai-run--draw"
          onClick={handleDrawCards}
          disabled={drawing || anchorChapter == null}
        >
          {drawing ? '抽卡中…' : (cards.length ? '重新抽卡' : '开始抽卡')}
        </button>
      </div>
      {anchorChapter == null && (
        <p className="plot-panel__err">缺少锚点章节，无法抽卡</p>
      )}
      <label className="plot-panel__label" htmlFor={`plan-${scope}-draw-note`}>风格偏好（可选）</label>
      <textarea
        id={`plan-${scope}-draw-note`}
        className="plot-panel__textarea plot-panel__textarea--compact"
        value={extraNote}
        onChange={(e) => setExtraNote(e.target.value)}
        rows={2}
        placeholder={scope === 'block' ? '例：加强块末悬念、突出师徒线…' : '例：卷末双线伏笔、升级节奏加快…'}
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
          pickedId={pickedId}
          onPickForEdit={handlePick}
          onRedraw={handleDrawCards}
        />
      )}

      {!drawing && cards.length === 0 && (
        <AiStreamPanel
          running={false}
          streamText=""
          emptyHint="点击「开始抽卡」，完成后将显示 3 张结构化方向卡片"
        />
      )}

      {Object.keys(draft).length > 0 && (
        <div className="plot-panel__result-block plot-panel__result-block--draw">
          <PlanScopeZone title={`编辑所选方案 · ${pickedTitle}`}>
            <PlanFieldEditor
              fields={fields}
              data={draft}
              onChange={(k, v) => setDraft((p) => ({ ...p, [k]: v }))}
            />
          </PlanScopeZone>
        </div>
      )}

      <div className="plan-scope-zone plan-scope-zone--actions" style={{ marginTop: 10 }}>
        {onCancel && (
          <button type="button" className="btn-small" onClick={onCancel}>收起抽卡</button>
        )}
        <button
          type="button"
          className="btn-small btn-primary"
          onClick={() => onApplyDraft?.(draft, pickedTitle)}
          disabled={!draft || !String(draft[primaryKey] || '').trim()}
        >
          应用到{scope === 'block' ? '块' : '卷'}规划
        </button>
      </div>
      {msg && <p className="plot-panel__msg">{msg}</p>}
      {err && <p className="plot-panel__err">{err}</p>}
    </section>
  )
}

function PlanScopeZone({ title, children }) {
  return (
    <div className="plan-scope-zone">
      {title && <h4 className="plan-scope-zone__title">{title}</h4>}
      {children}
    </div>
  )
}
