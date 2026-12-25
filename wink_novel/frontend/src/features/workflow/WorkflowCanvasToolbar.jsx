import { useMemo } from 'react'
import { NODE_TYPES } from './nodeRegistry'
import NovelCoreBadge from './NovelCoreBadge'
import {
  IconCopy,
  IconGrid,
  IconHistory,
  IconList,
  IconLock,
  IconPanelLeft,
  IconPanelRight,
  IconPlay,
  IconSave,
  IconTimeline,
  IconTrash,
} from './WorkflowIcons'

const VIEW_TABS = [
  { id: 'canvas', label: '画布', Icon: IconGrid },
  { id: 'list', label: '列表', Icon: IconList },
  { id: 'timeline', label: '时间轴', Icon: IconTimeline },
]

function countAgentNodes(nodes) {
  return (nodes || []).filter((n) => NODE_TYPES[n.type]?.agent).length
}

export default function WorkflowCanvasToolbar({
  workflow,
  readOnly = false,
  saving = false,
  isDirty = false,
  savePulse = false,
  validation,
  onNameChange,
  onSave,
  onSaveAs,
  onDuplicate,
  onDelete,
  onAutoLayout,
  layoutPreset = 'tree',
  onLayoutPresetChange,
  onTestRun,
  onStopRun,
  onShowShortcuts,
  onOpenRunHistory,
  canDelete = false,
  running = false,
  needsSaveAs = false,
  activeNodeId = '',
  doneNodeIds = [],
  runEvents = [],
  tokenCount = 0,
  canvasView = 'canvas',
  onCanvasViewChange,
  showLibrary = true,
  showInspector = true,
  onToggleLibrary,
  onToggleInspector,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
}) {
  const nodeCount = workflow?.nodes?.length || 0
  const agentCount = useMemo(() => countAgentNodes(workflow?.nodes), [workflow?.nodes])
  const valid = validation?.valid !== false

  let statusLabel = '编辑中'
  let statusClass = 'is-draft'
  if (readOnly) {
    statusLabel = '只读'
    statusClass = 'is-readonly'
  } else if (isDirty) {
    statusLabel = '未保存'
    statusClass = 'is-dirty'
  } else {
    statusLabel = '已保存'
    statusClass = 'is-saved'
  }

  return (
    <header className={`wf-canvas-header ${running ? 'is-running' : ''}`}>
      <div className="wf-canvas-header-start">
        <div className="wf-segmented" role="tablist" aria-label="画布视图">
          {VIEW_TABS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={canvasView === id}
              className={`wf-segmented-btn ${canvasView === id ? 'is-active' : ''}`}
              onClick={() => onCanvasViewChange?.(id)}
              title={label}
            >
              <Icon size={14} />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <div className="wf-canvas-header-panels">
          <button
            type="button"
            className={`wf-header-icon-btn ${showLibrary ? 'is-active' : ''}`}
            onClick={onToggleLibrary}
            title={showLibrary ? '隐藏组件库' : '显示组件库'}
            aria-pressed={showLibrary}
          >
            <IconPanelLeft size={15} />
          </button>
          <button
            type="button"
            className={`wf-header-icon-btn ${showInspector ? 'is-active' : ''}`}
            onClick={onToggleInspector}
            title={showInspector ? '隐藏配置' : '显示配置'}
            aria-pressed={showInspector}
          >
            <IconPanelRight size={15} />
          </button>
        </div>
      </div>

      <div className="wf-canvas-header-center">
        <input
          type="text"
          className="wf-canvas-title"
          value={workflow?.name || ''}
          readOnly={readOnly}
          onChange={(e) => onNameChange?.(e.target.value)}
          placeholder="策略名称"
          aria-label="创作策略名称"
        />
        <span className={`wf-status-pill ${statusClass} ${savePulse ? 'is-pulse' : ''}`}>
          {readOnly && <IconLock size={11} />}
          {statusLabel}
        </span>
        {nodeCount > 0 && (
          <span className="wf-toolbar-compact-meta">
            {agentCount} Agent · {nodeCount} 步
          </span>
        )}
        {!valid && <span className="wf-toolbar-compact-warn">校验未通过</span>}
        {running && (
          <NovelCoreBadge
            running={running}
            activeNodeId={activeNodeId}
            workflow={workflow}
            doneCount={(doneNodeIds || []).length}
            totalNodes={nodeCount}
            runEvents={runEvents}
            tokenCount={tokenCount}
          />
        )}
      </div>

      <div className="wf-canvas-header-end">
        <div className="wf-toolbar-actions">
          {!readOnly && (
            <div className="wf-toolbar-history-group" role="group" aria-label="撤销与回撤">
              <button
                type="button"
                className="wf-toolbar-history-btn"
                disabled={!canUndo || running}
                onClick={onUndo}
                title="撤销 (Ctrl+Z)"
                aria-label="撤销"
              >
                <span>↶ 撤销</span>
              </button>
              <button
                type="button"
                className="wf-toolbar-history-btn"
                disabled={!canRedo || running}
                onClick={onRedo}
                title="回撤 (Ctrl+Y)"
                aria-label="回撤"
              >
                <span>回撤↷ </span>
              </button>
            </div>
          )}
          {!readOnly && (
            <>
              <select
                className="wf-toolbar-layout-select"
                value={layoutPreset}
                onChange={(e) => onLayoutPresetChange?.(e.target.value)}
                disabled={!nodeCount || running}
                aria-label="自动布局"
                title="切换布局并立即重排节点"
              >
                <option value="tree">树形布局</option>
                <option value="linear">线性布局</option>
                <option value="compact">紧凑布局</option>
              </select>
              <button type="button" className="wf-toolbar-text-btn" onClick={onAutoLayout} disabled={!nodeCount || running} title="按当前布局重排">
                重排
              </button>
            </>
          )}
          <button type="button" className="wf-toolbar-text-btn" disabled={saving || !workflow || running} onClick={onDuplicate} title="复制工作流">
            <IconCopy size={15} />
            <span>复制</span>
          </button>
          {needsSaveAs ? (
            <button type="button" className="wf-toolbar-text-btn" disabled={saving || readOnly || running} onClick={onSaveAs} title="另存为">
              <IconSave size={15} />
              <span>另存为</span>
            </button>
          ) : (
            <button type="button" className="wf-toolbar-text-btn" disabled={saving || readOnly || running} onClick={onSave} title={saving ? '保存中' : '保存'}>
              <IconSave size={15} />
              <span>{saving ? '保存中' : '保存'}</span>
            </button>
          )}
          {canDelete && (
            <button type="button" className="wf-toolbar-text-btn wf-toolbar-text-btn--danger" disabled={saving || running} onClick={onDelete} title="删除工作流">
              <IconTrash size={15} />
              <span>删除</span>
            </button>
          )}
        </div>
        <button
          type="button"
          className="wf-toolbar-text-btn wf-toolbar-text-btn--muted wf-toolbar-shortcuts-btn"
          onClick={onOpenRunHistory}
          title="运行记录"
          aria-label="运行记录"
        >
          <IconHistory size={15} />
          <span>运行记录</span>
        </button>
        <button
          type="button"
          className="wf-toolbar-text-btn wf-toolbar-text-btn--muted wf-toolbar-shortcuts-btn"
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            onShowShortcuts?.()
          }}
          title="快捷键 (?)"
          aria-label="快捷键"
        >
          <span className="wf-toolbar-shortcuts-key" aria-hidden>?</span>
          <span>快捷键</span>
        </button>
        {running ? (
          <button type="button" className="wf-toolbar-run-btn wf-toolbar-run-btn--stop" onClick={onStopRun}>
            停止
          </button>
        ) : (
          <button
            type="button"
            className="wf-toolbar-run-btn"
            onClick={onTestRun}
            disabled={!workflow?.nodes?.length}
            title="试运行"
          >
            <IconPlay size={15} />
            试运行
          </button>
        )}
      </div>
    </header>
  )
}
