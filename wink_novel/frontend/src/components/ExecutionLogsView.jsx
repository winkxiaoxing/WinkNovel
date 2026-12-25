import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import {
  STATUS_LABEL,
  formatClock,
  groupExecutionLogs,
  isHardError,
  isSessionStart,
  summarizeExecutionLogs,
} from '../executionLogsUtils'

function StepMark({ status }) {
  if (status === 'done') return <span className="xlogs-mark is-done" aria-hidden>✓</span>
  if (status === 'error') return <span className="xlogs-mark is-error" aria-hidden>×</span>
  if (status === 'running' || status === 'active') {
    return <span className="xlogs-mark is-live" aria-hidden><i /></span>
  }
  if (status === 'cancelled') return <span className="xlogs-mark is-cancel" aria-hidden>–</span>
  return <span className="xlogs-mark is-idle" aria-hidden />
}

const ExecutionLogsView = forwardRef(function ExecutionLogsView({
  logs = [],
  running = false,
  stage = '',
  onRefresh,
}, ref) {
  const listRef = useRef(null)
  const autoExpandedIdRef = useRef(null)
  const [expanded, setExpanded] = useState(() => new Set())
  const [showRawIds, setShowRawIds] = useState(() => new Set())

  const sessions = useMemo(
    () => groupExecutionLogs(logs, { running }),
    [logs, running],
  )
  const summary = useMemo(
    () => summarizeExecutionLogs(sessions, running),
    [sessions, running],
  )

  useImperativeHandle(ref, () => ({
    scrollToBottom() {
      const el = listRef.current
      if (el) el.scrollTop = el.scrollHeight
    },
  }), [])

  // Only auto-expand when the latest session identity changes (not on every log tick)
  useEffect(() => {
    if (!sessions.length) return
    const lastId = sessions[sessions.length - 1].id
    if (autoExpandedIdRef.current === lastId) return
    autoExpandedIdRef.current = lastId
    setExpanded((prev) => {
      if (prev.has(lastId)) return prev
      const next = new Set(prev)
      next.add(lastId)
      return next
    })
  }, [sessions])

  useEffect(() => {
    if (!running) return
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [running, logs.length, sessions.length])

  const toggleExpand = (id) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleRaw = (id, e) => {
    e?.stopPropagation?.()
    setShowRawIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const liveText = stage
    || (summary.latest?.steps?.find((s) => s.status === 'running' || s.status === 'active')?.message)
    || '执行中'

  return (
    <div className={`xlogs ${running ? 'is-live' : ''}`}>
      <header className="xlogs-head">
        <div className="xlogs-head-row">
          <div className="xlogs-brand">
            <span className="xlogs-brand-mark" aria-hidden />
            <div>
              <div className="xlogs-brand-line">
                <h2 className="xlogs-title">执行日志</h2>
                <span className="xlogs-title-en">Trace</span>
                {running && (
                  <span className="xlogs-live">
                    <i aria-hidden />
                    实时
                  </span>
                )}
              </div>
              <p className="xlogs-caption">
                {running
                  ? liveText
                  : summary.total
                    ? '按生成回合编排的执行轨迹'
                    : '开始生成后，轨迹会在此逐帧展开'}
              </p>
            </div>
          </div>

          <div className="xlogs-head-right">
            <div className="xlogs-metrics" aria-label="日志统计">
              <span><em>{summary.total}</em> 回合</span>
              <span className="xlogs-metrics-sep" aria-hidden />
              <span className="is-ok"><em>{summary.success}</em> 成功</span>
              <span className="xlogs-metrics-sep" aria-hidden />
              <span className="is-err"><em>{summary.error}</em> 失败</span>
              <span className="xlogs-metrics-sep" aria-hidden />
              <span><em>{summary.events}</em> 事件</span>
            </div>
            {typeof onRefresh === 'function' && (
              <button type="button" className="xlogs-icon-btn" onClick={onRefresh} title="刷新">
                <span aria-hidden>↻</span>
                <span>刷新</span>
              </button>
            )}
          </div>
        </div>

        {running && (
          <div className="xlogs-progress" aria-hidden>
            <span />
          </div>
        )}
      </header>

      <div
        ref={listRef}
        className="xlogs-stream"
        style={{ maxHeight: 'calc(100vh - 260px)' }}
      >
        {!sessions.length ? (
          <div className="xlogs-empty">
            <div className="xlogs-empty-frame" aria-hidden>
              <span />
              <span />
              <span />
            </div>
            <p>暂无轨迹</p>
            <span>生成章节时，步骤会沿时间轴依次点亮</span>
          </div>
        ) : (
          <ol className="xlogs-timeline">
            <li className="xlogs-flow-cue" aria-hidden>
              <span className="xlogs-flow-cue-rail">
                <span className="xlogs-flow-cue-cap">起</span>
                <span className="xlogs-flow-cue-track" />
              </span>
              <span className="xlogs-flow-cue-text">执行方向 · 自上而下</span>
            </li>
            {sessions.map((session, idx) => {
              const open = expanded.has(session.id)
              const showRaw = showRawIds.has(session.id)
              const isLatest = idx === sessions.length - 1
              const doneCount = session.steps.filter((s) => s.status === 'done').length
              return (
                <li
                  key={session.id}
                  className={[
                    'xlogs-item',
                    `is-${session.status}`,
                    open ? 'is-open' : '',
                    isLatest && running ? 'is-live' : '',
                  ].filter(Boolean).join(' ')}
                  style={{ '--xlogs-i': idx }}
                >
                  <div className="xlogs-spine" aria-hidden>
                    <span className="xlogs-spine-node">
                      <em>{String(session.index).padStart(2, '0')}</em>
                    </span>
                    {idx < sessions.length - 1 && (
                      <span className="xlogs-spine-line">
                        <i className="xlogs-spine-pulse" />
                        <span className="xlogs-spine-chevs">
                          <b /><b /><b />
                        </span>
                      </span>
                    )}
                  </div>

                  <div className="xlogs-card">
                    <button
                      type="button"
                      className="xlogs-card-head"
                      onClick={() => toggleExpand(session.id)}
                      aria-expanded={open}
                    >
                      <div className="xlogs-card-top">
                        <div className="xlogs-card-copy">
                          <div className="xlogs-card-title-row">
                            <h3 className="xlogs-card-title">{session.title}</h3>
                            <span className={`xlogs-badge is-${session.status}`}>
                              {STATUS_LABEL[session.status] || session.status}
                            </span>
                          </div>
                          <div className="xlogs-meta">
                            <time>{formatClock(session.startTs)}</time>
                            {session.duration && (
                              <>
                                <span className="xlogs-dot" aria-hidden />
                                <span>{session.duration}</span>
                              </>
                            )}
                            {session.chapterNumber != null && (
                              <>
                                <span className="xlogs-dot" aria-hidden />
                                <span>第{session.chapterNumber}章</span>
                              </>
                            )}
                            <span className="xlogs-dot" aria-hidden />
                            <span>
                              {doneCount}/{session.steps.length || 0} 步
                            </span>
                            {session.errorCount > 0 && (
                              <>
                                <span className="xlogs-dot" aria-hidden />
                                <span className="is-err">{session.errorCount} 错</span>
                              </>
                            )}
                          </div>
                        </div>
                        <span className={`xlogs-chevron ${open ? 'is-open' : ''}`} aria-hidden />
                      </div>

                      <div className="xlogs-flow" aria-label="步骤流水线">
                        {session.steps.length === 0 ? (
                          <span className="xlogs-flow-empty">等待步骤…</span>
                        ) : (
                          session.steps.map((step, si) => (
                            <div
                              key={`${session.id}-flow-${step.key}-${si}`}
                              className={`xlogs-flow-node is-${step.status}`}
                              title={`${step.label}：${step.message}`}
                            >
                              <StepMark status={step.status} />
                              <span className="xlogs-flow-label">{step.label}</span>
                              {si < session.steps.length - 1 && (
                                <span className="xlogs-flow-bridge" aria-hidden />
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    </button>

                    {open && (
                      <div className="xlogs-detail">
                        <ol className="xlogs-steps">
                          {session.steps.map((step, si) => (
                            <li
                              key={`${session.id}-step-${step.key}-${si}`}
                              className={`xlogs-step is-${step.status}`}
                            >
                              <div className="xlogs-step-rail" aria-hidden>
                                <StepMark status={step.status} />
                                {si < session.steps.length - 1 && <span className="xlogs-step-line" />}
                              </div>
                              <div className="xlogs-step-body">
                                <div className="xlogs-step-top">
                                  <span className="xlogs-step-name">{step.label}</span>
                                  <span className="xlogs-step-time">
                                    {formatClock(step.endTs || step.startTs)}
                                    {step.duration ? ` · ${step.duration}` : ''}
                                  </span>
                                </div>
                                <p className="xlogs-step-msg">{step.message}</p>
                              </div>
                            </li>
                          ))}
                        </ol>

                        <button
                          type="button"
                          className="xlogs-raw-btn"
                          onClick={(e) => toggleRaw(session.id, e)}
                        >
                          <span className="xlogs-raw-btn-line" aria-hidden />
                          {showRaw ? '收起事件流' : '原始事件流'}
                          <span className="xlogs-raw-btn-line" aria-hidden />
                        </button>

                        {showRaw && (
                          <ul className="xlogs-raw">
                            {session.entries.map((entry, ei) => {
                              const hardErr = isHardError(entry)
                              const done = entry.type === 'done' || entry.type === 'step_done'
                              const sep = isSessionStart(entry)
                              return (
                                <li
                                  key={`${session.id}-raw-${ei}`}
                                  className={[
                                    'xlogs-raw-row',
                                    hardErr ? 'is-error' : '',
                                    done ? 'is-done' : '',
                                    sep ? 'is-sep' : '',
                                  ].filter(Boolean).join(' ')}
                                >
                                  <time>{formatClock(entry.ts)}</time>
                                  <span className="xlogs-raw-tag">{entry.type || '—'}</span>
                                  <span className="xlogs-raw-msg">{entry.message}</span>
                                </li>
                              )
                            })}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                </li>
              )
            })}
          </ol>
        )}
      </div>
    </div>
  )
})

export default ExecutionLogsView
