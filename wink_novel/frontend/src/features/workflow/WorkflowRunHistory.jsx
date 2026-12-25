import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { deleteWorkflowRun, getWorkflowRun, listWorkflowRuns, sseResumeWorkflowRun } from '../../api'
import { formatApiErrorMessage } from '../../api'
import { buildRunNodeRows, RUN_NODE_STATUS_LABEL } from './buildRunNodeIo'
import WorkflowConfirmDialog from './WorkflowConfirmDialog'

const COLLAPSE_THRESHOLD = 180

function fmtTime(value) {
  if (!value) return ''
  try {
    return new Date(value).toLocaleString()
  } catch {
    return String(value)
  }
}

function fmtDuration(start, end) {
  if (!start || !end) return ''
  const ms = new Date(end).getTime() - new Date(start).getTime()
  if (Number.isNaN(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`
}

function runStatusLabel(status) {
  if (status === 'done') return '成功'
  if (status === 'error') return '失败'
  if (status === 'running') return '运行中'
  if (status === 'cancelled') return '取消'
  if (status === 'resumed') return '已续跑'
  if (status === 'interrupted') return '异常中断'
  return status || '未知'
}

function CollapsibleText({ value, placeholder = '暂无内容' }) {
  const text = String(value || '').trim()
  const [expanded, setExpanded] = useState(false)
  const isLong = text.length > COLLAPSE_THRESHOLD

  if (!text) {
    return <p className="wf-run-io-empty">{placeholder}</p>
  }

  return (
    <div className={`wf-run-io-value ${isLong && !expanded ? 'is-clamped' : ''}`}>
      <pre>{text}</pre>
      {isLong && (
        <button
          type="button"
          className="wf-run-io-toggle"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? '收起' : '展开全部'}
        </button>
      )}
    </div>
  )
}

function IoFieldRow({ field }) {
  return (
    <div className="wf-run-io-field">
      <div className="wf-run-io-field-head">
        <strong>{field.name}</strong>
        <span className={`wf-run-io-source is-${field.source === '上游传入' ? 'upstream' : 'user'}`}>
          {field.source === '上游传入' ? `来自 ${field.sourceDetail}` : field.sourceDetail || field.source}
        </span>
      </div>
      <CollapsibleText value={field.value} placeholder="—" />
    </div>
  )
}

function IoFieldGroup({ title, hint, fields, emptyText }) {
  const [open, setOpen] = useState(true)
  if (!fields?.length) {
    return (
      <div className="wf-run-io-group is-empty">
        <div className="wf-run-io-group-head">
          <span>{title}</span>
          <em>{emptyText}</em>
        </div>
      </div>
    )
  }

  return (
    <div className={`wf-run-io-group ${open ? 'is-open' : 'is-collapsed'}`}>
      <button
        type="button"
        className="wf-run-io-group-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span>{title}</span>
        <span className="wf-run-io-group-meta">
          {hint && <em>{hint}</em>}
          <i className="wf-run-io-group-count">{fields.length}</i>
        </span>
      </button>
      {open && (
        <div className="wf-run-io-group-body">
          {fields.map((field) => (
            <IoFieldRow key={field.key} field={field} />
          ))}
        </div>
      )}
    </div>
  )
}

function RunNodeCard({ row, defaultOpen = false, onSelectNode }) {
  const [open, setOpen] = useState(defaultOpen)
  const inputCount = row.globalInputs.length + row.localInputs.length + row.promptInputs.length + row.configInputs.length
  const statusLabel = RUN_NODE_STATUS_LABEL[row.status] || row.status

  return (
    <article className={`wf-run-node-card is-${row.status || 'pending'} ${open ? 'is-open' : ''}`}>
      <button
        type="button"
        className="wf-run-node-card-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="wf-run-node-card-index">{String(row.index).padStart(2, '0')}</span>
        <span className="wf-run-node-card-icon" aria-hidden>{row.icon}</span>
        <span className="wf-run-node-card-title">
          <strong>{row.label}</strong>
          <em>{inputCount ? `${inputCount} 项输入` : '无输入'}{row.output ? ' · 有输出' : ''}</em>
        </span>
        <span className={`wf-run-node-status is-${row.status || 'pending'}`}>{statusLabel}</span>
        <span className="wf-run-node-card-chevron" aria-hidden />
      </button>

      {open && (
        <div className="wf-run-node-card-body">
          <div className="wf-run-node-io-grid">
            <section className="wf-run-node-io-col">
              <header className="wf-run-node-io-col-head">输入</header>
              <IoFieldGroup
                title="全局输入"
                hint="WorkflowContext"
                fields={row.globalInputs}
                emptyText="未选择全局变量"
              />
              <IoFieldGroup
                title="局部输入"
                hint="上游连线"
                fields={row.localInputs}
                emptyText="无上游连线"
              />
              <IoFieldGroup
                title="提示词"
                hint="节点指令 / 模板"
                fields={row.promptInputs}
                emptyText="无节点提示词"
              />
              <IoFieldGroup
                title="节点参数"
                hint="运行配置"
                fields={row.configInputs}
                emptyText="无额外参数"
              />
            </section>
            <section className="wf-run-node-io-col">
              <header className="wf-run-node-io-col-head">输出</header>
              <CollapsibleText value={row.output} placeholder="暂无输出" />
            </section>
          </div>
          {onSelectNode && (
            <div className="wf-run-node-card-foot">
              <button type="button" className="wf-mini-btn" onClick={() => onSelectNode(row.id)}>
                定位到画布节点
              </button>
            </div>
          )}
        </div>
      )}
    </article>
  )
}

function RunIoPanel({ rows, onSelectNode }) {
  if (!rows.length) {
    return <p className="wf-dock-empty">画布中暂无节点</p>
  }

  return (
    <div className="wf-run-io-panel">
      {rows.map((row, index) => (
        <RunNodeCard
          key={row.id}
          row={row}
          defaultOpen={index === 0}
          onSelectNode={onSelectNode}
        />
      ))}
    </div>
  )
}

export default function WorkflowRunHistory({ workflow, onSelectNode, onNotify, className = '' }) {
  const [runs, setRuns] = useState([])
  const [selectedId, setSelectedId] = useState('')
  const [detail, setDetail] = useState(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [detailLoading, setDetailLoading] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [resuming, setResuming] = useState(false)
  const [confirm, setConfirm] = useState(null)
  const [msg, setMsg] = useState('')

  const notify = useCallback((text) => {
    if (text) {
      setMsg(text)
      onNotify?.(text)
    }
  }, [onNotify])

  const workflowId = String(workflow?.id || '').trim()
  const selected = useMemo(
    () => runs.find((r) => r.run_id === selectedId) || null,
    [runs, selectedId],
  )
  const detailWorkflow = detail?.workflow_snapshot?.nodes?.length ? detail.workflow_snapshot : workflow
  const nodeRows = useMemo(() => buildRunNodeRows(detail, detailWorkflow), [detail, detailWorkflow])

  const refresh = useCallback(async () => {
    setLoading(true)
    setMsg('')
    setLoadError('')
    try {
      const res = await listWorkflowRuns({
        workflow_id: workflowId || undefined,
        limit: 50,
      })
      const items = res.data?.runs || []
      setRuns(items)
      setSelectedId((cur) => (cur && items.some((r) => r.run_id === cur) ? cur : (items[0]?.run_id || '')))
    } catch (e) {
      const text = formatApiErrorMessage(e, '读取运行历史失败')
      setLoadError(text)
      notify(text)
      setRuns([])
      setSelectedId('')
    } finally {
      setLoading(false)
    }
  }, [notify, workflowId])

  useEffect(() => {
    refresh()
  }, [refresh])

  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      return
    }
    let alive = true
    setDetailLoading(true)
    getWorkflowRun(selectedId)
      .then((res) => { if (alive) setDetail(res.data || null) })
      .catch((e) => {
        if (!alive) return
        notify(formatApiErrorMessage(e, '读取运行详情失败'))
        setDetail(null)
      })
      .finally(() => { if (alive) setDetailLoading(false) })
    return () => { alive = false }
  }, [notify, selectedId])

  const requestDelete = useCallback(() => {
    if (!selectedId) return
    const label = detail?.workflow_name
      || selected?.workflow_name
      || detail?.workflow_id
      || selected?.workflow_id
      || '该运行记录'
    setConfirm({
      title: '删除运行记录',
      message: `确定删除「${label}」的运行记录？\n删除后无法恢复。`,
      confirmLabel: '删除',
      danger: true,
    })
  }, [detail, selected, selectedId])

  const runDelete = useCallback(async () => {
    if (!selectedId) return
    setDeleting(true)
    try {
      await deleteWorkflowRun(selectedId)
      setDetail(null)
      await refresh()
      notify('运行记录已删除')
    } catch (e) {
      notify(formatApiErrorMessage(e, '删除运行记录失败'))
      throw e
    } finally {
      setDeleting(false)
    }
  }, [notify, refresh, selectedId])

  const runResume = useCallback(async () => {
    if (!detail?.run_id || !detail?.resumable) return
    setResuming(true)
    let streamError = null
    try {
      const stop = sseResumeWorkflowRun(
        detail.run_id,
        () => {},
        (error) => { streamError = error },
      )
      notify('已从失败节点继续运行；已完成的上游输出会复用')
      await stop.promise
      if (streamError) throw streamError
      await refresh()
      notify('续跑已结束，可在最新运行记录中查看结果')
    } catch (error) {
      notify(formatApiErrorMessage(error, '续跑失败；原运行记录和检查点仍保留'))
    } finally {
      setResuming(false)
    }
  }, [detail, notify, refresh])

  return (
    <div className={`wf-run-history ${className}`.trim()}>
      <div className="wf-run-history-list">
        <div className="wf-run-history-head">
          <strong>运行历史</strong>
          <button type="button" className="wf-mini-btn" onClick={refresh} disabled={loading}>
            {loading ? '刷新中' : '刷新'}
          </button>
        </div>
        {msg && <p className="wf-run-history-msg">{msg}</p>}
        {loadError && !loading && (
          <div className="wf-inline-load-error">
            <span>{loadError}</span>
            <button type="button" className="wf-mini-btn" onClick={refresh}>重试</button>
          </div>
        )}
        {runs.length ? runs.map((run, index) => (
          <button
            key={run.run_id}
            type="button"
            className={`wf-run-history-row ${selectedId === run.run_id ? 'is-active' : ''}`}
            onClick={() => setSelectedId(run.run_id)}
          >
            <span className="wf-run-index">#{String(index + 1).padStart(3, '0')}</span>
            <span className="wf-run-history-main">
              <strong>
                {run.novel_name || run.workflow_name || run.workflow_id || '未命名'}
                {run.chapter_number != null && ` · 第${run.chapter_number}章`}
              </strong>
              <em>{fmtTime(run.started_at)}{run.finished_at ? ` · ${fmtDuration(run.started_at, run.finished_at)}` : ''}</em>
            </span>
            <span className={`wf-run-status is-${run.status || 'unknown'}`}>
              {run.run_kind === 'test' ? '试运行 · ' : ''}{runStatusLabel(run.status)}
            </span>
          </button>
        )) : (
          <p className="wf-dock-empty">{loading ? '正在读取运行历史' : loadError ? '加载失败' : '暂无运行历史'}</p>
        )}
      </div>

      <div className="wf-run-history-detail">
        {detailLoading && <p className="wf-dock-empty">正在读取运行详情</p>}
        {!detailLoading && !detail && <p className="wf-dock-empty">选择一次运行查看输入输出详情</p>}
        {!detailLoading && detail && (
          <>
            <div className="wf-run-detail-head">
              <div>
                <strong>{detail.workflow_name || selected?.workflow_name || detail.workflow_id}</strong>
                <span>
                  {detail.novel_name || '-'}
                  {detail.chapter_number != null && ` · 第${detail.chapter_number}章`}
                  {' · '}{fmtTime(detail.started_at)}
                  {detail.finished_at && ` · 耗时 ${fmtDuration(detail.started_at, detail.finished_at)}`}
                </span>
              </div>
              <div className="wf-run-detail-actions">
                <span className={`wf-run-status is-${detail.status || 'unknown'}`}>
                  {detail.run_kind === 'test' ? '试运行 · ' : ''}{runStatusLabel(detail.status)}
                </span>
                {['error', 'interrupted', 'cancelled'].includes(detail.status) && (
                  <button
                    type="button"
                    className="wf-mini-btn"
                    disabled={!detail.resumable || resuming}
                    title={detail.resume_reason || ''}
                    onClick={runResume}
                  >
                    {resuming ? '续跑中…' : detail.resumable
                      ? (detail.status === 'cancelled' ? '从停止处继续' : '从失败节点继续')
                      : '不可安全续跑'}
                  </button>
                )}
                <button
                  type="button"
                  className="wf-mini-btn wf-mini-btn--danger"
                  disabled={deleting}
                  onClick={requestDelete}
                >
                  {deleting ? '删除中…' : '删除'}
                </button>
              </div>
            </div>
            {['error', 'interrupted', 'cancelled'].includes(detail.status) && detail.resume_reason && (
              <p className="wf-run-history-msg">{detail.resume_reason}</p>
            )}
            <div className="wf-run-detail-grid wf-run-detail-grid--io-only">
              <section className="wf-run-detail-section">
                <header>节点输入 / 输出</header>
                <RunIoPanel rows={nodeRows} onSelectNode={onSelectNode} />
              </section>
            </div>
          </>
        )}
      </div>

      <WorkflowConfirmDialog
        open={!!confirm}
        elevated={className.includes('is-modal')}
        title={confirm?.title}
        message={confirm?.message}
        confirmLabel={confirm?.confirmLabel}
        danger={confirm?.danger}
        onClose={() => !deleting && setConfirm(null)}
        onConfirm={runDelete}
      />
    </div>
  )
}

export function WorkflowRunHistoryModal({ open, onClose, workflow, onSelectNode, onNotify }) {
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  return createPortal(
    <div
      className="wf-modal-backdrop wf-modal-backdrop--blur wf-run-history-backdrop"
      role="presentation"
      onClick={onClose}
    >
      <div
        className="wf-modal wf-modal--run-history"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-run-history-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="wf-modal-head wf-run-history-modal-head">
          <div>
            <h3 id="wf-run-history-title">运行记录</h3>
            <p>查看每次运行的状态，按来源分组浏览各节点输入与输出</p>
          </div>
          <button type="button" className="wf-modal-close-btn" onClick={onClose} aria-label="关闭运行记录">
            ×
          </button>
        </header>
        <div className="wf-run-history-modal-body">
          <WorkflowRunHistory
            workflow={workflow}
            onSelectNode={onSelectNode}
            onNotify={onNotify}
            className="is-modal"
          />
        </div>
      </div>
    </div>,
    document.body,
  )
}
