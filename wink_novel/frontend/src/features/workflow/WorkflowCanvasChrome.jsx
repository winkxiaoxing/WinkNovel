import {
  IconGrid,
  IconList,
  IconPanelLeft,
  IconPanelRight,
  IconTimeline,
} from './WorkflowIcons'
import { COPY } from './workflowCopy'

const VIEW_TABS = [
  { id: 'canvas', label: '画布', Icon: IconGrid },
  { id: 'list', label: '列表', Icon: IconList },
  { id: 'timeline', label: '时间轴', Icon: IconTimeline },
]

export default function WorkflowCanvasChrome({
  view = 'canvas',
  onViewChange,
  showLibrary,
  showInspector,
  onToggleLibrary,
  onToggleInspector,
}) {
  return (
    <div className="wf-canvas-chrome wf-canvas-chrome--compact">
      <div className="wf-view-tabs" role="tablist" aria-label="画布视图">
        {VIEW_TABS.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={view === id}
            className={`wf-view-tab ${view === id ? 'is-active' : ''}`}
            onClick={() => onViewChange?.(id)}
          >
            <Icon size={15} />
            <span>{label}</span>
          </button>
        ))}
      </div>
      <div className="wf-canvas-chrome-actions">
        <button
          type="button"
          className={`wf-chrome-btn ${showLibrary ? 'is-active' : ''}`}
          onClick={onToggleLibrary}
          title={showLibrary ? '隐藏组件库' : '显示组件库'}
          aria-pressed={showLibrary}
        >
          <IconPanelLeft size={15} />
          <span>组件库</span>
        </button>
        <button
          type="button"
          className={`wf-chrome-btn ${showInspector ? 'is-active' : ''}`}
          onClick={onToggleInspector}
          title={showInspector ? '隐藏配置' : '显示配置'}
          aria-pressed={showInspector}
        >
          <IconPanelRight size={15} />
          <span>{COPY.agentConfig}</span>
        </button>
      </div>
    </div>
  )
}
