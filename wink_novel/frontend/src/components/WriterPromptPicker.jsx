import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  formatApiErrorMessage,
  listWriterPromptPresets,
  getWriterPromptPreset,
  activateWriterPromptPreset,
  activateNovelWriterPromptPreset,
  clearNovelWriterPromptPreset,
} from '../api'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import PresetSourceTag from './PresetSourceTag'
import { formatPresetMtime, formatPresetSize } from '../refineUtils'

const UNGROUPED_ID = ''
const UNGROUPED_SECTION_ID = '__ungrouped__'

function pickFirstExpandedGroupId(groups, presets) {
  for (const g of groups) {
    const hasItems = presets.some((p) => (p.group_id || '') === g.id)
    if (hasItems) return g.id
  }
  const hasUngrouped = presets.some((p) => {
    const gid = p.group_id || ''
    return !gid || !groups.some((g) => g.id === gid)
  })
  return hasUngrouped ? UNGROUPED_SECTION_ID : null
}

function parsePresetFilenames(data, listKey, legacyKey) {
  if (Array.isArray(data?.[listKey])) {
    return data[listKey].map((x) => String(x || '').trim()).filter(Boolean)
  }
  const legacy = String(data?.[legacyKey] || '').trim()
  return legacy ? [legacy] : []
}

function sortPresets(items, activeList) {
  const activeSet = new Set(Array.isArray(activeList) ? activeList : [])
  return [...items].sort((a, b) => {
    const aa = activeSet.has(a?.filename) ? 1 : (a?.active ? 1 : 0)
    const bb = activeSet.has(b?.filename) ? 1 : (b?.active ? 1 : 0)
    if (aa !== bb) return bb - aa
    const am = Number(a?.mtime || 0)
    const bm = Number(b?.mtime || 0)
    if (am !== bm) return bm - am
    return String(a?.filename || '').localeCompare(String(b?.filename || ''), 'zh-Hans-CN')
  })
}

function buildPreviewHtml(content, maxLen = 600) {
  const raw = String(content || '').trim()
  if (!raw) return ''
  const slice = raw.length > maxLen ? `${raw.slice(0, maxLen)}…` : raw
  try {
    const html = marked.parse(slice, { gfm: true, breaks: true })
    return DOMPurify.sanitize(String(html || ''), {
      USE_PROFILES: { html: true },
      ADD_TAGS: ['table', 'thead', 'tbody', 'tr', 'th', 'td'],
      ADD_ATTR: ['align'],
    })
  } catch {
    return DOMPurify.sanitize(slice)
  }
}

function displayPresetName(filename) {
  return String(filename || '').replace(/\.md$/i, '')
}

function formatActivePresetSummary(filenames) {
  const labels = (filenames || []).map(displayPresetName).filter(Boolean)
  if (labels.length === 0) return ''
  if (labels.length === 1) return labels[0]
  if (labels.length <= 3) return labels.join('、')
  return `已选 ${labels.length} 项（${labels.slice(0, 2).join('、')} 等）`
}

export default function WriterPromptPicker({
  novelName,
  onOpenPromptEditor,
  onActivated,
  pickerMode = false,
  onClose,
  onChanged,
}) {
  const isNovelScope = Boolean(String(novelName || '').trim())
  const [loading, setLoading] = useState(false)
  const [presets, setPresets] = useState([])
  const [groups, setGroups] = useState([])
  const [activePresets, setActivePresets] = useState([])
  const [novelActivePresets, setNovelActivePresets] = useState([])
  const [globalActiveFilename, setGlobalActiveFilename] = useState('')
  const [effectiveSource, setEffectiveSource] = useState('')
  const [activating, setActivating] = useState(false)
  const [togglingFilename, setTogglingFilename] = useState('')
  const [clearing, setClearing] = useState(false)
  const [msg, setMsg] = useState('')
  const [expandedFilename, setExpandedFilename] = useState('')
  const [previewContent, setPreviewContent] = useState('')
  const [previewLoading, setPreviewLoading] = useState(false)
  const [expandedGroupIds, setExpandedGroupIds] = useState(() => new Set())

  const applyPresetResponse = useCallback((data) => {
    const effective = parsePresetFilenames(data, 'active_presets', 'active')
    const novelActive = parsePresetFilenames(data, 'novel_active_presets', 'novel_active')
    setActivePresets(effective)
    setNovelActivePresets(novelActive)
    setGlobalActiveFilename(String(data?.global_active || ''))
    setEffectiveSource(String(data?.effective_source || ''))
  }, [])

  const loadList = useCallback(async () => {
    setLoading(true)
    try {
      const r = await listWriterPromptPresets(isNovelScope ? novelName : undefined)
      const effective = parsePresetFilenames(r?.data, 'active_presets', 'active')
      const novelActive = parsePresetFilenames(r?.data, 'novel_active_presets', 'novel_active')
      const globalActive = String(r?.data?.global_active || '')
      const source = String(r?.data?.effective_source || '')
      const items = sortPresets(r?.data?.presets || [], effective)
      const gs = [...(r?.data?.groups || [])].sort(
        (a, b) => (Number(a?.order) || 0) - (Number(b?.order) || 0),
      )
      setPresets(items)
      setGroups(gs)
      setActivePresets(effective)
      setNovelActivePresets(novelActive)
      setGlobalActiveFilename(globalActive)
      setEffectiveSource(source)
      setExpandedGroupIds((prev) => {
        if (prev.size > 0) return prev
        const firstId = pickFirstExpandedGroupId(gs, items)
        return firstId ? new Set([firstId]) : new Set()
      })
    } catch {
      setPresets([])
      setGroups([])
      setActivePresets([])
      setNovelActivePresets([])
      setGlobalActiveFilename('')
      setEffectiveSource('')
      setExpandedGroupIds(new Set())
    } finally {
      setLoading(false)
    }
  }, [isNovelScope, novelName])

  useEffect(() => {
    loadList()
  }, [loadList])

  const novelActiveSet = useMemo(() => new Set(novelActivePresets), [novelActivePresets])
  const effectiveActiveSet = useMemo(() => new Set(activePresets), [activePresets])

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

  const handleToggleExpand = async (filename) => {
    const fn = String(filename || '').trim()
    if (!fn) return
    if (expandedFilename === fn) {
      setExpandedFilename('')
      setPreviewContent('')
      return
    }
    setExpandedFilename(fn)
    setPreviewContent('')
    setPreviewLoading(true)
    try {
      const r = await getWriterPromptPreset(fn)
      setPreviewContent(String(r?.data?.content ?? ''))
    } catch (e) {
      setPreviewContent(`（加载失败：${formatApiErrorMessage(e, '未知')}）`)
    } finally {
      setPreviewLoading(false)
    }
  }

  const handleActivateGlobal = async (filename) => {
    if (!filename || activating) return
    setActivating(true)
    setMsg('')
    try {
      const r = await activateWriterPromptPreset(filename)
      const active = r?.data?.active || filename
      setActivePresets(active ? [active] : [])
      setGlobalActiveFilename(active)
      await loadList()
      setMsg('✓ 已设为全局默认写作提示词')
      setTimeout(() => setMsg(''), 2000)
      onActivated?.(active, { source: 'global' })
      onChanged?.()
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '启用失败'))
    } finally {
      setActivating(false)
    }
  }

  const handleToggleNovelPreset = async (filename, enabled) => {
    if (!filename || togglingFilename) return
    setTogglingFilename(filename)
    setMsg('')
    try {
      const r = await activateNovelWriterPromptPreset(novelName, filename, enabled)
      applyPresetResponse(r?.data || {})
      await loadList()
      setMsg(enabled ? '✓ 已启用' : '✓ 已取消启用')
      setTimeout(() => setMsg(''), 1500)
      onActivated?.(r?.data?.novel_active_presets || [], { source: 'novel' })
      onChanged?.()
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '操作失败'))
    } finally {
      setTogglingFilename('')
    }
  }

  const handleClearNovelOverride = async () => {
    if (!isNovelScope || clearing || novelActivePresets.length === 0) return
    setClearing(true)
    setMsg('')
    try {
      const r = await clearNovelWriterPromptPreset(novelName)
      applyPresetResponse(r?.data || {})
      await loadList()
      setMsg('✓ 已恢复使用全局默认提示词')
      setTimeout(() => setMsg(''), 2000)
      onActivated?.(r?.data?.active_presets || [], { source: 'global' })
      onChanged?.()
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '恢复失败'))
    } finally {
      setClearing(false)
    }
  }

  const renderNovelToggle = (filename, { compact = false } = {}) => {
    const checked = novelActiveSet.has(filename)
    const busy = togglingFilename === filename
    return (
      <label
        className={`writer-prompt-picker-toggle${compact ? ' is-compact' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <input
          type="checkbox"
          checked={checked}
          disabled={busy}
          onChange={(e) => handleToggleNovelPreset(filename, e.target.checked)}
        />
        <span>{busy ? '…' : checked ? '已启用' : '启用'}</span>
      </label>
    )
  }

  const renderPresetItem = (p) => {
    const isExpanded = expandedFilename === p.filename
    const isNovelSelected = novelActiveSet.has(p.filename)
    const isEffective = isNovelScope ? isNovelSelected : effectiveActiveSet.has(p.filename)
    const isGlobalDefault = p.global_active || p.filename === globalActiveFilename
    const displayName = displayPresetName(p.filename)
    const previewHtml = isExpanded ? buildPreviewHtml(previewContent) : ''

    return (
      <div
        key={p.filename}
        className={`writer-prompt-picker-item${isEffective ? ' is-active' : ''}${isExpanded ? ' is-expanded' : ''}`}
      >
        <button
          type="button"
          className="writer-prompt-picker-item-main"
          onClick={() => handleToggleExpand(p.filename)}
          aria-expanded={isExpanded}
        >
          <div className="writer-prompt-picker-item-top">
            {isNovelScope && renderNovelToggle(p.filename, { compact: true })}
            <span className="writer-prompt-picker-item-name" title={p.filename}>
              {displayName}
            </span>
            <span className="writer-prompt-picker-item-meta">
              <PresetSourceTag source={p.source} />
              {isNovelScope && isNovelSelected && (
                <span className="writer-prompt-picker-badge">本书</span>
              )}
              {!isNovelScope && isGlobalDefault && (
                <span className="writer-prompt-picker-badge">全局默认</span>
              )}
              {isNovelScope && !isNovelSelected && effectiveActiveSet.has(p.filename) && effectiveSource === 'global' && (
                <span className="writer-prompt-picker-badge">全局兜底</span>
              )}
              {isEffective && !isNovelScope && <span className="writer-prompt-picker-badge">已启用</span>}
              <span className="writer-prompt-picker-caret" aria-hidden>{isExpanded ? '▴' : '▾'}</span>
            </span>
          </div>
          <div className="writer-prompt-picker-item-desc">
            {p.mtime ? formatPresetMtime(p.mtime) : '—'}
            {p.size ? ` · ${formatPresetSize(p.size)}` : ''}
          </div>
        </button>
        {isExpanded && (
          <div className="writer-prompt-picker-expand">
            {previewLoading ? (
              <p className="writer-prompt-picker-loading">加载中…</p>
            ) : (
              <>
                {previewHtml ? (
                  <div
                    className="writer-prompt-picker-preview markdown-body"
                    dangerouslySetInnerHTML={{ __html: previewHtml }}
                  />
                ) : (
                  <p className="writer-prompt-picker-empty">（暂无内容）</p>
                )}
                <div className="writer-prompt-picker-actions">
                  {isNovelScope ? (
                    renderNovelToggle(p.filename)
                  ) : (
                    <button
                      type="button"
                      className="btn-small btn-primary"
                      disabled={activating || isEffective}
                      onClick={() => handleActivateGlobal(p.filename)}
                    >
                      {activating ? '启用中…' : (isEffective ? '当前已启用' : '设为全局默认')}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    )
  }

  const renderGroupList = (items) => {
    if (!items?.length) return <p className="writer-prompt-picker-group-empty">（空）</p>
    return items.map((p) => renderPresetItem(p))
  }

  const toggleGroupExpanded = (groupId) => {
    setExpandedGroupIds((prev) => {
      const next = new Set(prev)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      return next
    })
  }

  const renderGroupSection = (sectionId, header, items, { builtin = false } = {}) => {
    if (!items?.length) return null
    const expanded = expandedGroupIds.has(sectionId)
    return (
      <section key={sectionId} className="prompt-group-section">
        <div className="prompt-group-header">
          <button
            type="button"
            className="prompt-group-toggle"
            onClick={() => toggleGroupExpanded(sectionId)}
            aria-expanded={expanded}
          >
            <span className="prompt-group-chevron">{expanded ? '▾' : '▸'}</span>
            <span className="prompt-group-name">{header}</span>
            {builtin && <span className="prompt-group-badge">内置</span>}
            <span className="prompt-group-count">{items.length}</span>
          </button>
        </div>
        {expanded && (
          <div className="prompt-group-body">
            {renderGroupList(items)}
          </div>
        )}
      </section>
    )
  }

  const activeSummary = formatActivePresetSummary(
    isNovelScope && novelActivePresets.length > 0 ? novelActivePresets : activePresets,
  )
  const globalLabel = displayPresetName(globalActiveFilename)

  const renderGroupedPresetList = (emptyHint = '暂无正文提示词。') => (
    <div className="writer-prompt-picker-list">
      {loading ? (
        <p className="empty-hint">加载中…</p>
      ) : presets.length === 0 ? (
        <p className="empty-hint">{emptyHint}</p>
      ) : (
        <>
          {groups.map((g) =>
            renderGroupSection(g.id, g.name, presetsByGroup.map.get(g.id) || [], {
              builtin: !!g.builtin,
            }),
          )}
          {renderGroupSection(UNGROUPED_SECTION_ID, '未分组', presetsByGroup.ungrouped)}
        </>
      )}
    </div>
  )

  const renderPickerPresetRow = (p) => {
    const isExpanded = expandedFilename === p.filename
    const isNovelSelected = novelActiveSet.has(p.filename)
    const isEffective = isNovelScope ? isNovelSelected : effectiveActiveSet.has(p.filename)
    const isGlobalDefault = p.global_active || p.filename === globalActiveFilename
    const previewHtml = isExpanded ? buildPreviewHtml(previewContent, 480) : ''
    return (
      <li
        key={p.filename}
        className={`agent-refine-picker__item${isEffective ? ' is-active' : ''}${isExpanded ? ' is-expanded' : ''}`}
      >
        <div className="agent-refine-picker__row">
          <div className="agent-refine-picker__info">
            <span className="agent-refine-picker__name">{displayPresetName(p.filename)}</span>
            <span className="agent-refine-picker__badges">
              <PresetSourceTag source={p.source} />
              {isNovelScope && isNovelSelected && <span className="agent-refine-picker__badge">本书</span>}
              {isGlobalDefault && <span className="agent-refine-picker__badge is-muted">全局</span>}
              {isEffective && <span className="agent-refine-picker__badge is-on">生效中</span>}
            </span>
          </div>
          <div className="agent-refine-picker__actions">
            <button
              type="button"
              className="agent-refine-picker__btn is-ghost"
              onClick={() => handleToggleExpand(p.filename)}
            >
              {isExpanded ? '收起' : '预览'}
            </button>
            {isNovelScope ? (
              renderNovelToggle(p.filename, { compact: true })
            ) : (
              <button
                type="button"
                className="agent-refine-picker__btn is-primary"
                disabled={activating || isEffective}
                onClick={() => handleActivateGlobal(p.filename)}
              >
                {activating ? '…' : isEffective ? '已启用' : '设为默认'}
              </button>
            )}
          </div>
        </div>
        {isExpanded && (
          <div className="agent-refine-picker__preview">
            {previewLoading ? (
              <p className="agent-refine-picker__preview-loading">加载中…</p>
            ) : previewHtml ? (
              <div
                className="agent-refine-picker__preview-md markdown-body"
                dangerouslySetInnerHTML={{ __html: previewHtml }}
              />
            ) : (
              <p className="agent-refine-picker__preview-empty">（暂无内容）</p>
            )}
          </div>
        )}
      </li>
    )
  }

  const renderPickerGroupSection = (sectionId, header, items, { builtin = false } = {}) => {
    if (!items?.length) return null
    const expanded = expandedGroupIds.has(sectionId)
    return (
      <section key={sectionId} className="prompt-group-section agent-refine-picker__group-section">
        <div className="prompt-group-header">
          <button
            type="button"
            className="prompt-group-toggle"
            onClick={() => toggleGroupExpanded(sectionId)}
            aria-expanded={expanded}
          >
            <span className="prompt-group-chevron">{expanded ? '▾' : '▸'}</span>
            <span className="prompt-group-name">{header}</span>
            {builtin && <span className="prompt-group-badge">内置</span>}
            <span className="prompt-group-count">{items.length}</span>
          </button>
        </div>
        {expanded && (
          <div className="prompt-group-body">
            <ul className="agent-refine-picker__list">
              {items.map((p) => renderPickerPresetRow(p))}
            </ul>
          </div>
        )}
      </section>
    )
  }

  const renderPickerGroupSections = () => (
    <div className="agent-writer-picker__groups">
      {groups.map((g) =>
        renderPickerGroupSection(g.id, g.name, presetsByGroup.map.get(g.id) || [], {
          builtin: !!g.builtin,
        }),
      )}
      {renderPickerGroupSection(UNGROUPED_SECTION_ID, '未分组', presetsByGroup.ungrouped)}
    </div>
  )

  if (pickerMode) {
    return (
      <div className="agent-refine-picker agent-refine-picker--compact agent-writer-picker" aria-label="正文提示词">
        <div className="agent-refine-picker__head">
          <div className="agent-refine-picker__head-text">
            <span className="agent-refine-picker__title">正文提示词</span>
            {activeSummary ? (
              <span className="agent-refine-picker__active">
                当前：<strong>{activeSummary}</strong>
                {effectiveSource === 'novel' ? ' · 本书' : effectiveSource === 'global' ? ' · 全局' : ''}
              </span>
            ) : (
              <span className="agent-refine-picker__active">当前未配置</span>
            )}
          </div>
          {onClose && (
            <button type="button" className="agent-chat__icon-btn" onClick={onClose} aria-label="关闭">
              ✕
            </button>
          )}
        </div>
        {msg && <p className="agent-refine-picker__msg">{msg}</p>}
        <div className="agent-refine-picker__body">
          {loading ? (
            <p className="agent-refine-picker__empty">加载中…</p>
          ) : presets.length === 0 ? (
            <p className="agent-refine-picker__empty">暂无预设，请先在「提示词」页新增。</p>
          ) : (
            renderPickerGroupSections()
          )}
        </div>
        {isNovelScope && novelActivePresets.length > 0 && (
          <div className="agent-refine-picker__foot">
            <button
              type="button"
              className="agent-refine-picker__btn is-ghost"
              disabled={clearing}
              onClick={handleClearNovelOverride}
            >
              {clearing ? '恢复中…' : '恢复全局默认'}
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="writer-prompt-picker">
      <div className="writer-prompt-picker-head">
        <span className="writer-prompt-picker-title">
          {isNovelScope ? '本书写作提示词（可多选）' : '正文写作提示词'}
        </span>
        {onOpenPromptEditor && (
          <button type="button" className="btn-small btn-ghost" onClick={onOpenPromptEditor}>
            编辑提示词
          </button>
        )}
      </div>
      {isNovelScope ? (
        <>
          {activeSummary ? (
            <p className="writer-prompt-picker-active-line">
              当前生效：<strong>{activeSummary}</strong>
              {novelActivePresets.length > 0
                ? `（本书已选 ${novelActivePresets.length} 项）`
                : effectiveSource === 'global'
                  ? '（全局兜底）'
                  : ''}
            </p>
          ) : (
            <p className="writer-prompt-picker-active-line">当前未配置写作提示词</p>
          )}
          {globalActiveFilename && (
            <p className="writer-prompt-picker-active-line writer-prompt-picker-subline">
              全局默认：{globalLabel || '—'}
            </p>
          )}
        </>
      ) : (
        activeSummary && (
          <p className="writer-prompt-picker-active-line">
            全局默认（兜底）：<strong>{activeSummary}</strong>
          </p>
        )
      )}
      {msg && <p className="writer-prompt-picker-msg">{msg}</p>}
      {renderGroupedPresetList(
        `暂无正文提示词。${onOpenPromptEditor ? '请前往顶部「提示词」页新增。' : ''}`,
      )}
    </div>
  )
}
