/**
 * 创作组件页统一预览侧栏外壳 — 与 Agent 预设预览面板同构
 */
export default function WorkflowComponentPreviewShell({
  title = '预览资产',
  panelTitleId,
  onClose,
  readonlyTitle = '预览模式 · 不可编辑',
  readonlyHint = '当前仅可查看配置。',
  showReadonlyBanner = true,
  footer,
  children,
}) {
  return (
    <>
      <div
        className="wf-market-panel-backdrop wf-asset-panel-backdrop"
        role="presentation"
        onClick={onClose}
        aria-hidden
      />
      <aside
        className="wf-inspector wf-asset-editor-float wf-asset-panel--flush-top wf-asset-preview-float is-readonly-panel"
        data-novelos="1"
        role="dialog"
        aria-labelledby={panelTitleId}
        aria-modal="true"
      >
        <div className="wf-inspector-header">
          <div className="wf-inspector-tabs">
            <span className="wf-inspector-tab is-active" id={panelTitleId}>
              {title}
              <span className="wf-asset-panel-mode-badge">只读预览</span>
            </span>
          </div>
          <button type="button" className="wf-asset-editor-float-close" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        <div className="wf-inspector-body">
          {showReadonlyBanner && (
            <div className="wf-asset-readonly-banner" role="status">
              <span className="wf-asset-readonly-banner-icon" aria-hidden />
              <div className="wf-asset-readonly-banner-text">
                <strong>{readonlyTitle}</strong>
                <p>{readonlyHint}</p>
              </div>
            </div>
          )}
          {children}
          {footer && <div className="wf-assets-form-actions">{footer}</div>}
        </div>
      </aside>
    </>
  )
}
