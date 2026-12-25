/**
 * 剧情规划抽卡浮层（与 ChapterPlotPlanPanel 抽卡 UI 一致，独立弹出）
 */
export default function PlanDrawModal({
  open,
  title,
  subtitle,
  onClose,
  children,
}) {
  if (!open) return null

  return (
    <div className="plan-ai-overlay" role="presentation" onClick={onClose}>
      <div
        className="plan-draw-modal"
        role="dialog"
        aria-label={title || '剧情抽卡'}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="plan-draw-modal__head">
          <div className="plan-draw-modal__head-text">
            <h3>{title || '剧情抽卡'}</h3>
            {subtitle && <p className="plan-draw-modal__subtitle">{subtitle}</p>}
          </div>
          <button
            type="button"
            className="agent-chat__icon-btn"
            onClick={onClose}
            aria-label="关闭"
          >
            ✕
          </button>
        </header>
        <div className="plan-draw-modal__body">
          {children}
        </div>
      </div>
    </div>
  )
}
