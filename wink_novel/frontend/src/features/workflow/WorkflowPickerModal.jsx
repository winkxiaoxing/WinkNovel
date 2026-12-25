import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import WorkflowEditor from './WorkflowEditor'
import WorkflowMiniPreview from './WorkflowMiniPreview'
import {
  bindChapterWorkflowTemplate,
  formatApiErrorMessage,
  getChapterWorkflow,
  getWorkflowTemplate,
  listWorkflowTemplates,
  saveChapterWorkflow,
} from '../../api'
import { validateWorkflow } from './workflowValidator'
import {
  getWorkflowCapabilities,
} from './workflowNovelBinding'
import './workflow.css'

const PICKER_MIN_WIDTH = 760
const PICKER_MIN_HEIGHT = 520
const PICKER_VIEWPORT_GAP = 52

function clampPickerSize(width, height) {
  if (typeof window === 'undefined') return { width, height }
  const maxWidth = Math.max(360, window.innerWidth - PICKER_VIEWPORT_GAP)
  const maxHeight = Math.max(360, window.innerHeight - PICKER_VIEWPORT_GAP)
  const minWidth = Math.min(PICKER_MIN_WIDTH, maxWidth)
  const minHeight = Math.min(PICKER_MIN_HEIGHT, maxHeight)
  return {
    width: Math.round(Math.min(maxWidth, Math.max(minWidth, width))),
    height: Math.round(Math.min(maxHeight, Math.max(minHeight, height))),
  }
}

export default function WorkflowPickerModal({
  open,
  onClose,
  novelName,
  onApplied,
  onOpenWorkflowStudio,
}) {
  const [templates, setTemplates] = useState({ presets: [], custom: [] })
  const [currentWorkflow, setCurrentWorkflow] = useState(null)
  const [previewId, setPreviewId] = useState('')
  const [previewWorkflow, setPreviewWorkflow] = useState(null)
  const [loading, setLoading] = useState(false)
  const [applying, setApplying] = useState(false)
  const [editingNovel, setEditingNovel] = useState(false)
  const [editDraft, setEditDraft] = useState(null)
  const [msg, setMsg] = useState('')
  const [modalSize, setModalSize] = useState(null)
  const [resizing, setResizing] = useState(false)
  const dialogRef = useRef(null)

  const load = useCallback(async () => {
    if (!novelName) return
    setLoading(true)
    setMsg('')
    try {
      const [tplRes, wfRes] = await Promise.all([
        listWorkflowTemplates(),
        getChapterWorkflow(novelName),
      ])
      setTemplates({
        presets: tplRes.data?.presets || [],
        custom: tplRes.data?.custom || [],
      })
      const cur = wfRes.data?.workflow || null
      setCurrentWorkflow(cur)
      const firstCustomId = String(tplRes.data?.custom?.[0]?.id || '').trim()
      const activeId = cur?.template_id || cur?.id || firstCustomId || 'preset_standard'
      setPreviewId(activeId)
      const tpl = await getWorkflowTemplate(activeId)
      setPreviewWorkflow(tpl.data)
      setEditDraft(null)
      setEditingNovel(false)
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '加载失败'))
    } finally {
      setLoading(false)
    }
  }, [novelName])

  useEffect(() => {
    if (!open) return undefined
    load()
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.()
    }
    window.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [open, load, onClose])

  const selectPreview = async (templateId) => {
    const tid = String(templateId || '').trim()
    if (!tid) return
    setPreviewId(tid)
    setEditingNovel(false)
    setEditDraft(null)
    try {
      const res = await getWorkflowTemplate(tid)
      setPreviewWorkflow(res.data)
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '预览加载失败'))
    }
  }

  const handleApply = async () => {
    if (!novelName || !previewId) return
    setApplying(true)
    setMsg('')
    try {
      const res = await bindChapterWorkflowTemplate(novelName, previewId)
      onApplied?.(res.data)
      onClose?.()
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '应用失败'))
    } finally {
      setApplying(false)
    }
  }

  const _startEditNovelCopy = () => {
    const base = previewWorkflow || currentWorkflow
    if (!base) return
    setEditDraft(JSON.parse(JSON.stringify(base)))
    setEditingNovel(true)
  }

  const handleEditNovelCopy = async () => {
    const wf = editDraft || previewWorkflow
    if (!novelName || !wf) return
    const v = validateWorkflow(wf)
    if (!v.valid) {
      setMsg(`校验未通过：${v.errors?.[0] || ''}`)
      return
    }
    setApplying(true)
    setMsg('')
    try {
      const res = await saveChapterWorkflow(novelName, wf)
      onApplied?.(res.data?.workflow || wf)
      setEditingNovel(false)
      setEditDraft(null)
      setMsg('已保存本书专属工作流副本')
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '保存失败'))
    } finally {
      setApplying(false)
    }
  }

  const handleResizeStart = useCallback((event) => {
    if (event.button !== 0) return
    const rect = dialogRef.current?.getBoundingClientRect()
    if (!rect) return
    event.preventDefault()
    event.stopPropagation()
    setResizing(true)
    const startX = event.clientX
    const startY = event.clientY
    const startWidth = rect.width
    const startHeight = rect.height

    const onPointerMove = (moveEvent) => {
      const next = clampPickerSize(
        startWidth + moveEvent.clientX - startX,
        startHeight + moveEvent.clientY - startY,
      )
      setModalSize(next)
    }

    const onPointerUp = () => {
      setResizing(false)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
  }, [])

  if (!open) return null

  const activeId = currentWorkflow?.template_id || currentWorkflow?.id || ''
  const myWorkflows = templates.custom || []
  const editorWorkflow = editingNovel ? (editDraft || previewWorkflow) : previewWorkflow
  const _previewCaps = getWorkflowCapabilities(previewWorkflow || currentWorkflow)

  return createPortal(
    <div
      className="gen-wf-picker-overlay"
      role="presentation"
    >
      <div
        ref={dialogRef}
        className={`gen-wf-picker-dialog${resizing ? ' is-resizing' : ''}`}
        style={modalSize ? { width: modalSize.width, height: modalSize.height, maxHeight: 'none' } : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby="workflow-picker-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="gen-wf-picker-header">
          <div className="gen-wf-picker-header-main">
            <h3 id="workflow-picker-title">选择章节工作流</h3>
            <p className="gen-wf-picker-sub">
              用于本书的正文生成、逻辑检验与状态更新。当前：
              <strong>{currentWorkflow?.name || currentWorkflow?.id || '标准写作流'}</strong>
            </p>
          </div>
          <button
            type="button"
            className="gen-wf-picker-close"
            onClick={onClose}
            aria-label="关闭"
          >
            ✕
          </button>
        </header>

        <div className="gen-wf-picker-body">
          <aside className="gen-wf-picker-list">
            <div className="gen-wf-picker-list-head">
              <span>我的工作流</span>
              <em>{myWorkflows.length}</em>
            </div>
            {loading ? (
              <p className="gen-wf-picker-empty">正在加载你的工作流…</p>
            ) : myWorkflows.length === 0 ? (
              <div className="gen-wf-picker-empty gen-wf-picker-empty-card">
                <strong>还没有我的工作流</strong>
                <span>请到工作流工作室从官方模板复制或创建后，再回到这里选择。</span>
              </div>
            ) : (
              myWorkflows.map((t) => {
                const thumbWorkflow = t._workflow || t.workflow || (Array.isArray(t.nodes) ? t : null)
                return (
                  <button
                    key={t.id}
                    type="button"
                    className={[
                      'gen-wf-picker-item',
                      previewId === t.id ? 'is-active' : '',
                      activeId === t.id ? 'is-current' : '',
                    ].filter(Boolean).join(' ')}
                    onClick={() => selectPreview(t.id)}
                  >
                    <span className="gen-wf-picker-item-thumb">
                      {thumbWorkflow ? (
                        <WorkflowMiniPreview workflow={thumbWorkflow} width={46} height={38} />
                      ) : (
                        <span className="gen-wf-picker-item-thumb-fallback" aria-hidden>
                          {(t.name || 'W').trim().slice(0, 1)}
                        </span>
                      )}
                    </span>
                    <span className="gen-wf-picker-item-main">
                      <span className="gen-wf-picker-item-name">
                        <span className="gen-wf-picker-item-name-text">{t.name}</span>
                        {activeId === t.id && <em className="gen-wf-picker-badge">当前</em>}
                      </span>
                      <span className="gen-wf-picker-item-desc">
                        {t.description || (t.preset ? '系统预设' : '自定义模板')}
                      </span>
                    </span>
                  </button>
                )
              })
            )}
          </aside>

          <section className={`gen-wf-picker-preview wink-workflow-scope${editingNovel ? ' is-editing' : ''}`}>
            {editorWorkflow ? (
              <>
                <div className="gen-wf-picker-preview-bar">
                  <div>
                    <span className="gen-wf-picker-preview-kicker">画布预览</span>
                    <strong>{editorWorkflow.name || editorWorkflow.id || '未命名工作流'}</strong>
                  </div>
                  <span>{editingNovel ? '可编辑节点与连线' : '拖动画布平移，滚轮缩放'}</span>
                </div>
                <div className="gen-wf-picker-preview-inner wf-studio">
                  <WorkflowEditor
                    workflow={editorWorkflow}
                    readOnly={!editingNovel}
                    layout={editingNovel ? 'studio' : 'default'}
                    variant={editingNovel ? 'full' : 'preview'}
                    onChange={editingNovel ? (wf) => setEditDraft(wf) : undefined}
                  />
                </div>
              </>
            ) : (
              <p className="gen-wf-picker-empty">选择左侧模板以预览</p>
            )}
          </section>
        </div>

        {msg ? <p className="gen-wf-picker-msg">{msg}</p> : null}

        <footer className="gen-wf-picker-footer">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              onClose?.()
              onOpenWorkflowStudio?.()
            }}
          >
            打开工作流工作室
          </button>
          <div className="gen-wf-picker-footer-right">
            <button type="button" className="btn-ghost" onClick={onClose}>
              取消
            </button>
            {editingNovel ? (
              <button
                type="button"
                className="btn-primary"
                disabled={applying || !editDraft}
                onClick={handleEditNovelCopy}
              >
                {applying ? '保存中…' : '保存本书工作流'}
              </button>
            ) : (
              <button
                type="button"
                className="btn-primary"
                disabled={applying || !previewId || previewId === activeId}
                onClick={handleApply}
              >
                {applying ? '应用中…' : '应用此工作流'}
              </button>
            )}
          </div>
        </footer>
        <button
          type="button"
          className="gen-wf-picker-resize-handle"
          aria-label="拖拽调整面板大小，双击恢复默认大小"
          title="拖拽调整大小，双击恢复默认"
          onPointerDown={handleResizeStart}
          onDoubleClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setModalSize(null)
          }}
        />
      </div>
    </div>,
    document.body,
  )
}
