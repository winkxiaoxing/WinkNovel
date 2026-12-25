import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { buildChatMarkdownHtml } from '../../refineUtils'
import {
  extractWorkbenchAgentStreamTail,
  looksLikeStreamingJson,
  resolveWorkspaceStreamDisplay,
} from '../../streamDisplayUtils'
import { resolveTracePatchSuggestSuggestions } from '../../workbenchAgentUtils'

function AgentTypingIndicator({ thinking = '' }) {
  const hint = String(thinking || '').trim()
  return (
    <div className="agent-msg__typing-wrap">
      {hint ? (
        <p className="agent-msg__typing-thinking">{hint}</p>
      ) : (
        <p className="agent-msg__typing-label">AI 正在输入</p>
      )}
      <span className="agent-chat-typing" aria-hidden>
        <i />
        <i />
        <i />
      </span>
    </div>
  )
}

function AgentMarkdownBubble({ text, streaming = false }) {
  const raw = String(text || '').trim()
  const html = useMemo(() => {
    if (streaming) return ''
    return buildChatMarkdownHtml(text)
  }, [text, streaming])
  if (streaming) {
    if (!raw) return null
    return (
      <div className="agent-msg__markdown agent-msg__streaming-plain">
        {raw}
      </div>
    )
  }
  if (!html) return null
  return (
    <div
      className="agent-msg__markdown markdown-body"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

/** 工作空间流式气泡正文：流式阶段用纯文本，完成后 Markdown 渲染 */
function AgentStreamMarkdownBody({ text, className = '', bodyRef, emptyLabel = '', streaming = false }) {
  const raw = String(text || '').trim()
  const html = useMemo(() => {
    if (streaming) return ''
    if (raw) return buildChatMarkdownHtml(raw)
    if (emptyLabel) return buildChatMarkdownHtml(`*${emptyLabel}*`)
    return ''
  }, [raw, emptyLabel, streaming])

  if (streaming) {
    if (!raw && !emptyLabel) return null
    return (
      <div
        ref={bodyRef}
        className={`agent-logic-stream__body agent-msg__markdown agent-msg__streaming-plain ${className}`.trim()}
      >
        {raw || emptyLabel}
      </div>
    )
  }

  if (!html) return null
  return (
    <div
      ref={bodyRef}
      className={`agent-logic-stream__body agent-msg__markdown markdown-body ${className}`.trim()}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

function AgentStatusBar({ status }) {
  if (!status?.label) return null
  return (
    <div className={`agent-chat__status-bar${status.running ? ' is-running' : ''}`}>
      <span className="agent-chat__status-dot" aria-hidden />
      <span className="agent-chat__status-label">{status.label}</span>
      {status.detail && (
        <span className="agent-chat__status-detail">{status.detail}</span>
      )}
    </div>
  )
}

/** 状态追踪 / 记忆系统：分析完成后的高亮确认落盘条 */
function AgentApplyConfirmBar({
  label,
  hint,
  applyBusy = false,
  busyLabel = '落盘中…',
  onApply,
}) {
  const barRef = useRef(null)

  useEffect(() => {
    const el = barRef.current
    if (!el) return undefined
    const timer = window.setTimeout(() => {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
    }, 120)
    return () => window.clearTimeout(timer)
  }, [])

  return (
    <div
      ref={barRef}
      className="agent-apply-confirm"
      role="region"
      aria-label="待确认落盘"
    >
      <span className="agent-apply-confirm__badge" aria-hidden>
        待确认
      </span>
      <button
        type="button"
        className="gen-btn gen-btn--primary agent-apply-confirm__btn"
        disabled={applyBusy}
        onClick={onApply}
      >
        {applyBusy ? busyLabel : label}
      </button>
      {hint && (
        <span className="agent-apply-confirm__hint">{hint}</span>
      )}
    </div>
  )
}

function resolveLiveStreamText(streamText, kind, running, emptyLabel, streamDisplay = '') {
  return resolveWorkspaceStreamDisplay({
    streamText,
    streamDisplay,
    kind,
    running,
    emptyLabel,
  })
}

/** 流式进行中：实时展示原始 JSON 增量 */
function StreamRawOutputLive({ streamText, running, summary = '原始 JSON（实时）' }) {
  const ref = useRef(null)
  const text = String(streamText || '')
  const visible = running && text.trim().length > 0
    && (looksLikeStreamingJson(text) || text.toLowerCase().includes('workbench-agent'))

  useEffect(() => {
    if (!visible || !ref.current) return
    ref.current.scrollTop = ref.current.scrollHeight
  }, [text, visible])

  if (!visible) return null

  return (
    <details open className="agent-logic-stream__raw agent-logic-stream__raw--live">
      <summary>{summary}</summary>
      <pre ref={ref} className="agent-logic-stream__raw-pre">{text}</pre>
    </details>
  )
}

function LogicStreamMessage({ message }) {
  const bodyRef = useRef(null)
  const showSummary = Boolean(message.logicSummary) && !message.running
  const displayText = showSummary
    ? message.logicSummary
    : resolveLiveStreamText(
      message.streamText,
      'logic',
      message.running,
      message.running ? '等待检验输出…' : '（无内容）',
      message.streamDisplay,
    )

  useEffect(() => {
    if (!message.running || !bodyRef.current) return
    bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [message.streamText, message.streamDisplay, message.logicSummary, message.running])

  const chapterLabel = message.chapterNum != null ? `第 ${message.chapterNum} 章` : '本章'

  return (
    <div className="agent-msg agent-msg--tool agent-msg--logic-stream">
      <span className="agent-msg__role">{message.running ? '检验中' : '逻辑检验'}</span>
      <div className="agent-logic-stream">
        <div className="agent-logic-stream__meta">
          <span>
            章节：
            <strong>{chapterLabel}</strong>
          </span>
          {message.thinking && message.running && (
            <span className="agent-logic-stream__thinking">{message.thinking}</span>
          )}
        </div>
        <StreamRawOutputLive streamText={message.streamText} running={message.running} />
        {showSummary && message.streamText && message.streamText !== displayText && (
          <details className="agent-logic-stream__raw">
            <summary>查看原始输出</summary>
            <AgentStreamMarkdownBody
              text={message.streamText}
              className="agent-logic-stream__body--raw"
            />
          </details>
        )}
        <AgentStreamMarkdownBody
          bodyRef={bodyRef}
          text={displayText}
          streaming={message.running}
          className={showSummary ? 'agent-logic-stream__body--summary' : ''}
          emptyLabel={message.running ? '等待检验输出…' : '（无内容）'}
        />
        {message.running && (
          <div className="agent-logic-stream__status">
            <span className="gen-spinner" aria-hidden />
            正在逻辑检验…
          </div>
        )}
      </div>
    </div>
  )
}

function StateStreamMessage({ message }) {
  const bodyRef = useRef(null)
  const showSummary = Boolean(message.stateSummary) && !message.running
  const displayText = showSummary
    ? message.stateSummary
    : resolveLiveStreamText(
      message.streamText,
      'state',
      message.running,
      message.running ? '等待状态更新输出…' : '（无内容）',
      message.streamDisplay,
    )

  useEffect(() => {
    if (!message.running || !bodyRef.current) return
    bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [message.streamText, message.streamDisplay, message.stateSummary, message.running])

  const chapterLabel = message.chapterNum != null ? `第 ${message.chapterNum} 章` : '本章'
  const userHint = String(message.userHint || '').trim()

  return (
    <div className="agent-msg agent-msg--tool agent-msg--state-stream">
      <span className="agent-msg__role">{message.running ? '更新中' : '状态更新'}</span>
      <div className="agent-refine-stream agent-state-stream-card">
        <div className="agent-refine-stream__meta">
          <span>
            章节：
            <strong>{chapterLabel}</strong>
          </span>
          {userHint && (
            <ScrollableUserHint text={userHint} classPrefix="agent-refine-stream" />
          )}
          {message.thinking && message.running && (
            <span className="agent-logic-stream__thinking">{message.thinking}</span>
          )}
        </div>
        <StreamRawOutputLive streamText={message.streamText} running={message.running} />
        {showSummary && message.streamText && message.streamText !== displayText && (
          <details className="agent-logic-stream__raw">
            <summary>查看原始输出</summary>
            <AgentStreamMarkdownBody
              text={message.streamText}
              className="agent-logic-stream__body--raw"
            />
          </details>
        )}
        <AgentStreamMarkdownBody
          bodyRef={bodyRef}
          text={displayText}
          streaming={message.running}
          className={`agent-refine-stream__body${showSummary ? ' agent-logic-stream__body--summary' : ''}`}
          emptyLabel={message.running ? '等待状态更新输出…' : '（无内容）'}
        />
        {message.running && (
          <div className="agent-refine-stream__status">
            <span className="gen-spinner" aria-hidden />
            正在更新状态记忆…
          </div>
        )}
      </div>
    </div>
  )
}

function EntityEnrichStreamMessage({ message, onApply, applyBusy }) {
  const bodyRef = useRef(null)
  const running = !!message.running
  const showSummary = Boolean(message.enrichSummary) && !running
  const displayText = showSummary
    ? message.enrichSummary
    : resolveLiveStreamText(
      message.streamText,
      'entity_enrich',
      running,
      running ? '等待补全分析输出…' : '（无内容）',
      message.streamDisplay,
    )
  const applied = !!message.applied

  useEffect(() => {
    if (!message.running || !bodyRef.current) return
    bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [message.streamText, message.streamDisplay, message.enrichSummary, message.running])

  const entityLabel = message.entityName || message.entityId || '当前实体'
  const userHint = String(message.userHint || '').trim()

  return (
    <div className="agent-msg agent-msg--tool agent-msg--entity-enrich-stream">
      <span className="agent-msg__role">{message.running ? '分析中' : '实体补全分析'}</span>
      <div className="agent-logic-stream agent-entity-enrich-stream">
        <div className="agent-logic-stream__meta">
          <span>
            实体：
            <strong>{entityLabel}</strong>
          </span>
          {userHint && (
            <ScrollableUserHint text={userHint} classPrefix="agent-logic-stream" />
          )}
          {message.thinking && message.running && (
            <span className="agent-logic-stream__thinking">{message.thinking}</span>
          )}
        </div>
        <StreamRawOutputLive streamText={message.streamText} running={message.running} />
        {showSummary && message.streamText && message.streamText !== displayText && (
          <details className="agent-logic-stream__raw">
            <summary>查看原始输出</summary>
            <AgentStreamMarkdownBody
              text={message.streamText}
              className="agent-logic-stream__body--raw"
            />
          </details>
        )}
        <AgentStreamMarkdownBody
          bodyRef={bodyRef}
          text={displayText}
          streaming={message.running}
          className={showSummary ? 'agent-logic-stream__body--summary' : ''}
          emptyLabel={message.running ? '等待补全分析输出…' : '（无内容）'}
        />
        {!running && displayText && !applied && onApply && (
          <AgentApplyConfirmBar
            label="确认落盘"
            hint={`将写入「${entityLabel}」实体卡片。落盘以当前中间栏选中实体为准；若已切换实体，请先切回或重新分析。`}
            applyBusy={applyBusy}
            onApply={() => onApply(message.id, message)}
          />
        )}
        {!running && applied && (
          <div className="agent-trace-patch-suggest__empty">
            {message.appliedCount
              ? `✓ 已落盘 ${message.appliedCount} 个字段`
              : '✓ 已落盘'}
          </div>
        )}
        {running && (
          <div className="agent-logic-stream__status">
            <span className="gen-spinner" aria-hidden />
            正在分析实体字段…
          </div>
        )}
      </div>
    </div>
  )
}

function EntityPatchStreamMessage({ message }) {
  const displayText = message.patchSummary
    || message.streamText
    || (message.running ? '正在写入实体卡片…' : '（无内容）')

  const entityLabel = message.entityName || message.entityId || '当前实体'

  return (
    <div className="agent-msg agent-msg--tool agent-msg--entity-patch-stream">
      <span className="agent-msg__role">{message.running ? '写入中' : '实体补全'}</span>
      <div className="agent-refine-stream agent-entity-patch-stream">
        <div className="agent-refine-stream__meta">
          <span>
            实体：
            <strong>{entityLabel}</strong>
          </span>
        </div>
        <AgentStreamMarkdownBody
          text={displayText}
          streaming={message.running}
          className="agent-refine-stream__body"
          emptyLabel={message.running ? '正在写入实体卡片…' : '（无内容）'}
        />
        {message.running && (
          <div className="agent-refine-stream__status">
            <span className="gen-spinner" aria-hidden />
            正在落盘实体字段…
          </div>
        )}
      </div>
    </div>
  )
}

function TracePatchSuggestStreamMessage({ message, onApply, applyBusy }) {
  const bodyRef = useRef(null)
  const running = !!message.running
  const suggestions = useMemo(
    () => resolveTracePatchSuggestSuggestions(message),
    [message],
  )
  const applied = !!message.applied

  useEffect(() => {
    if (!running || !bodyRef.current) return
    bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [message.streamText, message.streamDisplay, running])

  const chapterLabel = message.chapterNum != null ? `第 ${message.chapterNum} 章` : '本章'
  const userHint = String(message.userHint || '').trim()

  return (
    <div className="agent-msg agent-msg--tool agent-msg--trace-patch-suggest">
      <span className="agent-msg__role">{running ? '生成补录建议中' : '追踪补录建议'}</span>
      <div className="agent-logic-stream agent-trace-patch-suggest">
        <div className="agent-logic-stream__meta">
          <span>
            章节：
            <strong>{chapterLabel}</strong>
          </span>
          {!running && !applied && (
            <span className="agent-trace-patch-suggest__count">
              共 <strong>{suggestions.length}</strong> 项建议
            </span>
          )}
          {applied && (
            <span className="agent-trace-patch-suggest__count agent-trace-patch-suggest__count--applied">
              已落盘 {message.appliedCount ?? suggestions.length} 项
            </span>
          )}
          {userHint && <ScrollableUserHint text={userHint} classPrefix="agent-logic-stream" />}
          {message.thinking && running && (
            <span className="agent-logic-stream__thinking">{message.thinking}</span>
          )}
        </div>
        <StreamRawOutputLive streamText={message.streamText} running={running} />
        <AgentStreamMarkdownBody
          bodyRef={bodyRef}
          text={resolveLiveStreamText(
            message.streamText,
            'trace_patch',
            running,
            running ? '等待补录建议输出…' : '',
            message.streamDisplay,
          )}
          streaming={running}
          emptyLabel={running ? '等待补录建议输出…' : ''}
        />
        {!running && suggestions.length > 0 && (
          <div className="agent-trace-patch-suggest__list">
            {suggestions.map((s, i) => {
              const target = String(s?.target || '').trim()
              const op = String(s?.op || 'set').trim()
              const reason = String(s?.reason || '').trim()
              const priority = String(s?.priority || 'medium').trim()
              let valuePreview = ''
              try {
                if (s?.value == null) {
                  valuePreview = '（空）'
                } else if (typeof s.value === 'string') {
                  valuePreview = s.value
                } else {
                  valuePreview = JSON.stringify(s.value, null, 2)
                }
              } catch {
                valuePreview = String(s?.value || '')
              }
              return (
                <article
                  key={`patch-suggest-${i}`}
                  className={`agent-trace-patch-suggest__item agent-trace-patch-suggest__item--${priority}`}
                >
                  <header className="agent-trace-patch-suggest__item-head">
                    <span className="agent-trace-patch-suggest__badge agent-trace-patch-suggest__badge--op">{op}</span>
                    <code className="agent-trace-patch-suggest__target">{target || '(target 缺失)'}</code>
                    <span className={`agent-trace-patch-suggest__badge agent-trace-patch-suggest__badge--prio agent-trace-patch-suggest__badge--prio-${priority}`}>{priority}</span>
                  </header>
                  {typeof s?.value === 'string' ? (
                    <AgentStreamMarkdownBody
                      text={valuePreview}
                      className="agent-trace-patch-suggest__value agent-trace-patch-suggest__value--md"
                    />
                  ) : (
                    <pre className="agent-trace-patch-suggest__value">{valuePreview}</pre>
                  )}
                  {reason && (
                    <p className="agent-trace-patch-suggest__reason">
                      <em>正文依据</em>
                      {reason}
                    </p>
                  )}
                </article>
              )
            })}
          </div>
        )}
        {!running && suggestions.length > 0 && !applied && onApply && (
          <AgentApplyConfirmBar
            label={`确认落盘（${suggestions.length} 项）`}
            hint={`点击后将以上述结构化建议写入第 ${message.chapterNum} 章 state_traces。`}
            applyBusy={applyBusy}
            onApply={() => onApply(message.id, suggestions, message.chapterNum)}
          />
        )}
        {!running && suggestions.length === 0 && (
          <div className="agent-trace-patch-suggest__empty">
            无可执行的结构化补录建议。可在原始输出查看分析说明，或重新让 Agent 生成。
          </div>
        )}
        {running && (
          <div className="agent-logic-stream__status">
            <span className="gen-spinner" aria-hidden />
            正在对照正文生成补录建议…
          </div>
        )}
      </div>
    </div>
  )
}

function TraceReviewStreamMessage({ message }) {
  const bodyRef = useRef(null)
  const showSummary = Boolean(message.reviewSummary) && !message.running
  const displayText = showSummary
    ? message.reviewSummary
    : resolveLiveStreamText(
      message.streamText,
      'trace',
      message.running,
      message.running ? '等待审阅输出…' : '（无内容）',
      message.streamDisplay,
    )

  useEffect(() => {
    if (!message.running || !bodyRef.current) return
    bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [message.streamText, message.streamDisplay, message.reviewSummary, message.running])

  const chapterLabel = message.chapterNum != null ? `第 ${message.chapterNum} 章` : '本章'
  const userHint = String(message.userHint || '').trim()

  return (
    <div className="agent-msg agent-msg--tool agent-msg--trace-review-stream">
      <span className="agent-msg__role">{message.running ? '审阅中' : '追踪审阅'}</span>
      <div className="agent-logic-stream agent-trace-review-stream">
        <div className="agent-logic-stream__meta">
          <span>
            章节：
            <strong>{chapterLabel}</strong>
          </span>
          {userHint && (
            <ScrollableUserHint text={userHint} classPrefix="agent-logic-stream" />
          )}
          {message.thinking && message.running && (
            <span className="agent-logic-stream__thinking">{message.thinking}</span>
          )}
        </div>
        <StreamRawOutputLive streamText={message.streamText} running={message.running} />
        {showSummary && message.streamText && message.streamText !== displayText && (
          <details className="agent-logic-stream__raw">
            <summary>查看原始输出</summary>
            <AgentStreamMarkdownBody
              text={message.streamText}
              className="agent-logic-stream__body--raw"
            />
          </details>
        )}
        <AgentStreamMarkdownBody
          bodyRef={bodyRef}
          text={displayText}
          streaming={message.running}
          className={showSummary ? 'agent-logic-stream__body--summary' : ''}
          emptyLabel={message.running ? '等待审阅输出…' : '（无内容）'}
        />
        {message.running && (
          <div className="agent-logic-stream__status">
            <span className="gen-spinner" aria-hidden />
            正在审阅状态追踪…
          </div>
        )}
        {!message.running && (
          <p className="agent-trace-review-stream__next-hint">
            审阅仅分析不写库。若要落盘补录，请点上方「补录建议」或输入「补录」，在工作空间气泡中确认后落盘。
          </p>
        )}
      </div>
    </div>
  )
}

const REFINE_HINT_SCROLL_THRESHOLD = 120

function ScrollableUserHint({
  text,
  label = '本次要求',
  scrollThreshold = REFINE_HINT_SCROLL_THRESHOLD,
  classPrefix = 'agent-refine-stream',
}) {
  const userHint = String(text || '').trim()
  if (!userHint) return null

  const useScrollBox = userHint.length > scrollThreshold || userHint.split('\n').length > 5

  if (!useScrollBox) {
    return (
      <span className={`${classPrefix}__hint`}>
        {label}：
        {userHint}
      </span>
    )
  }

  return (
    <div className={`${classPrefix}__hint-block`}>
      <span className={`${classPrefix}__hint-label`}>{label}</span>
      <div className={`${classPrefix}__hint-viewport`}>
        <pre className={`${classPrefix}__hint-body`}>{userHint}</pre>
      </div>
    </div>
  )
}

function PlanStreamMessage({ message }) {
  const bodyRef = useRef(null)
  const showSummary = Boolean(message.planSummary) && !message.running
  const displayText = showSummary
    ? message.planSummary
    : resolveLiveStreamText(
      message.streamText,
      'plan',
      message.running,
      message.running ? '等待规划输出…' : '（无内容）',
      message.streamDisplay,
    )

  useEffect(() => {
    if (!message.running || !bodyRef.current) return
    bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [message.streamText, message.streamDisplay, message.planSummary, message.running])

  const userHint = String(message.userHint || '').trim()
  const isStructure = message.planScope === 'structure'
  const scopeLabel = message.scopeLabel
    || (message.chapterNum != null ? `第 ${message.chapterNum} 章` : (isStructure ? '全卷结构' : '本章'))
  const roleLabel = message.running
    ? (isStructure ? '结构规划中' : '规划中')
    : (isStructure ? '结构规划结果' : '规划结果')
  const statusLabel = isStructure ? '正在执行结构规划…' : '正在生成剧情规划…'

  return (
    <div className="agent-msg agent-msg--tool agent-msg--plan-stream">
      <span className="agent-msg__role">{roleLabel}</span>
      <div className="agent-refine-stream agent-plan-stream-card">
        <div className="agent-refine-stream__meta">
          <span>
            {isStructure ? '范围：' : '章节：'}
            <strong>{scopeLabel}</strong>
          </span>
          {userHint && (
            <ScrollableUserHint text={userHint} classPrefix="agent-refine-stream" />
          )}
          {message.thinking && message.running && (
            <span className="agent-plan-stream__thinking">{message.thinking}</span>
          )}
        </div>
        <StreamRawOutputLive streamText={message.streamText} running={message.running} />
        {showSummary && message.streamText && message.streamText !== displayText && (
          <details className="agent-logic-stream__raw">
            <summary>查看原始输出</summary>
            <AgentStreamMarkdownBody
              text={message.streamText}
              className="agent-logic-stream__body--raw"
            />
          </details>
        )}
        <AgentStreamMarkdownBody
          bodyRef={bodyRef}
          text={displayText}
          streaming={message.running}
          className={`agent-refine-stream__body${showSummary ? ' agent-logic-stream__body--summary' : ''}`}
          emptyLabel={message.running ? '等待规划输出…' : '（无内容）'}
        />
        {message.applied && !message.running && (
          <div className="agent-plan-stream__footer">
            <span className="agent-plan-stream__footer-status">
              ✓ 已写回
              {isStructure ? ' · 卷/块结构' : ' · 规划卡'}
            </span>
            {message.done && Array.isArray(message.actions) && message.actions.length > 0 && (
              message.actions.map((a, i) => (
                <button
                  key={i}
                  type="button"
                  className="agent-plan-stream__footer-link"
                  onClick={a.onClick}
                  disabled={a.disabled}
                >
                  {a.label}
                </button>
              ))
            )}
          </div>
        )}
        {!message.applied && message.frozen && isStructure && !message.running && (
          <div className="agent-plan-stream__footer agent-plan-stream__footer--muted">
            <span>讨论回复，未写回</span>
          </div>
        )}
        {message.running && (
          <div className="agent-refine-stream__status">
            <span className="gen-spinner" aria-hidden />
            {statusLabel}
          </div>
        )}
      </div>
    </div>
  )
}

function RefineStreamMessage({ message }) {
  const bodyRef = useRef(null)
  useEffect(() => {
    if (!message.running || !bodyRef.current) return
    bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [message.streamText, message.running])

  const promptLabel = message.promptLabel || '未配置'
  const userHint = String(message.userHint || '').trim()

  return (
    <div className="agent-msg agent-msg--tool agent-msg--refine-stream">
      <span className="agent-msg__role">{message.running ? '润色中' : '润色稿'}</span>
      <div className="agent-refine-stream">
        <div className="agent-refine-stream__meta">
          <span>
            系统提示词：
            <strong>{promptLabel}</strong>
            {message.promptSource && (
              <span className="agent-refine-stream__source">（{message.promptSource}）</span>
            )}
          </span>
          {userHint && (
            <ScrollableUserHint text={userHint} classPrefix="agent-refine-stream" />
          )}
        </div>
        <AgentStreamMarkdownBody
          bodyRef={bodyRef}
          text={resolveLiveStreamText(
            message.streamText,
            'refine',
            message.running,
            message.running ? '等待润色输出…' : '（无内容）',
            message.streamDisplay,
          )}
          streaming={message.running}
          className="agent-refine-stream__body"
          emptyLabel={message.running ? '等待润色输出…' : '（无内容）'}
        />
        {message.running && (
          <div className="agent-refine-stream__status">
            <span className="gen-spinner" aria-hidden />
            正在润色…
          </div>
        )}
        {message.done && !message.running && Array.isArray(message.actions) && message.actions.length > 0 && (
          <div className="agent-msg__actions agent-refine-stream__actions">
            {message.actions.map((a, i) => (
              <button
                key={i}
                type="button"
                onClick={a.onClick}
                disabled={a.disabled}
              >
                {a.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function ResultMessage({ message }) {
  const [expanded, setExpanded] = useState(false)
  const showExpand = Boolean(
    message.fullContent
    && String(message.fullContent).length > String(message.content || '').length,
  )
  const body = expanded && message.fullContent ? message.fullContent : message.content
  return (
    <div className="agent-msg agent-msg--tool agent-msg--result">
      <span className="agent-msg__role">{message.title || '系统输出'}</span>
      <div className="agent-msg__bubble agent-msg__bubble--result">
        {body}
        {showExpand && (
          <button
            type="button"
            className="agent-msg__expand-btn"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? '收起' : '展开全文'}
          </button>
        )}
        {Array.isArray(message.actions) && message.actions.length > 0 && (
          <div className="agent-msg__actions">
            {message.actions.map((a, i) => (
              <button
                key={i}
                type="button"
                onClick={a.onClick}
                disabled={a.disabled}
              >
                {a.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

const SCROLL_PIN_THRESHOLD = 72

const AGENT_COMPOSER_HEIGHT_KEY = 'winknovel-agent-composer-height'
const AGENT_COMPOSER_HEIGHT_DEFAULT = 300
const AGENT_COMPOSER_HEIGHT_MIN = 168
const AGENT_COMPOSER_MESSAGES_MIN = 120
const AGENT_COMPOSER_RESIZER_SIZE = 8

function readAgentComposerHeight() {
  try {
    const n = Number(localStorage.getItem(AGENT_COMPOSER_HEIGHT_KEY))
    if (n >= AGENT_COMPOSER_HEIGHT_MIN && n <= 900) return Math.round(n)
  } catch {
    /* ignore */
  }
  return AGENT_COMPOSER_HEIGHT_DEFAULT
}

function clampComposerHeight(next, containerHeight) {
  const maxH = containerHeight - AGENT_COMPOSER_MESSAGES_MIN - AGENT_COMPOSER_RESIZER_SIZE
  return Math.max(
    AGENT_COMPOSER_HEIGHT_MIN,
    Math.min(maxH > AGENT_COMPOSER_HEIGHT_MIN ? maxH : AGENT_COMPOSER_HEIGHT_MIN, Math.round(next)),
  )
}

function startComposerResize({ onMove, onEnd }) {
  let active = true
  const onMouseMove = (ev) => onMove(ev)
  const cleanup = (commit = false) => {
    if (!active) return
    active = false
    document.body.classList.remove('agent-chat-composer-resizing')
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    document.removeEventListener('mousemove', onMouseMove)
    document.removeEventListener('mouseup', onMouseUp)
    if (commit) onEnd?.()
  }
  const onMouseUp = () => cleanup(true)

  document.body.classList.add('agent-chat-composer-resizing')
  document.body.style.cursor = 'row-resize'
  document.body.style.userSelect = 'none'
  document.addEventListener('mousemove', onMouseMove)
  document.addEventListener('mouseup', onMouseUp)
  return cleanup
}

const TOOLBAR_ICONS = {
  'refine-prompt': (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1.5l1.2 3.6L13 6.2l-3.2 1.1L8 11l-1.2-3.7L3.5 6.2l3.3-1.1L8 1.5z" fill="currentColor" opacity="0.9" />
      <path d="M12.5 9.5l.6 1.8 1.9.6-1.9.7-.6 1.8-.6-1.8-1.9-.7 1.9-.6.6-1.8z" fill="currentColor" opacity="0.55" />
    </svg>
  ),
  'writer-prompt': (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M11.2 1.8a1.1 1.1 0 0 1 1.5 0l1.5 1.5a1.1 1.1 0 0 1 0 1.5L5.8 13.2 2 14l.8-3.8L11.2 1.8z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  ),
  'neighbor-context': (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect x="1.5" y="4" width="5.5" height="5.5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <rect x="9" y="6.5" width="5.5" height="5.5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M4.25 9.5h2.5M9 8.25v2.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  ),
}

function ComposerSectionLabel({ children }) {
  return <div className="agent-chat__section-label">{children}</div>
}

function ConfigChip({ item }) {
  const icon = item.icon || TOOLBAR_ICONS[item.key]
  return (
    <button
      type="button"
      className={`agent-chat__config-chip${item.active ? ' is-active' : ''}${item.disabled ? ' is-disabled' : ''}`}
      onClick={item.onClick}
      disabled={item.disabled}
      title={item.title || item.meta || item.label}
    >
      <span className="agent-chat__config-chip-head">
        {icon ? <span className="agent-chat__config-chip-icon">{icon}</span> : null}
        <span className="agent-chat__config-chip-label">{item.label}</span>
        <svg className="agent-chat__config-chip-chevron" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 4.5L6 7.5L9 4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      {item.meta && (
        <span className="agent-chat__config-chip-meta">{item.meta}</span>
      )}
    </button>
  )
}

function QuickChip({ item, onClick }) {
  return (
    <button
      type="button"
      className="agent-chat__quick-chip"
      disabled={item.disabled}
      onClick={onClick}
      title={item.title || item.prompt || item.label}
    >
      {item.icon ? (
        <span className="agent-chat__quick-chip-icon" aria-hidden="true">{item.icon}</span>
      ) : null}
      <span className="agent-chat__quick-chip-label">{item.label}</span>
    </button>
  )
}

/**
 * Cursor 风格 Agent 对话栏
 * - 顶部固定区：意图路由 / 步骤 / 待确认操作（不随对话滚动消失）
 * - 中间滚动区：仅对话消息
 * - 智能滚动：用户上滑阅读历史时不强制跳到底部
 */
export default function AgentChat({
  title = 'AI 助手',
  subtitle,
  quickActions = [],
  onQuickAction,
  modes = [],
  mode,
  onModeChange,
  messages = [],
  inputValue,
  setInputValue,
  onSend,
  sending = false,
  onStop,
  onClearHistory,
  statusBar = null,
  placeholder = '与 AI 对话…（Enter 发送，Shift+Enter 换行）',
  emptyHint,
  actionConfirm = null,
  inputToolbarItems = [],
  inputPopover = null,
  sendDisabled = false,
  sendDisabledReason = '',
  onApplyTracePatchSuggestion,
  tracePatchApplyBusyId = '',
  onApplyEntityEnrichSuggestion,
  entityPatchApplyBusyId = '',
  /** 外部递增后聚焦输入框（如中栏快捷指令填入） */
  inputFocusNonce = 0,
}) {
  const messagesRef = useRef(null)
  const taRef = useRef(null)
  const bodySplitRef = useRef(null)
  const stickBottomRef = useRef(true)
  const forceScrollRef = useRef(false)
  const composerHeightRef = useRef(readAgentComposerHeight())
  const resizeCleanupRef = useRef(null)
  const [showScrollBtn, setShowScrollBtn] = useState(false)
  const [composerHeight, setComposerHeight] = useState(readAgentComposerHeight)
  const [internalInput, setInternalInput] = useState('')
  const value = inputValue !== undefined ? inputValue : internalInput
  const setValue = setInputValue || setInternalInput

  const isNearBottom = useCallback(() => {
    const el = messagesRef.current
    if (!el) return true
    return el.scrollHeight - el.scrollTop - el.clientHeight <= SCROLL_PIN_THRESHOLD
  }, [])

  const scrollToBottom = useCallback((behavior = 'smooth') => {
    const el = messagesRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior })
    stickBottomRef.current = true
    setShowScrollBtn(false)
  }, [])

  const handleMessagesScroll = useCallback(() => {
    const pinned = isNearBottom()
    stickBottomRef.current = pinned
    setShowScrollBtn(!pinned)
  }, [isNearBottom])

  // 仅对话区智能滚动：状态卡/步骤更新不再触发回底
  useEffect(() => {
    if (!messagesRef.current) return
    if (forceScrollRef.current || stickBottomRef.current) {
      const behavior = forceScrollRef.current ? 'auto' : 'smooth'
      forceScrollRef.current = false
      requestAnimationFrame(() => {
        const el = messagesRef.current
        if (el) el.scrollTo({ top: el.scrollHeight, behavior })
      })
    }
  }, [messages])

  const handleSend = () => {
    const text = String(value || '').trim()
    if (!text || sending || sendDisabled) return
    forceScrollRef.current = true
    stickBottomRef.current = true
    onSend?.(text)
    setValue('')
  }

  const handleQuickAction = (item) => {
    const prompt = String(item?.prompt || item?.text || item?.message || '').trim()
    if (prompt) {
      setValue(prompt)
      window.setTimeout(() => taRef.current?.focus(), 0)
    }
    onQuickAction?.(item.key, item)
  }

  useEffect(() => {
    if (!inputFocusNonce) return undefined
    const t = window.setTimeout(() => taRef.current?.focus(), 0)
    return () => window.clearTimeout(t)
  }, [inputFocusNonce])

  const handleKey = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  useEffect(() => {
    composerHeightRef.current = composerHeight
  }, [composerHeight])

  useEffect(() => {
    const split = bodySplitRef.current
    if (!split) return undefined

    const syncComposerHeight = () => {
      const rect = split.getBoundingClientRect()
      if (rect.height <= 0) return
      const clamped = clampComposerHeight(composerHeightRef.current, rect.height)
      if (clamped !== composerHeightRef.current) {
        composerHeightRef.current = clamped
        setComposerHeight(clamped)
      }
    }

    syncComposerHeight()
    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(syncComposerHeight)
      : null
    observer?.observe(split)
    window.addEventListener('resize', syncComposerHeight)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', syncComposerHeight)
    }
  }, [])

  useEffect(() => () => {
    resizeCleanupRef.current?.()
    resizeCleanupRef.current = null
  }, [])

  const handleComposerResizeStart = useCallback((e) => {
    if (e.button !== 0) return
    e.preventDefault()
    const split = bodySplitRef.current
    if (!split) return

    resizeCleanupRef.current?.()
    resizeCleanupRef.current = startComposerResize({
      onMove: (ev) => {
        const rect = split.getBoundingClientRect()
        const next = Math.round(rect.bottom - ev.clientY)
        const clamped = clampComposerHeight(next, rect.height)
        composerHeightRef.current = clamped
        setComposerHeight(clamped)
      },
      onEnd: () => {
        resizeCleanupRef.current = null
        try {
          localStorage.setItem(AGENT_COMPOSER_HEIGHT_KEY, String(composerHeightRef.current))
        } catch {
          /* ignore */
        }
      },
    })
  }, [])

  const visibleQuick = (quickActions || []).filter((q) => q && !q.hidden)
  const visibleInputToolbar = (inputToolbarItems || []).filter((t) => t && t.label)
  const hasPinned = Boolean(statusBar?.label)

  const streamingAssistantId = useMemo(() => {
    if (!sending) return null
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i]
      if (!m?.kind && (m?.role || 'assistant') === 'assistant') return m.id
    }
    return null
  }, [messages, sending])

  return (
    <div className="agent-chat">
      <div className="agent-chat__head">
        <div className="agent-chat__head-left">
          <span>{title}</span>
          {subtitle && <span className="agent-chat__head-mode">{subtitle}</span>}
        </div>
        <div className="agent-chat__head-actions">
          {onClearHistory && (
            <button
              type="button"
              className="agent-chat__icon-btn"
              onClick={onClearHistory}
              disabled={sending}
              title={sending ? '请先停止当前任务' : '清空对话'}
              aria-label="清空对话"
            >
              清空对话
            </button>
          )}
        </div>
      </div>

      {hasPinned && (
        <div className="agent-chat__pinned">
          <AgentStatusBar status={statusBar} />
        </div>
      )}

      <div
        className="agent-chat__body-split"
        ref={bodySplitRef}
        style={{
          gridTemplateRows: `minmax(${AGENT_COMPOSER_MESSAGES_MIN}px, 1fr) ${AGENT_COMPOSER_RESIZER_SIZE}px ${composerHeight}px`,
        }}
      >
        <div className="agent-chat__messages-wrap">
          <div
            className="agent-chat__messages"
            ref={messagesRef}
            onScroll={handleMessagesScroll}
          >
            {messages.length === 0 && !hasPinned && (
              <div className="agent-chat__empty">
                {emptyHint || (
                  <>
                    <span className="agent-chat__empty-title">剧情规划助手</span>
                    直接输入问题，或使用下方快捷指令。
                  </>
                )}
              </div>
            )}
            {messages.map((m) => {
              if (m.kind === 'logic_stream') {
                return <LogicStreamMessage key={m.id} message={m} />
              }
              if (m.kind === 'state_stream') {
                return <StateStreamMessage key={m.id} message={m} />
              }
              if (m.kind === 'trace_review_stream') {
                return <TraceReviewStreamMessage key={m.id} message={m} />
              }
              if (m.kind === 'trace_patch_suggest_stream') {
                return (
                  <TracePatchSuggestStreamMessage
                    key={m.id}
                    message={m}
                    onApply={onApplyTracePatchSuggestion}
                    applyBusy={tracePatchApplyBusyId === m.id}
                  />
                )
              }
              if (m.kind === 'entity_enrich_stream') {
                return (
                  <EntityEnrichStreamMessage
                    key={m.id}
                    message={m}
                    onApply={onApplyEntityEnrichSuggestion}
                    applyBusy={entityPatchApplyBusyId === m.id}
                  />
                )
              }
              if (m.kind === 'entity_patch_stream') {
                return <EntityPatchStreamMessage key={m.id} message={m} />
              }
              if (m.kind === 'plan_stream') {
                return <PlanStreamMessage key={m.id} message={m} />
              }
              if (m.kind === 'refine_stream') {
                return <RefineStreamMessage key={m.id} message={m} />
              }
              if (m.kind === 'result') {
                return <ResultMessage key={m.id} message={m} />
              }
              const role = m.role || 'assistant'
              const isWork = role === 'tool' || m.kind === 'work'
              return (
                <div
                  key={m.id}
                  className={`agent-msg agent-msg--${role}${isWork ? ' agent-msg--work' : ''}`}
                >
                  <span className="agent-msg__role">
                    {role === 'user' ? '我'
                      : role === 'assistant' ? 'AI'
                        : role === 'tool' ? '执行'
                          : role === 'error' ? '错误' : '系统'}
                    {m.taskLabel && role === 'assistant' && (
                      <span className="agent-msg__task-tag">{m.taskLabel}</span>
                    )}
                  </span>
                  <div className="agent-msg__bubble">
                    {role === 'assistant' ? (() => {
                      const isStreaming = sending && m.id === streamingAssistantId
                      const jsonTail = isStreaming
                        ? extractWorkbenchAgentStreamTail(m.streamRaw || '')
                        : ''
                      return (
                        <>
                          {m.content ? (
                            <AgentMarkdownBubble
                              text={m.content}
                              streaming={isStreaming}
                            />
                          ) : isStreaming ? (
                            <AgentTypingIndicator thinking={m.thinking} />
                          ) : null}
                          {isStreaming && m.content && !jsonTail && (
                            <div className="agent-msg__json-pending">
                              <span className="gen-spinner" aria-hidden />
                              正在生成调度 JSON…
                            </div>
                          )}
                          {jsonTail ? (
                            <StreamRawOutputLive
                              streamText={jsonTail}
                              running={isStreaming}
                              summary="调度 JSON（实时）"
                            />
                          ) : null}
                        </>
                      )
                    })() : (
                      m.content
                    )}
                  </div>
                </div>
              )
            })}
          </div>

          {showScrollBtn && (
            <button
              type="button"
              className="agent-chat__scroll-fab"
              onClick={() => scrollToBottom('smooth')}
              title="回到底部"
              aria-label="回到底部"
            >
              ↓
            </button>
          )}
        </div>

        <div
          className="agent-chat__v-resizer"
          role="separator"
          aria-orientation="horizontal"
          aria-label="拖动调整聊天记录与输入区高度"
          tabIndex={0}
          onMouseDown={handleComposerResizeStart}
        />

        <div className="agent-chat__input-wrap">
        {actionConfirm && (
          <div className="agent-chat__input-confirm">
            {actionConfirm}
          </div>
        )}
        <div className={`agent-chat__composer${sending ? ' is-busy' : ''}`}>
          {(visibleInputToolbar.length > 0 || inputPopover) && (
            <div className="agent-chat__composer-top">
              {visibleInputToolbar.length > 0 && (
                <div className="agent-chat__composer-section agent-chat__composer-section--config">
                  <ComposerSectionLabel>上下文配置</ComposerSectionLabel>
                  <div className="agent-chat__config-grid">
                    {visibleInputToolbar.map((item) => (
                      <ConfigChip key={item.key || item.label} item={item} />
                    ))}
                  </div>
                </div>
              )}
              {inputPopover && (
                <div className="agent-chat__composer-popover">
                  {inputPopover}
                </div>
              )}
            </div>
          )}
          {visibleQuick.length > 0 && (
            <div className="agent-chat__composer-section agent-chat__composer-section--quick">
              <ComposerSectionLabel>快捷指令</ComposerSectionLabel>
              <div className="agent-chat__quick-strip" role="list">
                {visibleQuick.map((q) => (
                  <QuickChip
                    key={q.key}
                    item={q}
                    onClick={() => handleQuickAction(q)}
                  />
                ))}
              </div>
            </div>
          )}
          <div className="agent-chat__composer-body">
            <div className="agent-chat__input-field">
              <textarea
                ref={taRef}
                className="agent-chat__input"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={handleKey}
                placeholder={placeholder}
                disabled={sending}
                rows={3}
              />
              <div className="agent-chat__input-float">
                {sending && onStop && (
                  <button
                    type="button"
                    className="agent-chat__stop-btn agent-chat__stop-btn--inline"
                    onClick={onStop}
                  >
                    停止
                  </button>
                )}
                <button
                  type="button"
                  className="agent-chat__send-btn agent-chat__send-btn--inline"
                  onClick={handleSend}
                  disabled={sending || sendDisabled || !String(value || '').trim()}
                  title={sendDisabled ? (sendDisabledReason || '当前不可发送') : (sending ? '生成中' : '发送（Enter）')}
                >
                  {sending ? '…' : '发送'}
                </button>
              </div>
            </div>
            {modes.length > 0 && (
              <div className="agent-chat__input-tools">
                <div className="agent-chat__mode-pills">
                  {modes.map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      className={`agent-chat__mode-pill${mode === m.key ? ' is-active' : ''}`}
                      onClick={() => onModeChange?.(m.key)}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      </div>
    </div>
  )
}
