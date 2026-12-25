import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  formatApiErrorMessage,
  getWorkflowTestContext,
  listNovels,
  sseWorkflowTestRun,
} from '../../api'

function novelNameOf(n) {
  return String(n?.name || n?.display_name || (typeof n === 'string' ? n : '') || '')
}

export default function WorkflowTestRunPanel({
  open,
  onClose,
  workflow,
  onEvent,
  onStart,
  onStop,
  onRunContext,
  onRunError,
  abortRef,
}) {
  const [novels, setNovels] = useState([])
  const [novelName, setNovelName] = useState('')
  const [testContext, setTestContext] = useState(null)
  const [contextLoading, setContextLoading] = useState(false)
  const [contextError, setContextError] = useState('')
  const [loading, setLoading] = useState(false)
  const [listError, setListError] = useState('')
  const [msg, setMsg] = useState('')

  useEffect(() => {
    if (!open) return
    setListError('')
    listNovels()
      .then((res) => setNovels(res.data?.novels || []))
      .catch((e) => {
        setNovels([])
        setListError(formatApiErrorMessage(e, '加载小说列表失败'))
      })
  }, [open])

  useEffect(() => {
    if (!open || !novelName) {
      setTestContext(null)
      setContextError('')
      setContextLoading(false)
      return
    }
    let active = true
    setTestContext(null)
    setContextError('')
    setContextLoading(true)
    getWorkflowTestContext(novelName)
      .then((res) => {
        if (active) setTestContext(res.data || null)
      })
      .catch((e) => {
        if (active) {
          setContextError(formatApiErrorMessage(e, '读取小说当前状态失败'))
        }
      })
      .finally(() => {
        if (active) setContextLoading(false)
      })
    return () => { active = false }
  }, [novelName, open])

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => { if (e.key === 'Escape' && !loading) onClose?.() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, loading, onClose])

  const handleRun = useCallback(async () => {
    const name = String(novelName || '').trim()
    if (!name) {
      setMsg('请选择小说')
      return
    }
    if (!testContext || contextLoading) {
      setMsg(contextError || '正在读取小说当前状态，请稍后再试')
      return
    }
    setLoading(true)
    setMsg('')

    let streamError = null
    const onMessage = (ev) => onEvent?.(ev)
    const onError = (err) => {
      streamError = err
      const text = formatApiErrorMessage(err, '试运行失败')
      onRunError?.(text, err)
    }

    try {
      const stop = sseWorkflowTestRun(name, workflow || {}, onMessage, onError)
      if (abortRef) abortRef.current = stop
      onRunContext?.({
        novelName: name,
        baselineChapter: Number(testContext.baseline_chapter) || 0,
        chapterNumber: Number(testContext.target_chapter) || 1,
        runScope: 'full',
        targetNodeId: '',
      })
      onStart?.()
      onClose?.()
      await stop.promise
      if (streamError) {
        onRunError?.(formatApiErrorMessage(streamError, '试运行失败'), streamError)
      }
    } catch (e) {
      const text = formatApiErrorMessage(e, '试运行失败')
      setMsg(text)
      onRunError?.(text, e)
    } finally {
      onStop?.()
      setLoading(false)
      if (abortRef) abortRef.current = null
      // 不在此处清空 runContext，由 Workbench 在停止/结束后清理，避免漏 cancel
    }
  }, [abortRef, contextError, contextLoading, novelName, onClose, onEvent, onRunContext, onRunError, onStart, onStop, testContext, workflow])

  if (!open) return null

  return createPortal(
    <div className="wf-modal-backdrop wf-modal-backdrop--blur" role="presentation" onClick={() => !loading && onClose?.()}>
      <div className="wf-modal wf-modal--test-run" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <header className="wf-modal-head">
          <h3>试运行工作流</h3>
          <p>选择小说后，系统将读取最新已完成状态更新的章节，并在沙盒中模拟下一章的完整流程。结果只保存到运行记录。</p>
        </header>
        <div className="wf-modal-body">
          {msg && <p className="wf-modal-error" role="alert">{msg}</p>}
          {listError && (
            <div className="wf-inline-load-error">
              <span>{listError}</span>
            </div>
          )}
          <label className="wf-field">
            <span>目标小说</span>
            <select value={novelName} onChange={(e) => setNovelName(e.target.value)} disabled={loading}>
              <option value="">请选择…</option>
              {novels.map((n) => {
                const name = novelNameOf(n)
                return <option key={name} value={name}>{name}</option>
              })}
            </select>
          </label>
          {contextLoading && (
            <p className="wf-empty-hint wf-empty-hint--compact">正在读取最新状态…</p>
          )}
          {contextError && <p className="wf-modal-error" role="alert">{contextError}</p>}
          {testContext && !contextLoading && (
            <>
              <label className="wf-field">
                <span>状态基线</span>
                <input
                  readOnly
                  value={
                    Number(testContext.baseline_chapter) > 0
                      ? `截至第 ${testContext.baseline_chapter} 章（状态已更新）`
                      : '小说初始状态（尚无已更新章节）'
                  }
                />
              </label>
              <label className="wf-field">
                <span>模拟目标</span>
                <input readOnly value={`第 ${testContext.target_chapter} 章 · 完整流程`} />
              </label>
              {Number(testContext.pending_chapter) > 0 && (
                <p className="wf-empty-hint wf-empty-hint--compact">
                  第 {testContext.pending_chapter} 章存在未完成状态更新的正文；试运行不会读取、覆盖或更新该正文。
                </p>
              )}
            </>
          )}
        </div>
        <footer className="wf-modal-foot">
          <button type="button" className="wf-btn-ghost" disabled={loading} onClick={onClose}>取消</button>
          <button
            type="button"
            className="wf-btn-primary"
            disabled={loading || contextLoading || !testContext}
            aria-busy={loading ? 'true' : 'false'}
            onClick={handleRun}
          >
            {loading ? '运行中…' : '开始试运行'}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
