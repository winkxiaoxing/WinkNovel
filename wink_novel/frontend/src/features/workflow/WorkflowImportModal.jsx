import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { NODE_TYPES } from './nodeRegistry'
import { validateWorkflow } from './workflowValidator'
import { parseWorkflowImportPackage } from './workflowUtils'

function summarizeWorkflow(workflow) {
  const nodes = workflow?.nodes || []
  const edges = workflow?.edges || []
  const typeCounts = {}
  for (const n of nodes) {
    const t = n?.type || 'unknown'
    typeCounts[t] = (typeCounts[t] || 0) + 1
  }
  const typeLines = Object.entries(typeCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([type, count]) => {
      const label = NODE_TYPES[type]?.label || type
      return `${label} ×${count}`
    })
  const desc = String(workflow?.description || '').trim()
  return {
    name: workflow?.name || workflow?.id || '未命名工作流',
    id: workflow?.id || '—',
    description: desc ? (desc.length > 160 ? `${desc.slice(0, 160)}…` : desc) : '暂无描述',
    nodeCount: nodes.length,
    edgeCount: edges.length,
    variableCount: Array.isArray(workflow?.variables) ? workflow.variables.length : 0,
    typeLines,
  }
}

function makeDraftItem(workflow, sourceFile = '') {
  return {
    key: `${workflow?.id || 'wf'}-${Math.random().toString(36).slice(2, 8)}`,
    workflow,
    editName: String(workflow?.name || workflow?.id || '').trim(),
    editDescription: String(workflow?.description || '').trim(),
    sourceFile,
  }
}

export default function WorkflowImportModal({
  open,
  importing = false,
  onClose,
  onConfirm,
}) {
  const inputRef = useRef(null)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [fileNames, setFileNames] = useState([])
  const [items, setItems] = useState([])

  useEffect(() => {
    if (!open) {
      setDragging(false)
      setError('')
      setFileNames([])
      setItems([])
    }
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape' && !importing) onClose?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, importing, onClose])

  const isBatch = items.length > 1
  const single = items.length === 1 ? items[0] : null
  const singlePreview = useMemo(
    () => (single ? summarizeWorkflow(single.workflow) : null),
    [single],
  )

  const ingestFiles = useCallback(async (fileList) => {
    const files = [...(fileList || [])].filter(Boolean)
    if (!files.length) return
    setError('')
    const nextItems = []
    const names = []
    try {
      for (const file of files) {
        const name = file.name || 'workflow.json'
        if (!/\.json$/i.test(name) && file.type && !file.type.includes('json')) {
          throw new Error(`「${name}」不是 JSON 文件`)
        }
        names.push(name)
        let data
        try {
          data = JSON.parse(await file.text())
        } catch {
          throw new Error(`「${name}」JSON 解析失败`)
        }
        const parsedList = parseWorkflowImportPackage(data)
        for (const wf of parsedList) {
          const v = validateWorkflow(wf)
          if (!v.valid) {
            throw new Error(`「${wf.name || wf.id || name}」校验未通过：${v.errors?.[0] || '无效'}`)
          }
          nextItems.push(makeDraftItem(wf, name))
        }
      }
      setFileNames(names)
      setItems(nextItems)
    } catch (err) {
      setError(err?.message || '读取文件失败')
      setFileNames(names)
      setItems([])
    }
  }, [])

  const onDrop = (e) => {
    e.preventDefault()
    e.stopPropagation()
    setDragging(false)
    if (importing) return
    const files = e.dataTransfer?.files
    if (files?.length) ingestFiles(files)
  }

  const onDragOver = (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (!importing) setDragging(true)
  }

  const onDragLeave = (e) => {
    e.preventDefault()
    e.stopPropagation()
    setDragging(false)
  }

  const updateItem = (key, patch) => {
    setItems((prev) => prev.map((item) => (item.key === key ? { ...item, ...patch } : item)))
  }

  const handleConfirm = async () => {
    if (!items.length || importing || !onConfirm) return
    for (const item of items) {
      if (!String(item.editName || '').trim()) {
        setError('请为每条工作流填写名称')
        return
      }
    }
    setError('')
    try {
      const workflows = items.map((item) => ({
        ...item.workflow,
        name: String(item.editName || '').trim(),
        description: String(item.editDescription || '').trim(),
      }))
      await onConfirm(workflows)
    } catch (err) {
      setError(err?.message || '导入失败')
    }
  }

  if (!open) return null

  return createPortal(
    <div
      className="wf-modal-backdrop"
      role="presentation"
      onClick={importing ? undefined : onClose}
    >
      <div
        className={`wf-modal wf-modal--workflow-transfer ${isBatch ? 'is-batch' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-import-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="wf-modal-head">
          <h3 id="wf-import-title">导入工作流</h3>
          <p>支持单个或多个 JSON；也可导入含多条工作流的批量包</p>
        </header>

        <div className="wf-modal-body">
          <div
            className={`wf-transfer-dropzone ${dragging ? 'is-dragging' : ''} ${items.length ? 'has-file' : ''}`}
            role="button"
            tabIndex={0}
            aria-label="选择或拖放工作流文件"
            onClick={() => !importing && inputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                if (!importing) inputRef.current?.click()
              }
            }}
            onDrop={onDrop}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
          >
            <strong>{items.length ? '重新选择文件' : '将文件拖到此处'}</strong>
            <span>
              {items.length
                ? `${fileNames.join('、')} · 共 ${items.length} 条工作流`
                : '或点击选择一个或多个 .json 文件'}
            </span>
          </div>
          <input
            ref={inputRef}
            type="file"
            accept="application/json,.json"
            multiple
            hidden
            disabled={importing}
            onChange={(e) => {
              const files = e.target.files
              e.target.value = ''
              if (files?.length) ingestFiles(files)
            }}
          />

          {error ? <p className="wf-modal-error">{error}</p> : null}

          {single && singlePreview ? (
            <div className="wf-transfer-preview" aria-label="工作流预览">
              <label className="wf-field">
                <span>导入后名称</span>
                <input
                  type="text"
                  value={single.editName}
                  maxLength={80}
                  disabled={importing}
                  onChange={(e) => updateItem(single.key, { editName: e.target.value })}
                />
              </label>
              <label className="wf-field">
                <span>介绍 <em className="wf-field-optional">可改</em></span>
                <textarea
                  value={single.editDescription}
                  maxLength={500}
                  rows={3}
                  disabled={importing}
                  onChange={(e) => updateItem(single.key, { editDescription: e.target.value })}
                />
              </label>
              <div className="wf-transfer-preview-meta">
                <span>原 ID：{singlePreview.id}</span>
                <span>节点 {singlePreview.nodeCount}</span>
                <span>连线 {singlePreview.edgeCount}</span>
                {singlePreview.variableCount > 0 ? <span>变量 {singlePreview.variableCount}</span> : null}
              </div>
              {singlePreview.typeLines.length > 0 ? (
                <ul className="wf-transfer-preview-types">
                  {singlePreview.typeLines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {isBatch ? (
            <div className="wf-transfer-batch-list" aria-label="批量导入预览">
              {items.map((item, index) => {
                const preview = summarizeWorkflow(item.workflow)
                return (
                  <div key={item.key} className="wf-transfer-batch-item">
                    <div className="wf-transfer-batch-item-head">
                      <strong>{index + 1}. {preview.name}</strong>
                      <span>{preview.nodeCount} 节点 · {preview.edgeCount} 连线</span>
                    </div>
                    <label className="wf-field">
                      <span>导入后名称</span>
                      <input
                        type="text"
                        value={item.editName}
                        maxLength={80}
                        disabled={importing}
                        onChange={(e) => updateItem(item.key, { editName: e.target.value })}
                      />
                    </label>
                  </div>
                )
              })}
            </div>
          ) : null}
        </div>

        <footer className="wf-modal-foot">
          <button type="button" className="wf-btn-ghost" disabled={importing} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="wf-btn-raised"
            disabled={importing || !items.length}
            onClick={handleConfirm}
          >
            {importing
              ? '导入中…'
              : (isBatch ? `确定导入 ${items.length} 条` : '确定导入')}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
