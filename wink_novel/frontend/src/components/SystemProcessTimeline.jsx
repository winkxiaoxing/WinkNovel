import { useEffect, useMemo, useRef } from 'react'

function formatTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false })
  } catch {
    return ''
  }
}

const STATUS_LABEL = {
  active: '进行中',
  done: '已完成',
  error: '失败',
  skip: '已跳过',
  info: '等待',
}

/** 修正历史日志里未关闭的 active 步骤（仅非末尾项视为已结束） */
export function reconcileProcessTimelineItems(items, running = true) {
  if (!Array.isArray(items) || !items.length) return []
  const lastIdx = items.length - 1
  const last = items[lastIdx]
  const taskFinished = last?.status === 'done' || last?.status === 'error'

  return items.map((item, i) => {
    let next = { ...item }
    const isLive = next.status === 'active' || next.streaming
    if (!isLive) return next

    if (i < lastIdx) {
      return { ...next, status: 'done', streaming: false }
    }
    if (taskFinished) {
      return { ...next, status: 'done', streaming: false }
    }
    if (!running) {
      return { ...next, status: 'skip', streaming: false }
    }
    return next
  })
}

/** 判断时间线是否仍有进行中的步骤（仅看末尾状态，避免历史 active 残留） */
function timelineHasLiveStep(items, running) {
  if (running) return true
  return false
}

export default function SystemProcessTimeline({
  title = '系统处理动态',
  items = [],
  emptyHint = '开始任务后，将按时间顺序显示系统正在执行的步骤。',
  className = '',
  running = false,
}) {
  const logRef = useRef(null)

  const normalizedItems = useMemo(
    () => reconcileProcessTimelineItems(items, running),
    [items, running],
  )

  const isRunning = timelineHasLiveStep(normalizedItems, running)

  const current = useMemo(() => {
    const live = [...normalizedItems].reverse().find((i) => i.status === 'active' || i.streaming)
    if (live) return live
    return normalizedItems.length ? normalizedItems[normalizedItems.length - 1] : null
  }, [normalizedItems])

  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight
    }
  }, [normalizedItems])

  return (
    <div
      className={[
        'system-process-timeline',
        isRunning ? 'is-running' : '',
        className,
      ].filter(Boolean).join(' ')}
      aria-busy={isRunning}
    >
      {isRunning && (
        <div className="system-process-running-bar" aria-hidden>
          <span className="system-process-running-bar-fill" />
        </div>
      )}

      <div className="system-process-head">
        <div className="system-process-head-left">
          <h4>{title}</h4>
          {isRunning && (
            <span className="system-process-running-badge">
              <span className="system-process-spinner" aria-hidden />
              执行中
            </span>
          )}
        </div>
        <span className="system-process-count">{normalizedItems.length} 步</span>
      </div>

      {current && (
        <div className={`system-process-current is-${current.status || 'info'}${isRunning && (current.status === 'active' || current.streaming) ? ' is-live' : ''}`}>
          {(isRunning && (current.status === 'active' || current.streaming)) && (
            <span className="system-process-live-dot" aria-hidden />
          )}
          <span className="system-process-current-label">
            {isRunning && (current.status === 'active' || current.streaming) ? '正在执行' : '当前'}
          </span>
          <span className="system-process-current-text">
            {current.title ? `${current.title}：` : ''}{current.message}
          </span>
        </div>
      )}

      {!current && isRunning && (
        <div className="system-process-current is-active is-live">
          <span className="system-process-live-dot" aria-hidden />
          <span className="system-process-current-label">正在执行</span>
          <span className="system-process-current-text">系统任务已启动，等待步骤更新…</span>
        </div>
      )}

      <div className="system-process-body" ref={logRef}>
        {!normalizedItems.length ? (
          <p className="system-process-empty">
            {isRunning ? '任务已启动，步骤即将显示…' : emptyHint}
          </p>
        ) : (
          <ol className="system-process-list">
            {normalizedItems.map((item, idx) => {
              const status = item.status || 'info'
              const isLast = idx === normalizedItems.length - 1
              const isLive = isRunning && isLast && (status === 'active' || item.streaming)
              return (
                <li
                  key={item.id}
                  className={[
                    'system-process-step',
                    `is-${status}`,
                    isLast ? 'is-last' : '',
                    item.streaming ? 'is-streaming' : '',
                    isLive ? 'is-live' : '',
                  ].filter(Boolean).join(' ')}
                >
                  <div className="system-process-rail" aria-hidden>
                    {isLive ? (
                      <span className="system-process-seq system-process-seq-spinner">
                        <span className="system-process-spinner" />
                      </span>
                    ) : (
                      <span className="system-process-seq">{item.seq ?? idx + 1}</span>
                    )}
                    {!isLast && <span className="system-process-line" />}
                  </div>
                  <div className="system-process-content">
                    <div className="system-process-meta">
                      <time className="system-process-time">{formatTime(item.time)}</time>
                      <span className={`system-process-badge is-${status}${isLive ? ' is-pulse' : ''}`}>
                        {isLive ? '进行中' : (STATUS_LABEL[status] || status)}
                      </span>
                      {item.typeLabel && (
                        <span className="system-process-tag">{item.typeLabel}</span>
                      )}
                    </div>
                    {item.title && (
                      <div className="system-process-title">{item.title}</div>
                    )}
                    <div className="system-process-message">{item.message}</div>
                    {item.detail && (
                      <pre className="system-process-detail">{item.detail}</pre>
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
}

/** 追加一步（自动序号与时序） */
export function pushProcessStep(setter, entry) {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  let seq = 1
  setter((prev) => {
    seq = prev.length + 1
    return [...prev, {
      time: Date.now(),
      status: 'info',
      ...entry,
      id,
      seq,
    }]
  })
  return id
}

/** 更新已有步骤（常用于流式输出） */
export function patchProcessStep(setter, id, patch) {
  setter((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)))
}

/** 将上一步标记完成并追加新步 */
export function advanceProcessStep(setter, prevId, nextEntry) {
  if (prevId) {
    patchProcessStep(setter, prevId, { status: 'done', streaming: false })
  }
  return pushProcessStep(setter, nextEntry)
}
