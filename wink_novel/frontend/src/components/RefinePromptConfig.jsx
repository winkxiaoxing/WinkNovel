import { useCallback, useEffect, useMemo, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import PresetSourceTag from './PresetSourceTag'
import {
  formatApiErrorMessage,
  listRefinePromptPresets,
  createRefinePromptPreset,
  getRefinePromptPreset,
  updateRefinePromptPreset,
  activateRefinePromptPreset,
  deleteRefinePromptPreset,
  renameRefinePromptPreset,
} from '../api'
import RefineModal from './RefineModal'

function sortPresets(items, active) {
  return [...items].sort((a, b) => {
    const aa = a?.filename === active ? 1 : (a?.active ? 1 : 0)
    const bb = b?.filename === active ? 1 : (b?.active ? 1 : 0)
    if (aa !== bb) return bb - aa
    const am = Number(a?.mtime || 0)
    const bm = Number(b?.mtime || 0)
    if (am !== bm) return bm - am
    return String(a?.filename || '').localeCompare(String(b?.filename || ''), 'zh-Hans-CN')
  })
}

export default function RefinePromptConfig() {
  const [presets, setPresets] = useState([])
  const [activeFilename, setActiveFilename] = useState('')
  const [selectedFilename, setSelectedFilename] = useState('')
  const [text, setText] = useState('')
  const [draft, setDraft] = useState('')
  const [listLoading, setListLoading] = useState(false)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [activating, setActivating] = useState(false)
  const [newName, setNewName] = useState('')
  const [mode, setMode] = useState('edit')
  const [msg, setMsg] = useState('')
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [renameError, setRenameError] = useState('')
  const [deleteTarget, setDeleteTarget] = useState(null)

  const loadList = useCallback(async (keepSelection = true) => {
    setListLoading(true)
    try {
      const r = await listRefinePromptPresets()
      const active = r?.data?.active || ''
      const items = sortPresets(r?.data?.presets || [], active)
      setPresets(items)
      setActiveFilename(active)
      if (items.length) {
        setSelectedFilename((prev) => {
          if (keepSelection && prev && items.some((p) => p.filename === prev)) return prev
          return items.find((p) => p.active)?.filename || items[0].filename
        })
      }
    } catch {
      setPresets([])
      setActiveFilename('')
    } finally {
      setListLoading(false)
    }
  }, [])

  useEffect(() => {
    loadList(false)
  }, [loadList])

  useEffect(() => {
    if (!selectedFilename) {
      setText('')
      setDraft('')
      return
    }
    let cancelled = false
    setLoading(true)
    getRefinePromptPreset(selectedFilename)
      .then((r) => {
        if (cancelled) return
        const content = String(r?.data?.content ?? '')
        setText(content)
        setDraft(content)
      })
      .catch((e) => {
        if (!cancelled) {
          setText('')
          setDraft(`（加载失败：${formatApiErrorMessage(e, '未知')}）`)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [selectedFilename])

  const selectedMeta = useMemo(
    () => presets.find((p) => p.filename === selectedFilename),
    [presets, selectedFilename],
  )

  const previewHtml = useMemo(() => {
    if (mode !== 'preview') return ''
    const raw = marked.parse(draft || '', { async: false })
    return DOMPurify.sanitize(String(raw || ''))
  }, [draft, mode])

  const savePreset = async () => {
    if (!selectedFilename) return
    setSaving(true)
    setMsg('')
    try {
      await updateRefinePromptPreset(selectedFilename, draft)
      setText(draft)
      setMsg('已保存')
      await loadList()
      setTimeout(() => setMsg(''), 2000)
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '保存失败'))
    } finally {
      setSaving(false)
    }
  }

  const handleCreate = async () => {
    const name = String(newName || '').trim()
    if (!name) return
    setMsg('')
    try {
      const r = await createRefinePromptPreset(name, '')
      const fn = r?.data?.filename
      setNewName('')
      await loadList()
      if (fn) setSelectedFilename(fn)
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '创建失败'))
    }
  }

  const handleActivate = async () => {
    if (!selectedFilename) return
    setActivating(true)
    setMsg('')
    try {
      await activateRefinePromptPreset(selectedFilename)
      await loadList()
      setMsg('已设为全局默认（未单独配置的小说将使用此提示词）')
      setTimeout(() => setMsg(''), 2500)
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '启用失败'))
    } finally {
      setActivating(false)
    }
  }

  const confirmDelete = async () => {
    const fn = deleteTarget
    if (!fn) return
    const p = presets.find((x) => x.filename === fn)
    if (p?.active) {
      setRenameError('已启用的提示词不能删除')
      return
    }
    if (p?.deletable === false) {
      setRenameError('官方内置提示词不可删除')
      return
    }
    try {
      await deleteRefinePromptPreset(fn)
      if (selectedFilename === fn) setSelectedFilename('')
      setDeleteTarget(null)
      await loadList()
    } catch (e) {
      setRenameError(formatApiErrorMessage(e, '删除失败'))
    }
  }

  const openRename = () => {
    if (!selectedFilename) return
    setRenameValue(selectedFilename)
    setRenameError('')
    setRenameOpen(true)
  }

  const submitRename = async () => {
    const next = renameValue.trim()
    if (!next || next === selectedFilename) {
      setRenameOpen(false)
      return
    }
    try {
      const r = await renameRefinePromptPreset(selectedFilename, next)
      const newFn = r?.data?.filename || next
      await loadList()
      setSelectedFilename(newFn)
      setRenameOpen(false)
    } catch (e) {
      setRenameError(formatApiErrorMessage(e, '重命名失败'))
    }
  }

  const displayName = (fn) => String(fn || '').replace(/\.md$/i, '')

  return (
    <div className="refine-prompt-config">

      <div className="refine-prompt-config-layout">
        <aside className="refine-prompt-list-panel">
          <div className="refine-prompt-list-head">
            <span className="refine-nav-section-title">预设列表</span>
          </div>
          <div className="refine-prompt-create-row">
            <input
              className="config-input"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="新预设名称"
              onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
            />
            <button type="button" className="refine-icon-btn" onClick={handleCreate} title="新增" disabled={listLoading}>
              +
            </button>
          </div>
          <div className="refine-prompt-list-scroll">
            {listLoading ? (
              <p className="refine-nav-loading">加载中…</p>
            ) : presets.length === 0 ? (
              <p className="refine-empty-hint-only">暂无预设，请先新增</p>
            ) : (
              <ul className="refine-nav-list">
                {presets.map((p) => {
                  const active = selectedFilename === p.filename
                  const isLive = !!p.active
                  return (
                    <li key={p.filename} className="refine-prompt-list-row">
                      <div
                        className={`refine-prompt-list-card-wrap${active ? ' is-active' : ''}${isLive ? ' is-live' : ''}`}
                      >
                        <button
                          type="button"
                          className="refine-prompt-list-card"
                          onClick={() => setSelectedFilename(p.filename)}
                        >
                          <span className="refine-prompt-list-card-top">
                            <span className="refine-prompt-list-card-name">{displayName(p.filename)}</span>
                            <PresetSourceTag source={p.source} />
                            {isLive && <span className="refine-prompt-live-tag">全局默认</span>}
                          </span>
                          <span className="refine-prompt-list-card-intro">{p.intro || '—'}</span>
                        </button>
                        <button
                          type="button"
                          className="refine-prompt-list-del"
                          title={
                            isLive
                              ? '生效中的预设不可删除'
                              : p.deletable === false
                                ? '官方内置提示词不可删除'
                                : '删除'
                          }
                          disabled={isLive || p.deletable === false}
                          aria-disabled={isLive || p.deletable === false}
                          onClick={(e) => {
                            e.stopPropagation()
                            if (!isLive && p.deletable !== false) setDeleteTarget(p.filename)
                          }}
                        >
                          ×
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </aside>

        <section className="refine-prompt-editor-panel">
          {!selectedFilename ? (
            <div className="refine-empty refine-empty--in-panel">
              <span className="refine-empty-icon" aria-hidden>📝</span>
              <p className="refine-empty-title">选择左侧预设</p>
              <p className="refine-empty-hint">或新建一条润色提示词后开始编辑</p>
            </div>
          ) : (
            <>
              <div className="refine-prompt-editor-toolbar">
                <div className="refine-prompt-editor-heading">
                  <h2 className="refine-prompt-editor-title">
                    {displayName(selectedFilename)}
                    <PresetSourceTag source={selectedMeta?.source} />
                  </h2>
                  {selectedMeta?.active && <span className="refine-prompt-live-tag">全局默认</span>}
                </div>
                <div className="refine-toolbar-group">
                  <button
                    type="button"
                    className={`btn-small btn-ghost${mode === 'preview' ? ' is-active' : ''}`}
                    onClick={() => setMode('preview')}
                  >
                    预览
                  </button>
                  <button
                    type="button"
                    className={`btn-small btn-ghost${mode === 'edit' ? ' is-active' : ''}`}
                    onClick={() => setMode('edit')}
                  >
                    编辑
                  </button>
                  <span className="refine-toolbar-divider" aria-hidden />
                  <button type="button" className="btn-small btn-ghost" onClick={openRename}>重命名</button>
                  <button
                    type="button"
                    className="btn-small btn-primary"
                    onClick={savePreset}
                    disabled={saving || draft === text}
                  >
                    {saving ? '保存中…' : '保存'}
                  </button>
                  <button
                    type="button"
                    className="btn-small btn-refine"
                    onClick={handleActivate}
                    disabled={activating || selectedFilename === activeFilename}
                  >
                    {activating ? '启用中…' : selectedFilename === activeFilename ? '已设为全局默认' : '设为全局默认'}
                  </button>
                </div>
              </div>
              {msg && <p className="refine-prompt-config-msg">{msg}</p>}
              <div className="refine-prompt-editor-body">
                {loading ? (
                  <p className="refine-nav-loading">加载中…</p>
                ) : mode === 'preview' ? (
                  <div
                    className="refine-prompt-preview markdown-body"
                    dangerouslySetInnerHTML={{ __html: previewHtml }}
                  />
                ) : (
                  <textarea
                    className="content-editor refine-prompt-textarea"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    spellCheck={false}
                    placeholder="在此编写润色执行指导（Markdown）…"
                  />
                )}
              </div>
            </>
          )}
        </section>
      </div>

      <RefineModal
        open={renameOpen}
        title="重命名预设"
        onClose={() => setRenameOpen(false)}
        footer={(
          <>
            <button type="button" className="btn-ghost" onClick={() => setRenameOpen(false)}>取消</button>
            <button type="button" className="btn-primary" onClick={submitRename}>保存</button>
          </>
        )}
      >
        <label className="refine-field">
          <span className="refine-field-label">文件名</span>
          <input
            className="config-input"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && submitRename()}
          />
        </label>
        {renameError && <p className="refine-field-error">{renameError}</p>}
      </RefineModal>

      <RefineModal
        open={!!deleteTarget}
        title="删除预设"
        onClose={() => { setDeleteTarget(null); setRenameError('') }}
        footer={(
          <>
            <button type="button" className="btn-ghost" onClick={() => setDeleteTarget(null)}>取消</button>
            <button type="button" className="refine-modal-btn-danger btn-primary" onClick={confirmDelete}>删除</button>
          </>
        )}
      >
        <p className="refine-modal-message">确定删除「{displayName(deleteTarget)}」？</p>
        {renameError && <p className="refine-field-error">{renameError}</p>}
      </RefineModal>
    </div>
  )
}
