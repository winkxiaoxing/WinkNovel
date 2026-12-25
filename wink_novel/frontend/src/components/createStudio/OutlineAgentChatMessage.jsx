import { useEffect, useMemo, useRef } from 'react'
import { buildOutlineChatMarkdownHtml } from '../../refineUtils'
import {
  extractWorkbenchAgentStreamTail,
  looksLikeStreamingJson,
} from '../../streamDisplayUtils'
import { extractStreamingMaintainMessage } from './outlineAgentStreamUtils'

/** 共创 Agent 流式调度 JSON（对标工作台 AgentChat） */
export function OutlineAgentJsonStreamLive({
  streamRaw = '',
  running = false,
  summary = '调度 JSON（实时）',
}) {
  const ref = useRef(null)
  const jsonTail = extractWorkbenchAgentStreamTail(streamRaw)
  const visible = running && jsonTail.trim().length > 0
    && (looksLikeStreamingJson(jsonTail) || jsonTail.toLowerCase().includes('workbench-agent'))

  useEffect(() => {
    if (!visible || !ref.current) return
    ref.current.scrollTop = ref.current.scrollHeight
  }, [jsonTail, visible])

  if (!visible) return null

  return (
    <details open className="agent-logic-stream__raw agent-logic-stream__raw--live">
      <summary>{summary}</summary>
      <pre ref={ref} className="agent-logic-stream__raw-pre">{jsonTail}</pre>
    </details>
  )
}

export function OutlineAgentMarkdown({ text, streaming = false }) {
  const raw = String(text || '').trim()
  const html = useMemo(() => {
    if (streaming) return ''
    return buildOutlineChatMarkdownHtml(raw)
  }, [raw, streaming])

  if (streaming) {
    if (!raw) return null
    return (
      <div className="agent-msg__markdown agent-msg__streaming-plain outline-agent-markdown">
        {raw}
      </div>
    )
  }

  if (!html) return null
  return (
    <div
      className="agent-msg__markdown markdown-body outline-agent-markdown"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

/** 大纲维护执行卡片（对标章节 Agent plan_stream） */
export function OutlineMaintainStreamCard({ message }) {
  const summaryRef = useRef(null)
  const rawRef = useRef(null)
  const thinkingRef = useRef(null)
  const running = Boolean(message.running)
  const summary = String(message.summary || '').trim()
  const streamText = String(message.streamText || '')
  const thinking = String(message.thinking || '')

  const liveSummary = useMemo(() => {
    if (summary && !running) return summary
    return extractStreamingMaintainMessage(streamText) || summary
  }, [summary, running, streamText])

  useEffect(() => {
    if (!running) return
    ;[summaryRef, rawRef, thinkingRef].forEach((ref) => {
      if (ref.current) ref.current.scrollTop = ref.current.scrollHeight
    })
  }, [liveSummary, streamText, thinking, running])

  return (
    <div className="outline-chat-maintain-card agent-msg agent-msg--tool agent-msg--plan-stream">
      <span className="agent-msg__role">{running ? '维护中' : '大纲维护'}</span>
      <div className="agent-refine-stream agent-plan-stream-card outline-maintain-card">
        <div className="agent-refine-stream__meta outline-maintain-card__meta">
          <span className="outline-maintain-card__scope">
            范围：
            <strong>{message.stageLabel || '全量维护'}</strong>
          </span>
          {message.userHint ? (
            <p className="outline-chat-maintain-hint">{message.userHint}</p>
          ) : null}
        </div>

        {thinking ? (
          <section className="outline-maintain-panel outline-maintain-panel--thinking">
            <div className="outline-maintain-panel__head">
              <span>思考过程</span>
              {running ? <span className="outline-maintain-panel__live">实时</span> : null}
            </div>
            <pre ref={thinkingRef} className="outline-maintain-panel__body">{thinking}</pre>
          </section>
        ) : null}

        {streamText ? (
          <section className="outline-maintain-panel outline-maintain-panel--raw">
            <div className="outline-maintain-panel__head">
              <span>AI 原始输出</span>
              {running ? <span className="outline-maintain-panel__live">实时</span> : null}
            </div>
            <pre ref={rawRef} className="outline-maintain-panel__body outline-maintain-panel__body--mono">{streamText}</pre>
          </section>
        ) : null}

        <section className="outline-maintain-panel outline-maintain-panel--summary">
          <div className="outline-maintain-panel__head">
            <span>{running ? 'AI 输出' : 'AI 输出'}</span>
            {running ? <span className="outline-maintain-panel__live">实时</span> : null}
          </div>
          <div ref={summaryRef} className="outline-maintain-panel__body outline-maintain-panel__body--summary">
            {liveSummary ? (
              <OutlineAgentMarkdown text={liveSummary} streaming={running} />
            ) : (
              <p className="outline-maintain-panel__placeholder">
                {running ? '正在维护大纲结构，请稍候…' : '（无说明文字）'}
              </p>
            )}
          </div>
        </section>

        {message.applied && !running && (
          <div className="agent-plan-stream__footer">
            <span className="agent-plan-stream__footer-status">✓ 已写回右侧大纲预览</span>
          </div>
        )}
        {!message.applied && !running && liveSummary && (
          <div className="agent-plan-stream__footer agent-plan-stream__footer--muted">
            <span>本轮为说明回复，未自动写回大纲</span>
          </div>
        )}
        {running && (
          <div className="agent-refine-stream__status">
            <span className="gen-spinner" aria-hidden />
            正在执行大纲维护…
          </div>
        )}
      </div>
    </div>
  )
}
