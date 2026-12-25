import { useMemo } from 'react'
import { getChapterPlotPlanCard } from '../../novelStructureNav'
import { PLAN_FIELDS } from './planFieldConfig'

const PREVIEW_FIELDS = PLAN_FIELDS.map(({ key, label }) => ({ key, label }))

export default function AiGeneratePreviewModal({
  open,
  onClose,
  chapterNum,
  chapterTitle,
  blockOutlines,
  extraNote,
  onExtraNoteChange,
  onConfirm,
  onGoToPlotPlan,
  running = false,
}) {
  const card = useMemo(
    () => (chapterNum ? getChapterPlotPlanCard(blockOutlines, chapterNum) : null),
    [blockOutlines, chapterNum],
  )

  const hasPlan = Boolean(String(card?.本章剧情 || '').trim())
  const filledFields = PREVIEW_FIELDS.filter((f) => String(card?.[f.key] || '').trim())

  if (!open) return null

  return (
    <div className="plot-panel-overlay" role="presentation" onClick={onClose}>
      <div
        className="plot-panel plot-panel--lg ai-generate-preview"
        role="dialog"
        aria-labelledby="ai-generate-preview-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="plot-panel__head">
          <h3 id="ai-generate-preview-title">
            AI 生成第 {chapterNum} 章正文
            {chapterTitle && <span className="plan-detail-card__sub"> · {chapterTitle}</span>}
          </h3>
          <button type="button" className="agent-chat__icon-btn" onClick={onClose} aria-label="关闭">✕</button>
        </header>

        <div className="plot-panel__body">
          {!hasPlan ? (
            <div className="plot-panel__warn" role="note">
              本章尚未填写剧情规划。建议先规划后再生成，否则 AI 将主要依据块故事自行发挥。
              {onGoToPlotPlan && (
                <button type="button" className="btn-small" style={{ marginLeft: 8 }} onClick={onGoToPlotPlan}>
                  去规划 →
                </button>
              )}
            </div>
          ) : (
            <section className="ai-generate-preview__plan">
              <h4 className="plot-panel__section-title">将基于以下剧情规划生成正文</h4>
              {filledFields.map((f) => (
                <div key={f.key} className="ai-generate-preview__field">
                  <div className="ai-generate-preview__field-label">{f.label}</div>
                  <div className="ai-generate-preview__field-value">{card[f.key]}</div>
                </div>
              ))}
            </section>
          )}

          <section className="plot-panel__section">
            <label className="plot-panel__label">
              补充说明（可选）
              <span style={{ color: 'var(--text-faint)', marginLeft: 6 }}>
                如需强调节奏、视角或细节，可在此补充；留空则完全按上方规划生成
              </span>
            </label>
            <textarea
              className="plot-panel__textarea"
              value={extraNote}
              onChange={(e) => onExtraNoteChange?.(e.target.value)}
              rows={2}
              placeholder="例：节奏更快、加强女主互动、结尾留更强悬念…"
            />
          </section>

          <div className="plot-panel__actions">
            <button type="button" className="btn-small" onClick={onClose}>取消</button>
            <button
              type="button"
              className="btn-small btn-primary"
              onClick={onConfirm}
              disabled={running}
            >
              {running ? '生成中…' : '开始生成'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
