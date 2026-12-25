import { getChapterPlotPlanCard } from '../../novelStructureNav'

const PLOT_SUMMARY_LEN = 56
import { PLAN_FIELDS } from './planFieldConfig'

const FIELD_KEYS = PLAN_FIELDS.map((f) => f.key)

export default function ChapterPlotHintBar({
  chapterNum,
  blockOutlines,
  loading = false,
  onOpenPanel,
}) {
  if (!chapterNum) return null

  const card = getChapterPlotPlanCard(blockOutlines, chapterNum)
  const plot = String(card?.本章剧情 || '').trim()
  const hasPlot = Boolean(plot)
  const filledCount = FIELD_KEYS.filter((k) => String(card?.[k] || '').trim()).length

  if (loading) {
    return (
      <div className="chapter-plot-hint chapter-plot-hint--loading" role="status">
        <span className="chapter-plot-hint__pulse" aria-hidden />
        剧情规划加载中…
      </div>
    )
  }

  if (!hasPlot) {
    return (
      <button
        type="button"
        className="chapter-plot-hint chapter-plot-hint--missing"
        onClick={onOpenPanel}
        aria-label={`第 ${chapterNum} 章尚未规划剧情，点击打开规划面板`}
      >
        <span className="chapter-plot-hint__badge chapter-plot-hint__badge--warn">未规划</span>
        <span className="chapter-plot-hint__main">
          <span className="chapter-plot-hint__label">本章剧情规划</span>
          <span className="chapter-plot-hint__desc">
            写正文前建议先规划本章走向 — 点击此处开始
          </span>
        </span>
        <span className="chapter-plot-hint__cta">去规划 →</span>
      </button>
    )
  }

  const summary = plot.length > PLOT_SUMMARY_LEN ? `${plot.slice(0, PLOT_SUMMARY_LEN)}…` : plot

  return (
    <button
      type="button"
      className="chapter-plot-hint chapter-plot-hint--has-plan"
      onClick={onOpenPanel}
      title={plot}
      aria-label={`第 ${chapterNum} 章剧情规划：${summary}，点击查看或编辑`}
    >
      <span className="chapter-plot-hint__badge chapter-plot-hint__badge--ok">已规划</span>
      <span className="chapter-plot-hint__main">
        <span className="chapter-plot-hint__label">第 {chapterNum} 章剧情</span>
        <span className="chapter-plot-hint__text">{summary}</span>
      </span>
      <span className="chapter-plot-hint__meta">
        <span className="chapter-plot-hint__progress">{filledCount}/{FIELD_KEYS.length}</span>
        <span className="chapter-plot-hint__cta">查看 / 编辑</span>
      </span>
    </button>
  )
}
