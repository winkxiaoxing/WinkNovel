import { useEffect, useRef, useState } from 'react'

export const AGENT_CONFIRM_COUNTDOWN_SEC = 5

/**
 * Agent 识别到可执行任务时的确认条（类似 Cursor Agent 的 action approval）
 */
export default function AgentActionConfirm({
  title,
  summary,
  questions = [],
  confirmLabel = '确认',
  cancelLabel = '取消',
  onConfirm,
  onCancel,
  disabled = false,
  /** 精简模式：仅任务名 + 按钮（Agent 场景默认） */
  compact = true,
  /** >0 时显示倒计时进度条，结束后自动 onConfirm */
  autoCountdownSeconds = 0,
}) {
  const [remainingSec, setRemainingSec] = useState(0)
  const [progressPct, setProgressPct] = useState(0)
  const firedRef = useRef(false)
  const onConfirmRef = useRef(onConfirm)
  onConfirmRef.current = onConfirm

  const countdownActive = autoCountdownSeconds > 0 && !disabled

  useEffect(() => {
    if (!countdownActive) {
      setRemainingSec(0)
      setProgressPct(0)
      return undefined
    }
    firedRef.current = false
    const totalMs = autoCountdownSeconds * 1000
    const started = Date.now()
    setRemainingSec(autoCountdownSeconds)
    setProgressPct(0)

    const tick = () => {
      if (firedRef.current) return
      const elapsed = Date.now() - started
      const leftMs = Math.max(0, totalMs - elapsed)
      setRemainingSec(leftMs / 1000)
      setProgressPct(Math.min(100, (elapsed / totalMs) * 100))
      if (leftMs <= 0) {
        firedRef.current = true
        onConfirmRef.current?.()
      }
    }

    tick()
    const id = window.setInterval(tick, 50)
    return () => window.clearInterval(id)
  }, [title, autoCountdownSeconds, countdownActive])

  const stopCountdown = () => {
    firedRef.current = true
    setRemainingSec(0)
    setProgressPct(0)
  }

  const handleConfirm = () => {
    stopCountdown()
    onConfirm?.()
  }

  const handleCancel = () => {
    stopCountdown()
    onCancel?.()
  }

  if (!title && !summary && !compact) return null

  const showCountdown = countdownActive && remainingSec > 0 && !firedRef.current

  return (
    <div className={`agent-action-confirm${compact ? ' agent-action-confirm--compact' : ''}`}>
      <div className="agent-action-confirm__head">
        <span className="agent-action-confirm__icon" aria-hidden>⚡</span>
        <span className="agent-action-confirm__title">{title || '待执行'}</span>
        {showCountdown && (
          <span className="agent-action-confirm__countdown">
            {Math.ceil(remainingSec)}s 后自动执行
          </span>
        )}
      </div>
      {countdownActive && (
        <div className="agent-action-confirm__countdown-bar" aria-hidden>
          <div
            className="agent-action-confirm__countdown-fill"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      )}
      {!compact && summary && <p className="agent-action-confirm__summary">{summary}</p>}
      {questions.length > 0 && (
        <ul className="agent-action-confirm__questions">
          {questions.map((q, i) => (
            <li key={i}>{q}</li>
          ))}
        </ul>
      )}
      <div className="agent-action-confirm__actions">
        <button
          type="button"
          className="btn-small btn-primary"
          onClick={handleConfirm}
          disabled={disabled}
        >
          {confirmLabel}
        </button>
        <button type="button" className="btn-small" onClick={handleCancel} disabled={disabled}>
          {cancelLabel}
        </button>
      </div>
    </div>
  )
}
