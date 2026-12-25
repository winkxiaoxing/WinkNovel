import { useMemo } from 'react'
import WorkflowOutputPreview from './WorkflowOutputPreview'
import WorkflowRunInsights from './WorkflowRunInsights'
import useStickScrollBottom from './useStickScrollBottom'

const TABS = [
  { id: 'run', label: '运行结果' },
  { id: 'issues', label: '问题' },
]

function extractNodeIdFromError(err) {
  const m = String(err).match(/节点\s*(?:\[|「)?([^\]」\s]+)/)
  return m?.[1] || ''
}

function DockEmpty({ children = '暂无数据' }) {
  return (
    <div className="wf-dock-panel-empty">
      <span aria-hidden>·</span>
      <p>{children}</p>
    </div>
  )
}

function RecentRunEvents({ events = [], onSelectNode, chronological = false, limit = 8 }) {
  const rows = chronological
    ? events.filter((e) => e.type !== 'delta').slice(-Math.max(limit, 24))
    : events.filter((e) => e.type !== 'delta').slice(-limit).reverse()
  const scrollRef = useStickScrollBottom([rows.length, rows[rows.length - 1]?.ts, rows[rows.length - 1]?.message], {
    smooth: true,
  })
  if (!rows.length) {
    return <DockEmpty>试运行后显示关键事件</DockEmpty>
  }
  return (
    <div className="wf-dock-event-list" ref={scrollRef}>
      {rows.map((ev, index) => (
        <button
          key={`${ev.ts || ''}:${ev.step || ''}:${index}`}
          type="button"
          className={`wf-dock-event-row is-${ev.type || 'event'}`}
          onClick={() => ev.workflow_node && onSelectNode?.(ev.workflow_node)}
          disabled={!ev.workflow_node}
        >
          <span>{ev.type === 'error' ? '失败' : ev.type === 'done' || ev.type === 'step_done' ? '完成' : '进行'}</span>
          <code>{ev.step || '-'}</code>
          <p>{ev.message || '-'}</p>
        </button>
      ))}
    </div>
  )
}

export default function WorkflowDock({
  workflow,
  validation,
  runEvents = [],
  nodeRunMap = null,
  running = false,
  tab = 'run',
  onTabChange,
  onSelectNode,
  onFocusNode,
  writingLayout = false,
}) {
  const pickTab = (id) => onTabChange?.(id)
  const logCount = useMemo(
    () => runEvents.filter((e) => e.type !== 'delta').length,
    [runEvents],
  )
  const errorCount = validation?.errors?.length || 0
  const warningCount = validation?.warnings?.length || 0
  const issueCount = errorCount + warningCount
  const hasOutput = useMemo(
    () => runEvents.some((e) => e.type === 'delta' || e.type === 'done'),
    [runEvents],
  )
  const hasRunData = useMemo(
    () => runEvents.some((e) => e.workflow_node),
    [runEvents],
  )

  if (running || writingLayout) {
    return (
      <div className={`wf-dock wf-dock--split${writingLayout ? ' wf-dock--writing' : ''}`}>
        <div className="wf-dock-split-head">
          <span className="wf-dock-split-title">{running ? '执行中' : '运行结果'}</span>
          {running ? <span className="wf-dock-split-dot" /> : null}
          <span className="wf-dock-split-meta">{logCount} 条事件</span>
        </div>
        <div className="wf-dock-split-body">
          <section className="wf-dock-pane wf-dock-pane--insights">
            <header className="wf-dock-pane-head">运行洞察</header>
            <WorkflowRunInsights events={runEvents} nodeRunMap={nodeRunMap} workflow={workflow} running={running} onSelectNode={onSelectNode} compactEmpty />
          </section>
          <section className="wf-dock-pane wf-dock-pane--log">
            <header className="wf-dock-pane-head">运行日志 <em>{logCount}</em></header>
            <RecentRunEvents events={runEvents} onSelectNode={onSelectNode} chronological limit={48} />
          </section>
          <section className="wf-dock-pane wf-dock-pane--output">
            <header className="wf-dock-pane-head">节点输出</header>
            <WorkflowOutputPreview events={runEvents} nodeRunMap={nodeRunMap} running={running} workflow={workflow} compactEmpty />
          </section>
        </div>
      </div>
    )
  }

  return (
    <div className="wf-dock">
      <div className="wf-dock-tabs" role="tablist" aria-label="工作台底栏">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`wf-dock-tab ${tab === t.id ? 'is-active' : ''}`}
            onClick={() => pickTab(t.id)}
          >
            {t.label}
            {t.id === 'run' && hasOutput && <span className="wf-dock-tab-dot" />}
            {t.id === 'run' && !hasOutput && hasRunData && <span className="wf-dock-tab-dot" />}
            {t.id === 'issues' && issueCount > 0 && (
              <span className={`wf-dock-tab-badge ${errorCount ? 'is-warn' : 'is-info'}`}>{issueCount}</span>
            )}
          </button>
        ))}
      </div>
      <div className="wf-dock-body">
        {tab === 'run' && (
          <div className="wf-dock-run-summary">
          <section className="wf-dock-run-summary-main">
            <header>输出</header>
              <WorkflowOutputPreview events={runEvents} running={running} compactEmpty workflow={workflow} />
            </section>
            <section className="wf-dock-run-summary-side">
              <header>概览</header>
              <WorkflowRunInsights events={runEvents} workflow={workflow} running={running} onSelectNode={onSelectNode} compactEmpty />
            </section>
            <section className="wf-dock-run-summary-events">
              <header>最近事件</header>
              <RecentRunEvents events={runEvents} onSelectNode={onSelectNode} />
            </section>
          </div>
        )}
        {tab === 'issues' && (
          <div className="wf-dock-issues">
            {(validation?.errors || []).map((err) => {
              const nodeId = extractNodeIdFromError(err)
              return (
                <button
                  key={`err:${err}`}
                  type="button"
                  className="wf-dock-issue-row is-error"
                  onClick={() => (nodeId ? (onFocusNode || onSelectNode)?.(nodeId) : undefined)}
                  title={nodeId ? '点击定位问题节点' : undefined}
                >
                  <span>!</span>
                  <p>{err}</p>
                </button>
              )
            })}
            {(validation?.warnings || []).map((warn) => {
              const nodeId = extractNodeIdFromError(warn)
              return (
                <button
                  key={`warn:${warn}`}
                  type="button"
                  className="wf-dock-issue-row is-warning"
                  onClick={() => (nodeId ? (onFocusNode || onSelectNode)?.(nodeId) : undefined)}
                  title={nodeId ? '点击定位相关节点' : undefined}
                >
                  <span>⚠</span>
                  <p>{warn}</p>
                </button>
              )
            })}
            {issueCount === 0 && (
              <p className="wf-dock-empty">当前工作流校验通过，暂无阻塞问题</p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
