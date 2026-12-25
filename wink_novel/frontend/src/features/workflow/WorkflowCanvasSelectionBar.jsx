function useHorizontalWheelScroll() {
  return (e) => {
    const el = e.currentTarget
    if (el.scrollWidth <= el.clientWidth) return
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
    el.scrollLeft += e.deltaY
    e.preventDefault()
  }
}

const ALIGN_ACTIONS = [
  { id: 'left', label: '左', title: '左对齐' },
  { id: 'center-h', label: '↔', title: '水平居中' },
  { id: 'right', label: '右', title: '右对齐' },
  { id: 'top', label: '顶', title: '顶对齐' },
  { id: 'center-v', label: '↕', title: '垂直居中' },
  { id: 'bottom', label: '底', title: '底对齐' },
]

function ActionChip({ children, className = '', ...props }) {
  return (
    <button type="button" className={`wf-sel-chip ${className}`.trim()} {...props}>
      {children}
    </button>
  )
}

export default function WorkflowCanvasSelectionBar({
  nodeCount = 0,
  edgeCount = 0,
  canAlign = false,
  canSaveSnippet = false,
  structureLocked = false,
  onClear,
  onDelete,
  onAlign,
  onLayout,
  onFocus,
  onSaveAsSnippet,
}) {
  const onScrollWheel = useHorizontalWheelScroll()

  if (nodeCount + edgeCount === 0) return null

  const parts = []
  if (nodeCount > 0) parts.push(`${nodeCount} 个节点`)
  if (edgeCount > 0) parts.push(`${edgeCount} 条连线`)

  return (
    <div className="wf-canvas-selection-bar" role="status">
      <div className="wf-canvas-selection-bar-head">
        <span className="wf-canvas-selection-bar-label">已选 {parts.join(' · ')}</span>
        <button type="button" className="wf-sel-chip wf-sel-chip--ghost" onClick={onClear}>
          取消
        </button>
      </div>

      <div className="wf-canvas-selection-bar-scroll" onWheel={onScrollWheel}>
        <div className="wf-canvas-selection-bar-groups">
          {canSaveSnippet && (
            <div className="wf-sel-group" role="group" aria-label="片段">
              <span className="wf-sel-group-label">片段</span>
              <div className="wf-sel-group-row">
                <ActionChip onClick={onSaveAsSnippet} title="将选区存为可复用流程片段">
                  存为片段
                </ActionChip>
              </div>
            </div>
          )}

          {edgeCount > 0 && (
            <div className="wf-sel-group" role="group" aria-label="连线">
              <span className="wf-sel-group-label">连线</span>
              <div className="wf-sel-group-row">
                <span className="wf-sel-hint-inline">样式在右侧面板中调整</span>
              </div>
            </div>
          )}

          {canAlign && (
            <div className="wf-sel-group" role="group" aria-label="对齐">
              <span className="wf-sel-group-label">对齐</span>
              <div className="wf-sel-group-row wf-sel-group-row--icons">
                {ALIGN_ACTIONS.map((a) => (
                  <ActionChip
                    key={a.id}
                    className="wf-sel-chip--icon"
                    title={a.title}
                    onClick={() => onAlign?.(a.id)}
                  >
                    {a.label}
                  </ActionChip>
                ))}
              </div>
            </div>
          )}

          <div className="wf-sel-group" role="group" aria-label="视图">
            <span className="wf-sel-group-label">视图</span>
            <div className="wf-sel-group-row">
              {nodeCount >= 2 && (
                <ActionChip onClick={onLayout} title="选区自动布局（保持当前位置锚点）">
                  布局
                </ActionChip>
              )}
              <ActionChip onClick={onFocus} title="聚焦选区">聚焦</ActionChip>
            </div>
          </div>

          {!structureLocked && (
            <div className="wf-sel-group wf-sel-group--danger" role="group" aria-label="删除">
              <ActionChip className="wf-sel-chip--danger" onClick={onDelete} title="删除 (Del)">
                删除
              </ActionChip>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
