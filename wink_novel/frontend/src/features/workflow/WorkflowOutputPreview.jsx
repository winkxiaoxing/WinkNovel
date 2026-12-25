import { useMemo, useState } from 'react'
import useStickScrollBottom from './useStickScrollBottom'

function countWords(text) {
  const s = String(text || '').trim()
  if (!s) return 0
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length
  const words = s.split(/\s+/).filter(Boolean).length
  return cjk + Math.max(0, words - 1)
}

function nodeLabelMap(workflow) {
  const out = {}
  for (const node of workflow?.nodes || []) {
    if (!node?.id) continue
    out[node.id] = node?.data?.label || node?.type || node.id
  }
  return out
}

function looksLikeStatusOnly(text) {
  const s = String(text || '').trim()
  if (!s) return true
  if (s.length > 120) return false
  return /完成|已构建|已收束|执行完成|失败|跳过|开始/.test(s) && !s.includes('\n')
}

export default function WorkflowOutputPreview({ events = [], nodeRunMap = null, running = false, compactEmpty = false, workflow = null }) {
  const [copied, setCopied] = useState(false)
  const scrollRef = useStickScrollBottom(
    [events, nodeRunMap, running],
    { smooth: !running },
  )
  const { text, doneMessage, deltaCount, errorMsg, contentGroups, statusNotes } = useMemo(() => {
    const labels = nodeLabelMap(workflow)
    let body = ''
    let doneMsg = ''
    let deltas = 0
    let err = ''
    const byNode = new Map()
    const ensureNode = (nodeId) => {
      if (!nodeId) return null
      if (!byNode.has(nodeId)) {
        byNode.set(nodeId, { nodeId, label: labels[nodeId] || nodeId, text: '', error: '', message: '', deltaCount: 0, status: 'waiting' })
      }
      return byNode.get(nodeId)
    }
    for (const ev of events) {
      if (ev?.type === 'delta' && ev.delta) {
        const piece = String(ev.delta)
        body += piece
        deltas += 1
        const rec = ensureNode(String(ev.workflow_node || '').trim())
        if (rec) {
          rec.text += piece
          rec.deltaCount += 1
          rec.status = 'active'
        }
      }
      if (ev?.type === 'done' && ev.message) {
        doneMsg = String(ev.message)
      }
      if (ev?.type === 'error' && ev.message) {
        err = String(ev.message)
        const rec = ensureNode(String(ev.workflow_node || '').trim())
        if (rec) {
          rec.error = err
          rec.status = 'error'
        }
      }
      if (ev?.type === 'step_done') {
        const rec = ensureNode(String(ev.workflow_node || '').trim())
        if (rec) {
          rec.status = 'done'
          rec.message = String(ev.message || rec.message || '')
          if (ev.output_preview) {
            const preview = String(ev.output_preview || '')
            if (!rec.text || preview.length >= rec.text.length) rec.text = preview
          }
        }
      }
    }
    for (const [rawNodeId, state] of Object.entries(nodeRunMap || {})) {
      const nodeId = String(rawNodeId || '').trim()
      if (!nodeId || !state) continue
      const rec = ensureNode(nodeId)
      const liveText = String(state.output || '')
      if (liveText.length >= rec.text.length) rec.text = liveText
      if (state.error) rec.error = String(state.error)
      if (state.message) rec.message = String(state.message)
      if (state.status) rec.status = String(state.status)
      rec.deltaCount = Math.max(rec.deltaCount, Number(state.deltaCount || 0))
    }
    const rows = [...byNode.values()]
    const contentGroups = rows.filter((row) => String(row.text || '').trim() || row.error)
    const statusNotes = rows
      .filter((row) => !String(row.text || '').trim() && !row.error && row.message)
      .map((row) => ({ nodeId: row.nodeId, label: row.label, message: row.message }))
    return {
      text: contentGroups.map((r) => r.text).filter(Boolean).join('\n\n---\n\n') || body.trim(),
      doneMessage: doneMsg,
      deltaCount: Math.max(deltas, contentGroups.reduce((sum, row) => sum + row.deltaCount, 0)),
      errorMsg: err,
      contentGroups,
      statusNotes,
    }
  }, [events, nodeRunMap, workflow])

  const displayText = text.trim()
  const wordCount = countWords(displayText)
  const charCount = displayText.length
  const hasReadable = !!displayText || contentGroups.length > 0

  const handleCopy = async () => {
    if (!displayText) return
    try {
      await navigator.clipboard.writeText(displayText)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // ignore
    }
  }

  if (!hasReadable && !doneMessage && !running && !errorMsg && !statusNotes.length) {
    if (compactEmpty) {
      return (
        <div className="wf-dock-panel-empty">
          <span aria-hidden>·</span>
          <p>试运行后显示输出</p>
        </div>
      )
    }
    return (
      <div className="wf-output-preview wf-output-preview--empty">
        <p>暂无输出</p>
        <span>正文流式输出与完成摘要将在此结构化展示</span>
      </div>
    )
  }

  return (
    <div className="wf-output-preview" ref={scrollRef}>
      <header className="wf-output-preview-head">
        <div className="wf-output-preview-stats">
          <span>{charCount.toLocaleString()} 字</span>
          <span>约 {wordCount.toLocaleString()} 词</span>
          {deltaCount > 0 && <span>{deltaCount} 次流式片段</span>}
          {running && <span className="wf-output-preview-live">生成中</span>}
        </div>
        {displayText && (
          <button type="button" className="wf-output-copy-btn" onClick={handleCopy}>
            {copied ? '已复制' : '复制全文'}
          </button>
        )}
      </header>

      {errorMsg && (
        <div className="wf-output-preview-error" role="alert">{errorMsg}</div>
      )}

      {running && !displayText && (
        <div className="wf-output-preview-loading">
          <span className="wf-output-preview-pulse" />
          正在生成…
        </div>
      )}

      {contentGroups.length > 0 ? (
        <div className="wf-output-preview-groups">
          {contentGroups.map((row) => (
            <section key={row.nodeId} className={`wf-output-preview-group ${row.error ? 'is-error' : ''}`}>
              <header>
                <strong>{row.label}</strong>
                <span>{row.status === 'active' ? '生成中' : row.deltaCount ? `${row.deltaCount} 段` : row.error ? '失败' : '完成'}</span>
              </header>
              {row.error && <p className="wf-output-preview-group-error">{row.error}</p>}
              {row.message && !looksLikeStatusOnly(row.message) ? (
                <p className="wf-output-preview-group-msg">{row.message}</p>
              ) : null}
              {row.text ? <pre className="wf-output-preview-text">{row.text.trim()}</pre> : null}
            </section>
          ))}
        </div>
      ) : displayText ? (
        <div className="wf-output-preview-body">
          <pre className="wf-output-preview-text">{displayText}</pre>
        </div>
      ) : null}

      {statusNotes.length > 0 && (
        <ul className="wf-output-preview-notes">
          {statusNotes.map((note) => (
            <li key={note.nodeId}>
              <strong>{note.label}</strong>
              <span>{note.message}</span>
            </li>
          ))}
        </ul>
      )}

      {doneMessage && (
        <footer className="wf-output-preview-footer">
          <strong>完成摘要</strong>
          <p>{doneMessage}</p>
        </footer>
      )}
    </div>
  )
}
