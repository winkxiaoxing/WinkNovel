export default function WorkflowHiddenRestoreBanner({
  hiddenPresets = 0,
  hiddenAssets = 0,
  onRestorePresets,
  onRestoreAssets,
  onRestoreAll,
}) {
  const total = hiddenPresets + hiddenAssets
  if (total <= 0) return null

  return (
    <div className="wf-hidden-restore-banner" role="status">
      <span>
        你已隐藏 {total} 个官方项
        {hiddenPresets > 0 && hiddenAssets > 0 && `（模板 ${hiddenPresets} · 组件 ${hiddenAssets}）`}
        {hiddenPresets > 0 && hiddenAssets === 0 && `（模板 ${hiddenPresets}）`}
        {hiddenAssets > 0 && hiddenPresets === 0 && `（组件 ${hiddenAssets}）`}
        ，因此列表可能比预期少。
      </span>
      <div className="wf-hidden-restore-banner-actions">
        {hiddenPresets > 0 && onRestorePresets && (
          <button type="button" className="wf-mini-btn" onClick={onRestorePresets}>恢复模板</button>
        )}
        {hiddenAssets > 0 && onRestoreAssets && (
          <button type="button" className="wf-mini-btn" onClick={onRestoreAssets}>恢复组件</button>
        )}
        {onRestoreAll && (
          <button type="button" className="wf-mini-btn wf-mini-btn--primary" onClick={onRestoreAll}>全部恢复</button>
        )}
      </div>
    </div>
  )
}
