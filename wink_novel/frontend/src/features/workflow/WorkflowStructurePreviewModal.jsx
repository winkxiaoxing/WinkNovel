import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatApiErrorMessage, getWorkflowTemplate } from '../../api'
import WorkflowEditor from './WorkflowEditor'
import { IconCheck, IconDownload } from './WorkflowIcons'
import { ensureWorkflowLayout } from './workflowUtils'
import {
  ensureWorkflowBoundaryNodes,
  normalizeWorkflowGlobalInputs,
} from './workflowBoundaryNodes'

const VIEWPORT_GAP = 24
const DEFAULT_SIZE = { width: 960, height: 640 }
const MIN_SIZE = { width: 560, height: 400 }
const INFO_DOCK_HEIGHT = 128

function clampSize(width, height) {
  if (typeof window === 'undefined') return { width, height }
  const maxW = Math.max(1, window.innerWidth - VIEWPORT_GAP * 2)
  const maxH = Math.max(1, window.innerHeight - VIEWPORT_GAP * 2)
  const minW = Math.min(MIN_SIZE.width, maxW)
  const minH = Math.min(MIN_SIZE.height, maxH)
  return {
    width: Math.round(Math.min(maxW, Math.max(minW, Number(width) || minW))),
    height: Math.round(Math.min(maxH, Math.max(minH, Number(height) || minH))),
  }
}

function clampPos(x, y, size = DEFAULT_SIZE) {
  if (typeof window === 'undefined') return { x, y }
  const fitted = clampSize(size?.width, size?.height)
  const maxX = Math.max(VIEWPORT_GAP, window.innerWidth - fitted.width - VIEWPORT_GAP)
  const maxY = Math.max(VIEWPORT_GAP, window.innerHeight - fitted.height - VIEWPORT_GAP)
  return {
    x: Math.round(Math.min(maxX, Math.max(VIEWPORT_GAP, Number(x) || VIEWPORT_GAP))),
    y: Math.round(Math.min(maxY, Math.max(VIEWPORT_GAP, Number(y) || VIEWPORT_GAP))),
  }
}

function defaultPanelSize() {
  if (typeof window === 'undefined') return { ...DEFAULT_SIZE }
  return clampSize(
    Math.min(DEFAULT_SIZE.width, window.innerWidth * 0.72),
    Math.min(DEFAULT_SIZE.height, window.innerHeight * 0.72),
  )
}

function defaultPosition(size) {
  if (typeof window === 'undefined') return { x: 48, y: 48 }
  return clampPos(
    (window.innerWidth - size.width) / 2,
    (window.innerHeight - size.height) / 2,
    size,
  )
}

/**
 * 模板/工作流结构预览：与小说创作中宠物打开的运行画布同形态（只读节点流水线），
 * 不进入创作中心。
 */
export default function WorkflowStructurePreviewModal({
  open,
  item = null,
  workflow: workflowProp = null,
  downloaded = false,
  downloading = false,
  closeOnEscape = true,
  onClose,
  onDownload,
}) {
  const [workflow, setWorkflow] = useState(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [fullscreen, setFullscreen] = useState(false)
  const [size, setSize] = useState(defaultPanelSize)
  const [pos, setPos] = useState(() => defaultPosition(defaultPanelSize()))

  const panelRef = useRef(null)
  const dragRef = useRef(null)
  const posRef = useRef(pos)
  const sizeRef = useRef(size)
  const openKeyRef = useRef('')
  const cacheRef = useRef({})
  posRef.current = pos
  sizeRef.current = size

  const title = item?.name || workflow?.name || workflow?.id || '工作流预览'
  const nodeCount = workflow?.nodes?.length ?? item?.node_count ?? 0
  const edgeCount = workflow?.edges?.length ?? item?.edge_count ?? 0

  useEffect(() => {
    if (!open) {
      setWorkflow(null)
      setLoading(false)
      setLoadError('')
      setFullscreen(false)
      openKeyRef.current = ''
      return undefined
    }

    const openKey = String(item?.id || '').trim()
    // 仅在首次打开 / 切换模板时重置位置，避免异步加载完成后把已拖动的面板弹回中心
    if (openKeyRef.current !== openKey) {
      openKeyRef.current = openKey
      const nextSize = defaultPanelSize()
      const nextPos = defaultPosition(nextSize)
      setSize(nextSize)
      setPos(nextPos)
      sizeRef.current = nextSize
      posRef.current = nextPos
      setFullscreen(false)
    }

    const normalize = (wf) => ensureWorkflowLayout(
      normalizeWorkflowGlobalInputs(ensureWorkflowBoundaryNodes(wf)),
      'tree',
    )

    const seed = workflowProp || (openKey ? cacheRef.current[openKey] : null) || null
    if (seed?.nodes) {
      const normalized = normalize(seed)
      if (openKey) cacheRef.current[openKey] = normalized
      setWorkflow(normalized)
      setLoading(false)
      setLoadError('')
      return undefined
    }

    if (!openKey) {
      setWorkflow(null)
      setLoadError('无法预览：缺少工作流')
      setLoading(false)
      return undefined
    }

    let cancelled = false
    setLoading(true)
    setLoadError('')
    getWorkflowTemplate(openKey)
      .then((res) => {
        if (cancelled) return
        const wf = res?.data
        if (!wf?.nodes) {
          setWorkflow(null)
          setLoadError('工作流内容为空')
          return
        }
        const normalized = normalize(wf)
        cacheRef.current[openKey] = normalized
        setWorkflow(normalized)
      })
      .catch((e) => {
        if (cancelled) return
        setWorkflow(null)
        setLoadError(formatApiErrorMessage(e, '预览加载失败'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [open, item?.id, workflowProp])

  useEffect(() => {
    if (!open || !closeOnEscape) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, closeOnEscape, onClose])

  const beginDrag = useCallback((event) => {
    if (fullscreen) return
    if (event.button !== 0) return
    if (event.target?.closest?.('button, a, input, textarea')) return
    event.preventDefault()
    const startX = event.clientX
    const startY = event.clientY
    const origin = { ...posRef.current }
    dragRef.current = { startX, startY, origin }
    const el = panelRef.current
    if (el) el.classList.add('is-dragging')

    const onMove = (ev) => {
      if (!dragRef.current) return
      const next = clampPos(
        dragRef.current.origin.x + (ev.clientX - dragRef.current.startX),
        dragRef.current.origin.y + (ev.clientY - dragRef.current.startY),
        sizeRef.current,
      )
      if (panelRef.current) {
        panelRef.current.style.left = `${next.x}px`
        panelRef.current.style.top = `${next.y}px`
      }
      dragRef.current.last = next
    }
    const onUp = () => {
      const last = dragRef.current?.last
      dragRef.current = null
      if (panelRef.current) panelRef.current.classList.remove('is-dragging')
      if (last) {
        posRef.current = last
        setPos(last)
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }, [fullscreen])

  const headerSub = useMemo(() => {
    if (loading) return '正在加载流水线结构…'
    if (loadError) return loadError
    return `${nodeCount} 个节点 · ${edgeCount} 条连线 · 拖标题栏可移动`
  }, [loading, loadError, nodeCount, edgeCount])

  const infoMeta = useMemo(() => ({
    genre: item?._genreLabel || '通用',
    functions: item?._functionLabels || [],
    scenario: item?.scenario || item?.description || workflow?.description || '',
  }), [item, workflow])

  if (!open) return null

  return createPortal(
    <div className="wf-structure-preview-root" role="presentation">
      <div
        className="wf-structure-preview-backdrop"
        role="presentation"
        onClick={onClose}
        aria-hidden
      />
      <div
        ref={panelRef}
        className={[
          'wf-writing-run-panel',
          'wink-workflow-scope',
          'wf-structure-preview-panel',
          'has-dock',
          fullscreen ? 'is-fullscreen' : '',
        ].filter(Boolean).join(' ')}
        style={fullscreen ? undefined : {
          width: size.width,
          height: size.height,
          left: pos.x,
          top: pos.y,
        }}
        role="dialog"
        aria-modal="true"
        aria-label={`${title} 流水线预览`}
      >
        <header className="wf-writing-run-header" onPointerDown={beginDrag}>
          <div className="wf-writing-run-header-main">
            <span className="wf-writing-run-status" aria-hidden />
            <div className="wf-writing-run-titles">
              <div className="wf-writing-run-title-row">
                <strong>{title}</strong>
                <span className="wf-writing-run-badge">结构预览</span>
              </div>
              <p>{headerSub}</p>
            </div>
          </div>
          <div className="wf-writing-run-header-actions">
            {onDownload && item ? (
              <button
                type="button"
                className={`wf-writing-run-chip ${downloaded ? 'is-done' : ''}`}
                disabled={downloading || downloaded}
                onClick={() => onDownload(item)}
                title={downloaded ? '已在我的工作流中' : '下载到我的工作流'}
              >
                {downloading ? '下载中…' : downloaded ? (
                  <>
                    <IconCheck size={13} />
                    已下载
                  </>
                ) : (
                  <>
                    <IconDownload size={13} />
                    下载
                  </>
                )}
              </button>
            ) : null}
            <button
              type="button"
              className="wf-writing-run-icon-btn"
              onClick={() => setFullscreen((v) => !v)}
              title={fullscreen ? '退出全屏' : '全屏'}
              aria-label={fullscreen ? '退出全屏' : '全屏'}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
                {fullscreen ? (
                  <path d="M5 3v2H3v2h4V3H5zm6 0H9v4h4V5h-2V3zM5 11H3V9h4v4H5v-2zm6 2v-2h2V9H9v4h2z" fill="currentColor" />
                ) : (
                  <path d="M3 3h4v2H5v2H3V3zm6 0h4v4h-2V5H9V3zM3 9h2v2h2v2H3V9zm8 2h2v2H9v-2h2z" fill="currentColor" />
                )}
              </svg>
            </button>
            <button
              type="button"
              className="wf-writing-run-icon-btn"
              onClick={onClose}
              title="关闭"
              aria-label="关闭"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
                <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </header>

        <div className="wf-writing-run-body wf-studio">
          <div className="wf-writing-run-canvas">
            {loading ? (
              <div className="wf-writing-run-empty">加载流水线结构…</div>
            ) : loadError ? (
              <div className="wf-writing-run-empty">{loadError}</div>
            ) : workflow ? (
              <WorkflowEditor
                key={`${workflow.id || item?.id || 'template'}:structure-preview`}
                workflow={workflow}
                readOnly
                className="is-structure-preview"
                layout="default"
                variant="preview"
                validationErrors={[]}
              />
            ) : (
              <div className="wf-writing-run-empty">暂无可预览的流水线</div>
            )}
            {!loading && workflow ? (
              <div className="wf-writing-run-hint" aria-hidden>
                拖节点调整 · 空白处平移 · 滚轮缩放
              </div>
            ) : null}
          </div>

          <aside
            className="wf-writing-run-dock wf-structure-preview-info"
            style={{ flexBasis: INFO_DOCK_HEIGHT, height: INFO_DOCK_HEIGHT }}
            aria-label="工作流基础信息"
          >
            <div className="wf-structure-preview-info-row">
              <div className="wf-structure-preview-info-meta">
                <span className="wf-structure-preview-pill">{infoMeta.genre}</span>
                <span>{nodeCount} 节点</span>
                <span className="wf-structure-preview-dot" aria-hidden />
                <span>{edgeCount} 连线</span>
                {infoMeta.functions.slice(0, 3).map((label) => (
                  <span key={label} className="wf-market-tag">{label}</span>
                ))}
              </div>
              <span className={`wf-structure-preview-status ${downloaded ? 'is-done' : ''}`}>
                {downloaded ? '已下载' : '只读预览'}
              </span>
            </div>
            <p className={`wf-structure-preview-info-desc ${infoMeta.scenario ? '' : 'is-empty'}`}>
              {infoMeta.scenario || '暂无模板说明'}
            </p>
          </aside>
        </div>
      </div>
    </div>,
    document.body,
  )
}
