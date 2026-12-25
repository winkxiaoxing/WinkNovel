import { useEffect, useRef } from 'react'

export function AiStreamPanel({ running, thinking, streamText, collapsed, emptyHint }) {
  const bodyRef = useRef(null)

  useEffect(() => {
    const el = bodyRef.current
    if (el && running) el.scrollTop = el.scrollHeight
  }, [streamText, running])

  if (!running && !streamText && !thinking) {
    return (
      <div className="plot-panel__stream plot-panel__stream--idle">
        <span className="plot-panel__stream-idle-icon" aria-hidden>◇</span>
        <p>{emptyHint}</p>
      </div>
    )
  }

  if (collapsed && streamText) {
    return (
      <details className="plot-panel__stream-collapse">
        <summary>查看 AI 原始输出</summary>
        <pre className="plot-panel__stream-body">{streamText}</pre>
      </details>
    )
  }

  return (
    <div className={`plot-panel__stream${running ? ' is-running' : ' is-done'}`}>
      <div className="plot-panel__stream-head">
        <span className="plot-panel__stream-label">生成过程</span>
        {running && <span className="plot-panel__stream-badge">生成中</span>}
        {!running && streamText && (
          <span className="plot-panel__stream-badge plot-panel__stream-badge--done">完成</span>
        )}
      </div>
      {thinking && <p className="plot-panel__stream-thinking">{thinking}</p>}
      <pre ref={bodyRef} className="plot-panel__stream-body">{streamText || '…'}</pre>
    </div>
  )
}
