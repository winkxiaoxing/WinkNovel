import { useEffect, useMemo, useState } from 'react'
import RefineModal from './RefineModal'
import { exportChapters, formatApiErrorMessage } from '../api'
import { resolveExportFilename, saveExportBlob } from '../exportSaveUtils'

function chapterHasContent(row) {
  return Number(row?.size) > 0
}

function buildDefaultRange(writtenRows) {
  if (!writtenRows.length) return { from: 1, to: 1 }
  const nums = writtenRows.map((row) => Number(row.chapter_number)).filter((n) => n > 0)
  return { from: Math.min(...nums), to: Math.max(...nums) }
}

export default function ChapterExportModal({
  open,
  onClose,
  novelName,
  displayName,
  chapters = [],
  onExported,
}) {
  const writtenRows = useMemo(
    () => (chapters || []).filter(chapterHasContent).sort(
      (a, b) => Number(a.chapter_number) - Number(b.chapter_number),
    ),
    [chapters],
  )

  const defaultRange = useMemo(() => buildDefaultRange(writtenRows), [writtenRows])

  const [scope, setScope] = useState('all')
  const [fromChapter, setFromChapter] = useState(defaultRange.from)
  const [toChapter, setToChapter] = useState(defaultRange.to)
  const [format, setFormat] = useState('txt')
  const [includeTitles, setIncludeTitles] = useState(true)
  const [utf8Bom, setUtf8Bom] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  const [successMsg, setSuccessMsg] = useState('')

  useEffect(() => {
    if (!open) return
    setScope('all')
    setFromChapter(defaultRange.from)
    setToChapter(defaultRange.to)
    setFormat('txt')
    setIncludeTitles(true)
    setUtf8Bom(false)
    setExporting(false)
    setError('')
    setSuccessMsg('')
  }, [open, defaultRange.from, defaultRange.to])

  const selectedRows = useMemo(() => {
    if (scope === 'all') return writtenRows
    const from = Math.min(Number(fromChapter) || 0, Number(toChapter) || 0)
    const to = Math.max(Number(fromChapter) || 0, Number(toChapter) || 0)
    return writtenRows.filter((row) => {
      const num = Number(row.chapter_number)
      return num >= from && num <= to
    })
  }, [scope, fromChapter, toChapter, writtenRows])

  const totalChars = useMemo(
    () => selectedRows.reduce((sum, row) => sum + Number(row.size || 0), 0),
    [selectedRows],
  )

  const _previewWordLabel = useMemo(() => {
    if (totalChars >= 10000) {
      return `${Math.round(totalChars / 1000) / 10} 万`
    }
    return `${totalChars} `
  }, [totalChars])

  const canExport = selectedRows.length > 0 && !exporting

  const handleExport = async () => {
    if (!canExport) return
    setExporting(true)
    setError('')
    setSuccessMsg('')
    const body = {
      format,
      structure: 'separate',
      include_titles: includeTitles,
      utf8_bom: format === 'txt' ? utf8Bom : false,
    }
    if (scope === 'range') {
      body.from_chapter = Math.min(Number(fromChapter) || 0, Number(toChapter) || 0)
      body.to_chapter = Math.max(Number(fromChapter) || 0, Number(toChapter) || 0)
    }
    try {
      const response = await exportChapters(novelName, body)
      const blob = response?.data
      const mimeType = response?.headers?.['content-type']
        || response?.headers?.['Content-Type']
        || 'application/zip'
      const fallbackName = `${displayName || novelName}_章节导出.zip`
      const filename = resolveExportFilename(response, fallbackName)
      const result = await saveExportBlob(blob, filename, mimeType)
      if (result.method === 'cancelled') {
        setSuccessMsg('')
        return
      }
      const count = Number(response?.headers?.['x-export-chapter-count']
        || response?.headers?.['X-Export-Chapter-Count']
        || selectedRows.length)
      setSuccessMsg(`已导出 ${count} 章${result.method === 'download' ? '（已保存到浏览器默认下载目录）' : ''}`)
      onExported?.({ chapterCount: count, filename, method: result.method })
    } catch (err) {
      if (err?.response?.data instanceof Blob) {
        try {
          const text = await err.response.data.text()
          const parsed = JSON.parse(text)
          setError(parsed?.detail || '导出失败')
          return
        } catch {
          setError('导出失败')
          return
        }
      }
      setError(formatApiErrorMessage(err, '导出失败'))
    } finally {
      setExporting(false)
    }
  }

  return (
    <RefineModal
      open={open}
      title="导出章节"
      onClose={onClose}
      width="480px"
      footer={(
        <>
          <button type="button" className="btn-ghost" onClick={onClose} disabled={exporting}>
            取消
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={handleExport}
            disabled={!canExport}
          >
            {exporting ? '导出中…' : '选择位置并导出'}
          </button>
        </>
      )}
    >
      <div className="chapter-export-modal">
        {!writtenRows.length ? (
          <p className="chapter-export-empty">当前还没有可导出的章节正文。</p>
        ) : (
          <>
            <section className="chapter-export-section">
              <div className="chapter-export-label">导出范围</div>
              <label className="chapter-export-option">
                <input
                  type="radio"
                  name="chapter-export-scope"
                  checked={scope === 'all'}
                  onChange={() => setScope('all')}
                />
                <span>全部已写章节（{writtenRows.length} 章）</span>
              </label>
              <label className="chapter-export-option">
                <input
                  type="radio"
                  name="chapter-export-scope"
                  checked={scope === 'range'}
                  onChange={() => setScope('range')}
                />
                <span>指定范围</span>
              </label>
              {scope === 'range' && (
                <div className="chapter-export-range">
                  <span>第</span>
                  <input
                    type="number"
                    min={defaultRange.from}
                    max={defaultRange.to}
                    value={fromChapter}
                    onChange={(e) => setFromChapter(e.target.value)}
                  />
                  <span>章 至 第</span>
                  <input
                    type="number"
                    min={defaultRange.from}
                    max={defaultRange.to}
                    value={toChapter}
                    onChange={(e) => setToChapter(e.target.value)}
                  />
                  <span>章</span>
                </div>
              )}
            </section>

            <section className="chapter-export-section">
              <div className="chapter-export-label">保存格式</div>
              <p className="chapter-export-hint">每章单独一个文件，打包为 ZIP 压缩包</p>
              <label className="chapter-export-option">
                <input
                  type="radio"
                  name="chapter-export-format"
                  checked={format === 'txt'}
                  onChange={() => setFormat('txt')}
                />
                <span>TXT 纯文本</span>
              </label>
              <label className="chapter-export-option">
                <input
                  type="radio"
                  name="chapter-export-format"
                  checked={format === 'docx'}
                  onChange={() => setFormat('docx')}
                />
                <span>DOCX Word 文档</span>
              </label>
            </section>

            <section className="chapter-export-section">
              <div className="chapter-export-label">选项</div>
              <label className="chapter-export-option">
                <input
                  type="checkbox"
                  checked={includeTitles}
                  onChange={(e) => setIncludeTitles(e.target.checked)}
                />
                <span>包含章节标题</span>
              </label>
              {format === 'txt' && (
                <label className="chapter-export-option">
                  <input
                    type="checkbox"
                    checked={utf8Bom}
                    onChange={(e) => setUtf8Bom(e.target.checked)}
                  />
                  <span>UTF-8 BOM（兼容部分 Windows 编辑器）</span>
                </label>
              )}
            </section>

            <p className="chapter-export-preview">
              {selectedRows.length > 0 ? (
                <>
                  将导出 <strong>{selectedRows.length}</strong> 章
                </>
              ) : (
                <>所选范围内没有可导出的章节正文</>
              )}
            </p>
          </>
        )}
        {error && <p className="chapter-export-error">{error}</p>}
        {successMsg && <p className="chapter-export-success">{successMsg}</p>}
      </div>
    </RefineModal>
  )
}
