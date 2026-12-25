import { useId } from 'react'
import { chapterHasPlotPlan, parseCorrespondingChapterRangeToEnds } from '../../novelStructureNav'

export const VOL_STORY_FIELDS = [
  { key: '本卷故事', label: '本卷故事', primary: true },
]

export const VOL_SETTING_FIELDS = [
  { key: '主欲望层', label: '主欲望层' },
  { key: '主角等级变化', label: '主角等级变化' },
  { key: '主角处境变化', label: '主角处境变化' },
  { key: '卷末期待位', label: '卷末期待位' },
  { key: '情绪锚点', label: '情绪锚点' },
]

export const VOL_EXTRA_FIELDS = [
  { key: '卷概要', label: '卷概要' },
  { key: '主要冲突', label: '主要冲突' },
]

export const BLOCK_FIELDS = [
  { key: '块标题', label: '块标题' },
  { key: '块故事', label: '块故事', primary: true },
  { key: '块目标', label: '块目标 / 任务' },
  { key: '块冲突', label: '块冲突 / 阻碍' },
  { key: '关键事件', label: '关键事件' },
  { key: '主角修为锚点', label: '主角修为锚点' },
]

function fieldValue(data, key) {
  const raw = data?.[key]
  if (raw == null) return ''
  if (typeof raw === 'string') return raw.trim()
  if (typeof raw === 'object') return JSON.stringify(raw, null, 2).trim()
  return String(raw).trim()
}

function truncate(text, max = 56) {
  const s = String(text || '').trim()
  if (!s) return ''
  return s.length > max ? `${s.slice(0, max)}…` : s
}

export function PlanPanelHeaderActions({
  onAiFill,
  onDraw,
  onManualFill,
  manualActive = false,
  manualSaving = false,
  drawActive = false,
  aiDisabled = false,
  drawDisabled = false,
  manualDisabled = false,
}) {
  return (
    <div className="plan-scope-panel__actions">
      <button
        type="button"
        className="btn-small btn-primary"
        disabled={aiDisabled}
        onClick={(e) => {
          e.stopPropagation()
          onAiFill?.()
        }}
      >
        AI 填写
      </button>
      <button
        type="button"
        className="btn-small"
        disabled={drawDisabled}
        onClick={(e) => {
          e.stopPropagation()
          onDraw?.()
        }}
      >
        {drawActive ? '收起抽卡' : '剧情抽卡'}
      </button>
      <button
        type="button"
        className={`btn-small${manualActive ? ' btn-primary' : ''}`}
        disabled={manualDisabled || manualSaving}
        onClick={(e) => {
          e.stopPropagation()
          onManualFill?.()
        }}
      >
        {manualSaving ? '保存中…' : manualActive ? '保存编辑' : '手动填写'}
      </button>
    </div>
  )
}

export function PlanCollapsiblePanel({
  level = 'vol',
  title,
  meta,
  badge,
  collapsed,
  onToggle,
  summary,
  headerActions = null,
  children,
}) {
  const bodyId = useId()
  return (
    <section className={`plan-scope-panel plan-scope-panel--${level}${collapsed ? ' is-collapsed' : ''}`}>
      <div className="plan-scope-panel__head-row">
        <button
          type="button"
          className="plan-scope-panel__head"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-controls={bodyId}
        >
          <span className="plan-scope-panel__chevron" aria-hidden>{collapsed ? '▸' : '▾'}</span>
          <span className="plan-scope-panel__title">{title}</span>
          {meta && <span className="plan-scope-panel__meta">{meta}</span>}
          {badge}
          {collapsed && summary && (
            <span className="plan-scope-panel__summary" title={summary}>{summary}</span>
          )}
        </button>
        {!collapsed && headerActions}
      </div>
      {!collapsed && (
        <div id={bodyId} className="plan-scope-panel__body">{children}</div>
      )}
    </section>
  )
}

export function PlanScopeZone({ title, children }) {
  return (
    <div className="plan-scope-zone">
      {title && <h4 className="plan-scope-zone__title">{title}</h4>}
      {children}
    </div>
  )
}

export function PlanFieldList({ fields, data }) {
  return (
    <div className="plan-field-list">
      {fields.map((f) => {
        const v = fieldValue(data, f.key)
        return (
          <div
            key={f.key}
            className={[
              'plan-field-row',
              f.primary ? 'plan-field-row--primary' : '',
              v ? '' : 'plan-field-row--empty',
            ].filter(Boolean).join(' ')}
          >
            <span className="plan-field-row__label">{f.label}</span>
            <div className="plan-field-row__value">{v || '（未填写）'}</div>
          </div>
        )
      })}
    </div>
  )
}

export function PlanFieldEditor({ fields, data, onChange }) {
  const idPrefix = useId()
  return (
    <div className="plan-field-editor">
      {fields.map((f) => {
        const fieldId = `${idPrefix}-${f.key}`
        return (
        <div key={f.key} className="plan-detail-field">
          <label className="plan-detail-field__label" htmlFor={fieldId}>{f.label}</label>
          <textarea
            id={fieldId}
            value={data?.[f.key] || ''}
            onChange={(e) => onChange?.(f.key, e.target.value)}
            rows={f.rows || (f.primary ? 5 : 3)}
            placeholder={`填写${f.label}`}
          />
        </div>
        )
      })}
    </div>
  )
}

export function PlanBlockNavStrip({ blocks, activeIndex, onSelect }) {
  if (!blocks?.length) return null
  return (
    <div className="plan-block-strip">
      <span className="plan-block-strip__label">剧情块 · {blocks.length}</span>
      <div className="plan-block-strip__row" role="list">
        {blocks.map((blk, i) => {
          const story = fieldValue(blk, '块故事')
          const range = fieldValue(blk, '对应章节')
          const label = fieldValue(blk, '块标题') || `块 ${i + 1}`
          return (
            <button
              key={i}
              type="button"
              role="listitem"
              className={[
                'plan-block-strip__chip',
                activeIndex === i ? 'is-active' : '',
                story ? 'has-plan' : '',
              ].filter(Boolean).join(' ')}
              title={story || label}
              onClick={() => onSelect?.(i)}
            >
              <span className="plan-block-strip__chip-idx">{i + 1}</span>
              <span className="plan-block-strip__chip-label">{label}</span>
              {range && <span className="plan-block-strip__chip-range">{range}</span>}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function PlanChapterNavStrip({
  chapters,
  activeChapter,
  blockOutlines,
  writtenSet,
  onSelect,
}) {
  if (!chapters?.length) return null
  return (
    <div className="plan-chapter-strip">
      <span className="plan-chapter-strip__label">章节 · {chapters.length}</span>
      <div className="plan-chapter-strip__row" role="list">
        {chapters.map((num) => {
          const n = Number(num)
          const hasPlot = chapterHasPlotPlan(blockOutlines, n)
          const isWritten = writtenSet?.has?.(n)
          return (
            <button
              key={n}
              type="button"
              role="listitem"
              className={[
                'plan-chapter-strip__chip',
                activeChapter === n ? 'is-active' : '',
                hasPlot ? 'has-plan' : '',
                isWritten ? 'is-written' : '',
              ].filter(Boolean).join(' ')}
              onClick={() => onSelect?.(n)}
            >
              第{n}章
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function buildVolSummary(volStruct, volTitle, volChapRange) {
  const story = fieldValue(volStruct, '本卷故事')
  if (story) return truncate(story, 72)
  if (volChapRange) return volChapRange
  return volTitle || ''
}

export function buildBlockSummary(block, blockIndex) {
  const story = fieldValue(block, '块故事')
  if (story) return truncate(story, 72)
  const range = fieldValue(block, '对应章节')
  if (range) return range
  return `块 ${(blockIndex ?? 0) + 1}`
}

export function blockChapterNumbers(block) {
  if (!block || typeof block !== 'object') return []
  const parsed = parseCorrespondingChapterRangeToEnds(block.对应章节)
  if (parsed) {
    const nums = []
    for (let n = parsed.start; n <= parsed.end; n += 1) nums.push(n)
    return nums
  }
  const list = Array.isArray(block.章节剧情) ? block.章节剧情 : []
  return list.map((c, i) => Number(c.章节序号 || c.序号) || (i + 1)).filter((n) => n > 0)
}
