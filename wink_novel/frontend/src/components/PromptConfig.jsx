import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  formatApiErrorMessage,
  listWriterPromptPresets,
  createWriterPromptPreset,
  getWriterPromptPreset,
  updateWriterPromptPreset,
  activateWriterPromptPreset,
  deleteWriterPromptPreset,
  renameWriterPromptPreset,
  createWriterPromptGroup,
  updateWriterPromptGroup,
  deleteWriterPromptGroup,
  assignWriterPromptPresetGroup,
} from '../api'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import PresetSourceTag, { presetSourceLabel } from './PresetSourceTag'
import RefinePromptConfig from './RefinePromptConfig'

const PROMPT_SECTIONS = [
  { key: 'writer', label: '正文提示词' },
  { key: 'refine', label: '润色提示词' },
]

const UNGROUPED_ID = ''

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

function PresetRow({ preset, selectedFilename, groups, onSelect, onDelete, onMoveGroup }) {
  const p = preset
  return (
    <div className={`prompt-project-item ${selectedFilename === p.filename ? 'active' : ''}`}>
      <div
        role="button"
        tabIndex={0}
        className="prompt-project-item-main"
        onClick={() => onSelect(p.filename)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onSelect(p.filename)
          }
        }}
      >
        <div className="prompt-project-toprow">
          <div className="prompt-project-name">
            <span className="prompt-project-filename" title={p.filename}>{p.filename}</span>
            <PresetSourceTag source={p.source} />
            {p.active && <span className="prompt-chip">全局默认</span>}
          </div>
          <span className="prompt-item-actions" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="prompt-del-btn"
              title={
                p.active
                  ? '已启用的提示词不能删除'
                  : p.deletable === false
                    ? '官方内置提示词不可删除'
                    : '删除'
              }
              disabled={!!p.active || p.deletable === false}
              onClick={() => onDelete(p.filename)}
            >
              删除
            </button>
          </span>
        </div>
        <div className="prompt-project-desc">
          {p.mtime ? `更新：${new Date(p.mtime * 1000).toLocaleString()}` : '—'}
          {typeof p.size === 'number' ? ` · ${Math.round(p.size / 1024 * 10) / 10}KB` : ''}
        </div>
      </div>
      <div className="prompt-project-toolbar" onClick={(e) => e.stopPropagation()}>
        <label className="prompt-group-move-label">
          <span className="prompt-group-move-label-text">分组</span>
          <select
            className="prompt-group-move-select"
            value={p.group_id || UNGROUPED_ID}
            title="切换分组"
            onChange={(e) => onMoveGroup(p.filename, e.target.value)}
          >
            <option value={UNGROUPED_ID}>未分组</option>
            {(groups || []).map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
          </select>
        </label>
      </div>
    </div>
  )
}

export default function PromptConfig({ onBack, initialSection = 'writer' }) {
  const [section, setSection] = useState(() => (
    PROMPT_SECTIONS.some((s) => s.key === initialSection) ? initialSection : 'writer'
  ))
  const [listLoading, setListLoading] = useState(false)
  const [presets, setPresets] = useState([])
  const [groups, setGroups] = useState([])
  const [activeFilename, setActiveFilename] = useState('')
  const [selectedFilename, setSelectedFilename] = useState('')

  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [activating, setActivating] = useState(false)
  const [msg, setMsg] = useState('')
  const [mtime, setMtime] = useState(null)
  const [text, setText] = useState('')
  const [draft, setDraft] = useState('')

  const [newName, setNewName] = useState('')
  const [newGroupId, setNewGroupId] = useState('')
  const [newGroupName, setNewGroupName] = useState('')
  const [mode, setMode] = useState('preview') // preview | edit

  const msgTimerRef = useRef(null)
  const setTempMsg = (t) => {
    setMsg(t)
    try {
      if (msgTimerRef.current) clearTimeout(msgTimerRef.current)
      if (t) msgTimerRef.current = setTimeout(() => setMsg(''), 3500)
    } catch { /* ignore */ }
  }

  const loadList = useCallback(async () => {
    setListLoading(true)
    try {
      const r = await listWriterPromptPresets()
      const rawItems = r?.data?.presets || []
      const active = String(r?.data?.active || '')
      const items = sortPresets(rawItems, active)
      const gs = [...(r?.data?.groups || [])].sort(
        (a, b) => (Number(a?.order) || 0) - (Number(b?.order) || 0),
      )
      setPresets(items)
      setGroups(gs)
      setActiveFilename(active)
      setSelectedFilename((prev) => prev || active || (items[0]?.filename || ''))
    } catch {
      setPresets([])
      setGroups([])
    } finally {
      setListLoading(false)
    }
  }, [])

  const loadPreset = useCallback(async (filename) => {
    if (!filename) return
    setLoading(true)
    setTempMsg('')
    try {
      const r = await getWriterPromptPreset(filename)
      const content = String(r?.data?.content ?? '')
      setText(content)
      setDraft(content)
      setMtime(r?.data?.mtime ?? null)
      setActiveFilename((r?.data?.active ? filename : activeFilename) || activeFilename)
    } catch (e) {
      setText('')
      setDraft('')
      setMtime(null)
      setTempMsg('✗ 加载失败：' + formatApiErrorMessage(e, '未知错误'))
    } finally {
      setLoading(false)
    }
  }, [activeFilename])

  const savePreset = useCallback(async () => {
    if (!selectedFilename) return
    setSaving(true)
    setTempMsg('')
    try {
      const r = await updateWriterPromptPreset(selectedFilename, draft)
      const content = String(r?.data?.content ?? '')
      setText(content)
      setDraft(content)
      setMtime(r?.data?.mtime ?? null)
      setTempMsg('✓ 已保存')
      await loadList()
    } catch (e) {
      setTempMsg('✗ 保存失败：' + formatApiErrorMessage(e, '未知错误'))
    } finally {
      setSaving(false)
    }
  }, [selectedFilename, draft, loadList])

  const handleCreate = useCallback(async () => {
    const name = String(newName || '').trim()
    if (!name) { setTempMsg('✗ 名称不能为空'); return }
    try {
      const r = await createWriterPromptPreset(name, '', newGroupId || '')
      const fn = r?.data?.filename
      await loadList()
      if (fn) setSelectedFilename(fn)
      setNewName('')
      setTempMsg('✓ 已创建')
    } catch (e) {
      setTempMsg('✗ 创建失败：' + formatApiErrorMessage(e, '未知错误'))
    }
  }, [newName, newGroupId, loadList])

  const handleActivate = useCallback(async () => {
    if (!selectedFilename) return
    setActivating(true)
    setTempMsg('')
    try {
      const r = await activateWriterPromptPreset(selectedFilename)
      setActiveFilename(r?.data?.active || selectedFilename)
      setTempMsg('✓ 已设为全局默认（未单独配置的小说将使用此提示词）')
      await loadList()
    } catch (e) {
      setTempMsg('✗ 启用失败：' + formatApiErrorMessage(e, '未知错误'))
    } finally {
      setActivating(false)
    }
  }, [selectedFilename, loadList])

  const handleDelete = useCallback(async (filename) => {
    const fn = String(filename || '').trim()
    if (!fn) return
    const ok = window.confirm(`确定删除提示词：${fn} ？\n（删除后不可恢复）`)
    if (!ok) return
    setTempMsg('')
    try {
      await deleteWriterPromptPreset(fn)
      if (selectedFilename === fn) {
        const remain = presets.filter((p) => p.filename !== fn)
        const next = remain[0]?.filename || ''
        setSelectedFilename(next)
      }
      await loadList()
      setTempMsg('✓ 已删除')
    } catch (e) {
      setTempMsg('✗ 删除失败：' + formatApiErrorMessage(e, '未知错误'))
    }
  }, [selectedFilename, presets, loadList])

  const handleRename = useCallback(async () => {
    if (!selectedFilename) return
    const next = window.prompt('重命名为（可带 .md / 不带会自动补）', selectedFilename)
    if (!next) return
    setTempMsg('')
    try {
      const r = await renameWriterPromptPreset(selectedFilename, next)
      const newFn = r?.data?.filename
      if (newFn) {
        setSelectedFilename(newFn)
        if (selectedFilename === activeFilename) setActiveFilename(newFn)
      }
      await loadList()
      setTempMsg('✓ 已重命名')
    } catch (e) {
      setTempMsg('✗ 重命名失败：' + formatApiErrorMessage(e, '未知错误'))
    }
  }, [selectedFilename, activeFilename, loadList])

  const handleCreateGroup = useCallback(async () => {
    const name = String(newGroupName || '').trim()
    if (!name) { setTempMsg('✗ 分组名称不能为空'); return }
    try {
      await createWriterPromptGroup(name)
      setNewGroupName('')
      await loadList()
      setTempMsg('✓ 已创建分组')
    } catch (e) {
      setTempMsg('✗ 创建分组失败：' + formatApiErrorMessage(e, '未知错误'))
    }
  }, [newGroupName, loadList])

  const handleDeleteGroup = useCallback(async (groupId, groupName, builtin) => {
    if (builtin) {
      setTempMsg('✗ 内置分组不可删除')
      return
    }
    const ok = window.confirm(`确定删除分组「${groupName}」？\n组内提示词将变为未分组。`)
    if (!ok) return
    try {
      await deleteWriterPromptGroup(groupId)
      await loadList()
      setTempMsg('✓ 已删除分组')
    } catch (e) {
      setTempMsg('✗ 删除分组失败：' + formatApiErrorMessage(e, '未知错误'))
    }
  }, [loadList])

  const toggleGroupCollapsed = useCallback(async (group) => {
    const gid = group?.id
    if (!gid) return
    const next = !(group?.collapsed ?? true)
    try {
      await updateWriterPromptGroup(gid, { collapsed: next })
      setGroups((prev) => prev.map((g) => (g.id === gid ? { ...g, collapsed: next } : g)))
    } catch {
      setGroups((prev) => prev.map((g) => (g.id === gid ? { ...g, collapsed: next } : g)))
    }
  }, [])

  const handleMoveGroup = useCallback(async (filename, groupId) => {
    try {
      await assignWriterPromptPresetGroup(filename, groupId || '')
      await loadList()
    } catch (e) {
      setTempMsg('✗ 移动失败：' + formatApiErrorMessage(e, '未知错误'))
    }
  }, [loadList])

  useEffect(() => { loadList() }, [loadList])

  useEffect(() => {
    if (PROMPT_SECTIONS.some((s) => s.key === initialSection)) {
      setSection(initialSection)
    }
  }, [initialSection])

  useEffect(() => {
    if (!selectedFilename) return
    loadPreset(selectedFilename)
    setMode('preview')
  }, [selectedFilename, loadPreset])

  const previewHtml = useMemo(() => {
    try {
      const raw = marked.parse(String(draft || ''), {
        gfm: true,
        breaks: true,
      })
      return DOMPurify.sanitize(String(raw || ''), {
        USE_PROFILES: { html: true },
        ADD_TAGS: ['table', 'thead', 'tbody', 'tr', 'th', 'td'],
        ADD_ATTR: ['align'],
      })
    } catch {
      return ''
    }
  }, [draft])

  const selectedMeta = useMemo(() => {
    const fn = selectedFilename
    if (!fn) return null
    return (presets || []).find((p) => p.filename === fn) || null
  }, [presets, selectedFilename])

  const presetsByGroup = useMemo(() => {
    const map = new Map()
    for (const g of groups) map.set(g.id, [])
    const ungrouped = []
    for (const p of presets) {
      const gid = p.group_id || UNGROUPED_ID
      if (gid && map.has(gid)) map.get(gid).push(p)
      else ungrouped.push(p)
    }
    return { map, ungrouped }
  }, [presets, groups])

  const renderPresetList = (items) => {
    if (!items?.length) return <p className="prompt-group-empty">（空）</p>
    return items.map((p) => (
      <PresetRow
        key={p.filename}
        preset={p}
        selectedFilename={selectedFilename}
        groups={groups}
        onSelect={setSelectedFilename}
        onDelete={handleDelete}
        onMoveGroup={handleMoveGroup}
      />
    ))
  }

  return (
    <div className="prompt-view">
      <div className="prompt-head">
        <div>
          <h2 className="prompt-title">提示词</h2>
          <div className="prompt-sub">
            {section === 'writer'
              ? '正文写作提示词按分组管理 · 启用会同步到后台 hard_rules.md'
              : '润色提示词预设 · 启用后作为全局默认，未单独配置的小说将使用此条'}
          </div>
        </div>
        <div className="prompt-actions">
          {section === 'writer' && msg && (
            <span className={`config-msg ${msg.startsWith('✗') ? 'error' : ''}`}>{msg}</span>
          )}
          <button type="button" className="btn-ghost" onClick={onBack}>← 返回</button>
        </div>
      </div>

      <div className="prompt-section-segment" role="tablist" aria-label="提示词类型">
        {PROMPT_SECTIONS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={section === tab.key}
            className={`prompt-section-tab${section === tab.key ? ' is-active' : ''}`}
            onClick={() => setSection(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {section === 'refine' ? (
        <div className="prompt-refine-embed">
          <RefinePromptConfig />
        </div>
      ) : (
        <div className="prompt-project-layout">
        <aside className="prompt-project-list">
          <div className="prompt-panel-title">提示词列表</div>

          <div className="prompt-create-group">
            <input
              className="config-input"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="新分组名称"
            />
            <button type="button" className="btn-ghost prompt-btn-compact" onClick={handleCreateGroup} disabled={listLoading}>
              + 分组
            </button>
          </div>

          <div className="prompt-create">
            <input
              className="config-input"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="新提示词名（如：我的风格A.md）"
            />
            <select
              className="config-input prompt-create-group-select"
              value={newGroupId}
              onChange={(e) => setNewGroupId(e.target.value)}
              title="创建到分组"
            >
              <option value="">未分组</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>{g.name}</option>
              ))}
            </select>
            <button type="button" className="btn-primary" onClick={handleCreate} disabled={listLoading}>+ 新增提示词</button>
          </div>

          <div className="prompt-project-items">
            {listLoading ? (
              <p className="empty-hint">加载中...</p>
            ) : presets.length === 0 ? (
              <p className="empty-hint">暂无提示词，先新增一个</p>
            ) : (
              <>
                {groups.map((g) => {
                  const items = presetsByGroup.map.get(g.id) || []
                  const collapsed = g.collapsed ?? true
                  return (
                    <section key={g.id} className="prompt-group-section">
                      <div className="prompt-group-header">
                        <button
                          type="button"
                          className="prompt-group-toggle"
                          onClick={() => toggleGroupCollapsed({ ...g, collapsed })}
                          aria-expanded={!collapsed}
                        >
                          <span className="prompt-group-chevron">{collapsed ? '▸' : '▾'}</span>
                          <span className="prompt-group-name">{g.name}</span>
                          {g.builtin && <span className="prompt-group-badge">内置</span>}
                          <span className="prompt-group-count">{items.length}</span>
                        </button>
                        {!g.builtin && (
                          <button
                            type="button"
                            className="prompt-group-del"
                            title="删除分组"
                            onClick={() => handleDeleteGroup(g.id, g.name, g.builtin)}
                          >
                            ×
                          </button>
                        )}
                      </div>
                      {!collapsed && (
                        <div className="prompt-group-body">
                          {renderPresetList(items)}
                        </div>
                      )}
                    </section>
                  )
                })}
                {presetsByGroup.ungrouped.length > 0 && (
                  <section className="prompt-group-section">
                    <div className="prompt-group-header">
                      <span className="prompt-group-name prompt-group-name--static">未分组</span>
                      <span className="prompt-group-count">{presetsByGroup.ungrouped.length}</span>
                    </div>
                    <div className="prompt-group-body">
                      {renderPresetList(presetsByGroup.ungrouped)}
                    </div>
                  </section>
                )}
              </>
            )}
          </div>
        </aside>

        <section className="prompt-project-main">
          {!selectedFilename ? (
            <p className="empty-hint">← 请选择一个提示词</p>
          ) : (
            <>
              <div className="prompt-meta-strip">
                <div className="prompt-meta-pill">
                  <span className="k">来源</span>
                  <span className="v">{presetSourceLabel(selectedMeta?.source) || '—'}</span>
                </div>
                <div className="prompt-meta-pill">
                  <span className="k">状态</span>
                  <span className="v">{selectedFilename === activeFilename ? '生效中' : '备用'}</span>
                </div>
                <div className="prompt-meta-pill">
                  <span className="k">分组</span>
                  <span className="v">
                    {groups.find((g) => g.id === selectedMeta?.group_id)?.name || '未分组'}
                  </span>
                </div>
                <div className="prompt-meta-pill">
                  <span className="k">大小</span>
                  <span className="v">{typeof selectedMeta?.size === 'number' ? `${Math.round(selectedMeta.size / 1024 * 10) / 10}KB` : '—'}</span>
                </div>
                <div className="prompt-meta-pill">
                  <span className="k">更新</span>
                  <span className="v">{selectedMeta?.mtime ? new Date(selectedMeta.mtime * 1000).toLocaleString() : '—'}</span>
                </div>
              </div>

              {loading ? (
                <p className="empty-hint">加载中...</p>
              ) : (
                <div className="prompt-doc">
                  <div className="prompt-doc-titlebar">
                    <div className="prompt-doc-title">
                      <div className="prompt-doc-h1">
                        {selectedFilename}
                        <PresetSourceTag source={selectedMeta?.source} />
                      </div>
                      <div className="prompt-doc-sub">
                        全局默认（兜底）：{activeFilename || '（未记录）'} {selectedFilename === activeFilename ? '（本条为全局默认）' : ''}
                        {mtime ? <span className="prompt-sub-meta"> · mtime: {new Date(mtime * 1000).toLocaleString()}</span> : null}
                      </div>
                    </div>
                    <div className="prompt-doc-actions">
                      <button type="button" className="btn-primary" onClick={savePreset} disabled={saving || draft === text}>
                        {saving ? '保存中...' : '保存'}
                      </button>
                      <button type="button" className="btn-ghost" onClick={() => setDraft(text)} disabled={draft === text || saving}>
                        放弃修改
                      </button>
                      <button type="button" className="btn-ghost" onClick={handleRename} disabled={saving || activating}>
                        重命名
                      </button>
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={handleActivate}
                        disabled={saving || activating || selectedFilename === activeFilename}
                        title="设为全局默认：未单独配置写作提示词的小说将使用此条"
                      >
                        {activating ? '启用中...' : '设为全局默认'}
                      </button>
                    </div>
                  </div>

                  <div className="prompt-doc-tabs">
                    <button type="button" className={`prompt-tab ${mode === 'preview' ? 'active' : ''}`} onClick={() => setMode('preview')}>预览</button>
                    <button type="button" className={`prompt-tab ${mode === 'edit' ? 'active' : ''}`} onClick={() => setMode('edit')}>编辑</button>
                  </div>

                  <div className="prompt-doc-body">
                    {mode === 'edit' ? (
                      <textarea className="prompt-textarea prompt-textarea--doc" value={draft} onChange={(e) => setDraft(e.target.value)} />
                    ) : (
                      <div className="prompt-md prompt-md--doc" dangerouslySetInnerHTML={{ __html: previewHtml || '<p class="is-placeholder-text">（空）</p>' }} />
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </section>
        </div>
      )}
    </div>
  )
}
