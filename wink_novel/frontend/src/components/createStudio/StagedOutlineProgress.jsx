import { useMemo, useState } from 'react'
import { OUTLINE_GENERATION_STAGES } from './outlineStageUtils'
import StagedStreamReviewModal from './StagedStreamReviewModal'

/**
 * 分步流式生成进度面板 — 实时 AI 输出 + 可点击查看完整输出
 */
export default function StagedOutlineProgress({
  stages = OUTLINE_GENERATION_STAGES,
  currentIndex = 0,
  stageStatus = {},
  streamLog = [],
  currentMessage = '',
  liveStream = null,
  stepResults = [],
  aborting = false,
  parsePhase = 'idle', // idle | running | done | aborted
  onAbort,
  onContinue,
  canContinue = false,
  onRetry,
  title = 'AI 正在分步构建大纲',
}) {
  const [reviewStep, setReviewStep] = useState(null)
  const currentStage = stages[currentIndex]
  const running = parsePhase === 'running' && Boolean(liveStream?.running)
  const showLiveStream = running && (liveStream?.thinking || liveStream?.delta)

  const statusLine = useMemo(() => {
    if (currentMessage) return currentMessage
    if (parsePhase === 'done') return '全部分步解析已完成，可在右侧预览结果'
    if (parsePhase === 'aborted') {
      return canContinue
        ? '解析已中断，可继续从上次进度接着解析'
        : '解析已中断'
    }
    if (parsePhase === 'running' && currentStage) return `正在处理：${currentStage.title}`
    return '准备中…'
  }, [currentMessage, parsePhase, canContinue, currentStage])

  const headTitle = useMemo(() => {
    if (parsePhase === 'done') return '分步解析已完成'
    if (parsePhase === 'aborted') return '分步解析已中断'
    if (parsePhase === 'running') return title
    return title
  }, [parsePhase, title])

  const rootClass = [
    'staged-outline-progress',
    parsePhase === 'running' ? 'is-running' : '',
    parsePhase === 'done' ? 'is-done' : '',
    parsePhase === 'aborted' ? 'is-aborted' : '',
  ].filter(Boolean).join(' ')

  return (
    <div className={rootClass}>
      <div className="staged-outline-progress-head">
        <div className={`create-generating-orb staged-outline-progress-orb${running ? '' : ' is-static'}`} aria-hidden>
          {parsePhase === 'done' ? (
            <span className="staged-outline-progress-done-icon">✓</span>
          ) : parsePhase === 'aborted' ? (
            <span className="staged-outline-progress-done-icon is-warn">⏸</span>
          ) : (
            <>
              <span className="create-generating-ring" />
              <span className="create-generating-core">✦</span>
            </>
          )}
        </div>
        <div className="staged-outline-progress-status">
          <h3 className="staged-outline-progress-title">{headTitle}</h3>
          <p className="staged-outline-progress-current" aria-live="polite">
            {statusLine}
          </p>
        </div>
        <div className="staged-outline-progress-actions">
          {running && onAbort && (
            <button type="button" className="btn-ghost staged-outline-abort-btn" onClick={onAbort} disabled={aborting}>
              {aborting ? '中断中…' : '中断生成'}
            </button>
          )}
          {!running && parsePhase === 'aborted' && canContinue && onContinue && (
            <button type="button" className="btn-primary" onClick={onContinue} disabled={aborting}>
              继续解析
            </button>
          )}
          {!running && onRetry && (
            <button type="button" className="btn-ghost" onClick={onRetry}>
              从当前步重试
            </button>
          )}
        </div>
      </div>

      <div className="staged-outline-pipeline" aria-label="生成步骤">
        {stages.map((s, i) => {
          let status = stageStatus[s.id]
          if (!status) {
            if (parsePhase === 'done') status = 'done'
            else status = i < currentIndex ? 'done' : i === currentIndex ? 'running' : 'pending'
          }
          if (parsePhase !== 'running' && status === 'running') {
            status = parsePhase === 'aborted' ? 'aborted' : 'done'
          }
          const archived = stepResults.find((r) => r.stageId === s.id)
          return (
            <button
              key={s.id}
              type="button"
              className={`staged-outline-step staged-outline-step--${status}${archived ? ' staged-outline-step--clickable' : ''}`}
              onClick={() => archived && setReviewStep(archived)}
              disabled={!archived}
              title={archived ? '点击查看本步 AI 完整输出' : undefined}
            >
              <span className="staged-outline-step-icon" aria-hidden>{s.icon}</span>
              <span className="staged-outline-step-text">
                <span className="staged-outline-step-title">{s.title}</span>
                <span className="staged-outline-step-desc">{s.desc}</span>
              </span>
              <span className="staged-outline-step-badge">
                {status === 'done' ? '✓' : status === 'warn' ? '⚠' : status === 'aborted' ? '⏸' : status === 'running' ? '…' : status === 'error' ? '!' : ''}
              </span>
            </button>
          )
        })}
      </div>

      {stepResults.length > 0 && (
        <div className="staged-outline-step-results" aria-label="分步结果">
          <p className="staged-outline-step-results-hint">点击下方卡片或步骤块，可查看该步 AI 完整输出</p>
          {stepResults.map((r) => (
            <button
              key={r.stageId}
              type="button"
              className="staged-outline-step-result-card staged-outline-step-result-card--clickable"
              onClick={() => setReviewStep(r)}
            >
              <div className="staged-outline-step-result-head">
                <strong>{r.title}</strong>
                {r.fallback && <span className="staged-outline-step-result-warn">已降级保存</span>}
                {r.fields?.length > 0 && (
                  <span className="staged-outline-step-result-fields">已写入：{r.fields.join('、')}</span>
                )}
                <span className="staged-outline-step-result-link">查看完整输出 →</span>
              </div>
              {r.message && <p className="staged-outline-step-result-msg">{r.message}</p>}
            </button>
          ))}
        </div>
      )}

      {showLiveStream && (
        <div className="staged-outline-live-stream is-running">
          <div className="staged-outline-live-stream-head">
            <span>AI 实时输出 · {currentStage?.title || ''}</span>
            <span className="staged-outline-live-badge">生成中</span>
          </div>
          {liveStream?.thinking && (
            <pre className="staged-outline-live-thinking">{liveStream.thinking}</pre>
          )}
          {liveStream?.delta && (
            <pre className="staged-outline-live-delta">{liveStream.delta}</pre>
          )}
        </div>
      )}

      <div className="create-generating-log staged-outline-log" aria-label="流式日志">
        {streamLog.length === 0 ? (
          <div className="create-generating-log-entry is-latest">
            <span className="create-generating-log-dot" aria-hidden />
            <span>{parsePhase === 'running' ? '等待 AI 响应…' : '暂无日志'}</span>
          </div>
        ) : (
          streamLog.map((l, i) => (
            <div
              key={i}
              className={`create-generating-log-entry${i === streamLog.length - 1 ? ' is-latest' : ''}`}
            >
              <span className="create-generating-log-dot" aria-hidden />
              <span>{l}</span>
            </div>
          ))
        )}
      </div>

      <StagedStreamReviewModal
        open={Boolean(reviewStep)}
        step={reviewStep}
        onClose={() => setReviewStep(null)}
      />
    </div>
  )
}
