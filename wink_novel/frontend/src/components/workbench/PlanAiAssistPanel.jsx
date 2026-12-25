import PlotCardPicker from './PlotCardPicker'

/**
 * 规划页 AI 协助浮层：首行两个大按钮切换「AI 填写 / 剧情抽卡」，确定后关闭。
 */
export default function PlanAiAssistPanel({
  open,
  onClose,
  mode,
  onModeChange,
  aiHint,
  onAiHintChange,
  hasPlan,
  generating,
  drawing,
  onGenerate,
  onDraw,
  cards,
  onPickCard,
  pickedTitle,
}) {
  if (!open) return null

  return (
    <div className="plan-ai-overlay" role="presentation" onClick={onClose}>
      <div
        className="plan-ai-panel"
        role="dialog"
        aria-label="AI 剧情协助"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="plan-ai-panel__head">
          <h3>AI 剧情协助</h3>
          <button type="button" className="agent-chat__icon-btn" onClick={onClose} aria-label="关闭">✕</button>
        </header>

        <div className="plan-ai-panel__mode-row">
          <button
            type="button"
            className={`plan-ai-panel__mode-big${mode === 'input' ? ' is-active' : ''}`}
            onClick={() => onModeChange('input')}
          >
            <span className="plan-ai-panel__mode-icon">✨</span>
            <span className="plan-ai-panel__mode-title">AI 智能填写</span>
            <span className="plan-ai-panel__mode-desc">根据块故事与备注生成完整章节规划</span>
          </button>
          <button
            type="button"
            className={`plan-ai-panel__mode-big${mode === 'draw' ? ' is-active' : ''}`}
            onClick={() => onModeChange('draw')}
          >
            <span className="plan-ai-panel__mode-icon">🎴</span>
            <span className="plan-ai-panel__mode-title">剧情抽卡</span>
            <span className="plan-ai-panel__mode-desc">3 个互异方向，选一后回填</span>
          </button>
        </div>

        <div className="plan-ai-panel__body">
          <label className="plan-detail-field__label">备注（可选）</label>
          <textarea
            className="plot-panel__textarea"
            value={aiHint}
            onChange={(e) => onAiHintChange(e.target.value)}
            rows={2}
            placeholder={hasPlan ? '默认基于现有规划完善' : '描述本章大致走向、冲突或钩子诉求'}
          />

          {mode === 'input' && (
            <div className="plan-ai-panel__work">
              <p className="plan-ai-panel__work-hint">
                点击「生成并确定」后，AI 结果将回填上方编辑区并关闭本面板。
              </p>
              <button
                type="button"
                className="btn-small btn-primary plan-ai-panel__run-btn"
                onClick={onGenerate}
                disabled={generating}
              >
                {generating ? '生成中…' : (hasPlan ? 'AI 完善规划' : 'AI 生成规划')}
              </button>
            </div>
          )}

          {mode === 'draw' && (
            <div className="plan-ai-panel__work">
              <PlotCardPicker
                options={cards}
                loading={drawing}
                onSelect={onPickCard}
                onRedraw={onDraw}
              />
              {pickedTitle && (
                <p className="plot-panel__msg">已选：{pickedTitle} · 点击「确定」关闭并保留回填</p>
              )}
            </div>
          )}
        </div>

        <footer className="plan-ai-panel__foot">
          <button type="button" className="btn-small" onClick={onClose}>取消</button>
          <button
            type="button"
            className="btn-small btn-primary"
            onClick={onClose}
            disabled={generating || drawing}
          >
            确定
          </button>
        </footer>
      </div>
    </div>
  )
}
