import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { countReadyMotions } from '../petConstants'

function summarizeImportBundle(bundle) {
  const packs = Array.isArray(bundle?.packs) ? bundle.packs : []
  return packs.map((pack, index) => ({
    key: `${pack?.source_id || 'pack'}-${index}`,
    name: String(pack?.name || pack?.source_id || `形象 ${index + 1}`).trim() || `形象 ${index + 1}`,
    motionCount: Object.keys(pack?.animations || {}).length,
    hasPrototype: Boolean(pack?.images?.idle),
    fileCount: Object.keys(pack?.files || {}).length,
  }))
}

function PetIoBackdrop({ children, busy, onClose, labelledBy }) {
  return (
    <div
      className="wf-pet-io-backdrop"
      role="presentation"
      onClick={busy ? undefined : onClose}
    >
      <div
        className="wf-pet-io-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>
  )
}

export function PetPackImportModal({ open, busy = false, onClose, onConfirm }) {
  const inputRef = useRef(null)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [fileName, setFileName] = useState('')
  const [bundle, setBundle] = useState(null)

  useEffect(() => {
    if (!open) {
      setDragging(false)
      setError('')
      setFileName('')
      setBundle(null)
    }
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape' && !busy) onClose?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, busy, onClose])

  const preview = useMemo(() => (bundle ? summarizeImportBundle(bundle) : []), [bundle])

  const ingestFile = useCallback(async (file) => {
    if (!file) return
    setError('')
    const name = String(file.name || 'winkpet.json')
    if (!/\.json$/i.test(name) && file.type && !file.type.includes('json')) {
      setBundle(null)
      setFileName(name)
      setError('请选择 .winkpet.json 形象包文件')
      return
    }
    try {
      const text = await file.text()
      let data
      try {
        data = JSON.parse(text)
      } catch {
        throw new Error('文件不是有效的 JSON')
      }
      if (!data || data.format !== 'wink-desktop-pet-packs') {
        throw new Error('请选择 .winkpet.json 形象包文件')
      }
      const packs = Array.isArray(data.packs) ? data.packs : []
      if (!packs.length) throw new Error('导入文件中没有形象包')
      setFileName(name)
      setBundle(data)
    } catch (err) {
      setBundle(null)
      setFileName(name)
      setError(err?.message || '读取文件失败')
    }
  }, [])

  const onDrop = (event) => {
    event.preventDefault()
    event.stopPropagation()
    setDragging(false)
    if (busy) return
    const file = event.dataTransfer?.files?.[0]
    if (file) ingestFile(file)
  }

  const handleConfirm = async () => {
    if (!bundle || busy || !onConfirm) return
    setError('')
    try {
      await onConfirm(bundle)
    } catch (err) {
      setError(err?.message || '导入失败')
    }
  }

  if (!open) return null

  return createPortal(
    <PetIoBackdrop busy={busy} onClose={onClose} labelledBy="wf-pet-import-title">
      <header className="wf-pet-io-head">
        <h3 id="wf-pet-import-title">导入形象</h3>
        <p>支持 .winkpet.json；导入后出现在形象库中，不会覆盖现有形象。</p>
      </header>

      <div className="wf-pet-io-body">
        <div
          className={`wf-pet-io-drop${dragging ? ' is-on' : ''}${bundle ? ' has-file' : ''}`}
          role="button"
          tabIndex={0}
          aria-label="选择或拖入形象包文件"
          onClick={() => !busy && inputRef.current?.click()}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              if (!busy) inputRef.current?.click()
            }
          }}
          onDrop={onDrop}
          onDragOver={(event) => {
            event.preventDefault()
            event.stopPropagation()
            if (!busy) setDragging(true)
          }}
          onDragLeave={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setDragging(false)
          }}
        >
          <strong>{dragging ? '松开以放入' : (bundle ? '重新选择文件' : '将文件拖到此处')}</strong>
          <span>
            {bundle
              ? `${fileName} · ${preview.length} 个形象`
              : '或点击选择 .winkpet.json'}
          </span>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept=".json,.winkpet.json,application/json"
          hidden
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) ingestFile(file)
          }}
        />

        {error ? <p className="wf-pet-io-error" role="alert">{error}</p> : null}

        {preview.length > 0 ? (
          <ul className="wf-pet-io-list" aria-label="待导入形象">
            {preview.map((item) => (
              <li key={item.key}>
                <strong>{item.name}</strong>
                <span>
                  {item.hasPrototype ? '含原型图' : '无原型图'}
                  {' · '}
                  {item.motionCount} 组动作
                  {item.fileCount ? ` · ${item.fileCount} 个素材` : ''}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <footer className="wf-pet-io-foot">
        <button type="button" className="wf-pet-studio-btn" disabled={busy} onClick={onClose}>取消</button>
        <button
          type="button"
          className="wf-pet-studio-btn is-primary"
          disabled={busy || !bundle}
          onClick={handleConfirm}
        >
          {busy ? '导入中…' : (preview.length > 1 ? `确认导入 ${preview.length} 个` : '确认导入')}
        </button>
      </footer>
    </PetIoBackdrop>,
    document.body,
  )
}

export function PetPackExportModal({
  open,
  busy = false,
  packs = [],
  initialSelectedIds = null,
  onClose,
  onConfirm,
}) {
  const [selected, setSelected] = useState(() => new Set())
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) {
      setError('')
      return
    }
    const ids = Array.isArray(initialSelectedIds) && initialSelectedIds.length
      ? initialSelectedIds.map(String)
      : packs.map((pack) => String(pack.id))
    setSelected(new Set(ids.filter(Boolean)))
    setError('')
  }, [open, packs, initialSelectedIds])

  useEffect(() => {
    if (!open) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape' && !busy) onClose?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, busy, onClose])

  const selectedCount = selected.size
  const filename = `wink-pet-packs-${new Date().toISOString().slice(0, 10)}.winkpet.json`

  const toggle = (packId) => {
    const id = String(packId || '')
    if (!id || busy) return
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selectAll = () => {
    if (busy) return
    setSelected(new Set(packs.map((pack) => String(pack.id)).filter(Boolean)))
  }

  const clearAll = () => {
    if (busy) return
    setSelected(new Set())
  }

  const handleConfirm = async () => {
    if (busy || !onConfirm) return
    const ids = [...selected]
    if (!ids.length) {
      setError('请至少选择一个形象')
      return
    }
    setError('')
    try {
      await onConfirm(ids)
    } catch (err) {
      setError(err?.message || '导出失败')
    }
  }

  if (!open) return null

  return createPortal(
    <PetIoBackdrop busy={busy} onClose={onClose} labelledBy="wf-pet-export-title">
      <header className="wf-pet-io-head">
        <h3 id="wf-pet-export-title">导出形象</h3>
        <p>导出为 .winkpet.json，可在其他设备的形象库中一键导入。</p>
      </header>

      <div className="wf-pet-io-body">
        <div className="wf-pet-io-toolbar">
          <span>将保存为 {filename}</span>
          <div className="wf-pet-io-toolbar-actions">
            <button type="button" className="wf-pet-studio-link" disabled={busy || !packs.length} onClick={selectAll}>全选</button>
            <button type="button" className="wf-pet-studio-link" disabled={busy || !selectedCount} onClick={clearAll}>清空</button>
          </div>
        </div>

        {packs.length === 0 ? (
          <p className="wf-pet-io-empty">形象库为空，无法导出。</p>
        ) : (
          <ul className="wf-pet-io-check-list" aria-label="选择要导出的形象">
            {packs.map((pack) => {
              const id = String(pack.id || '')
              const motions = countReadyMotions(pack.animations)
              const checked = selected.has(id)
              return (
                <li key={id}>
                  <label className={`wf-pet-io-check${checked ? ' is-on' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy}
                      onChange={() => toggle(id)}
                    />
                    <span className="wf-pet-io-check-main">
                      <strong>{pack.name || id}</strong>
                      <em>
                        {pack.images?.idle ? '原型图已就绪' : '等待原型图'}
                        {' · '}
                        {motions} 组动作
                        {pack.is_active ? ' · 使用中' : ''}
                      </em>
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
        )}

        {error ? <p className="wf-pet-io-error" role="alert">{error}</p> : null}
      </div>

      <footer className="wf-pet-io-foot">
        <button type="button" className="wf-pet-studio-btn" disabled={busy} onClick={onClose}>取消</button>
        <button
          type="button"
          className="wf-pet-studio-btn is-primary"
          disabled={busy || !selectedCount}
          onClick={handleConfirm}
        >
          {busy ? '导出中…' : (selectedCount > 1 ? `确认导出 ${selectedCount} 个` : '确认导出')}
        </button>
      </footer>
    </PetIoBackdrop>,
    document.body,
  )
}
