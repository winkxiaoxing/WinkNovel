import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  formatApiErrorMessage,
  listRefinePromptPresets,
  getRefinePromptPreset,
  activateRefinePromptPreset,
  activateNovelRefinePromptPreset,
  clearNovelRefinePromptPreset,
} from '../api'
import PresetSourceTag from './PresetSourceTag'
import {
  buildRefinePromptPreviewHtml,
  formatPresetMtime,
  formatPresetSize,
} from '../refineUtils'

function displayPresetName(filename) {
  return String(filename || '').replace(/\.md$/i, '')
}

export default function RefinePromptPanel({
  novelName,
  onOpenPromptEditor,
  compact = false,
  pickerMode = false,
  onClose,
  onChanged,
}) {
  const isNovelScope = Boolean(String(novelName || '').trim())
  const [presets, setPresets] = useState([])
  const [activeFilename, setActiveFilename] = useState('')
  const [novelActiveFilename, setNovelActiveFilename] = useState('')
  const [globalActiveFilename, setGlobalActiveFilename] = useState('')
  const [effectiveSource, setEffectiveSource] = useState('')
  const [activating, setActivating] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [previewFilename, setPreviewFilename] = useState('')
  const [previewContent, setPreviewContent] = useState('')
  const [previewLoading, setPreviewLoading] = useState(false)
  const [msg, setMsg] = useState('')

  const loadPresets = useCallback(async () => {
    try {
      const r = await listRefinePromptPresets(isNovelScope ? novelName : undefined)
      setPresets(r?.data?.presets || [])
      setActiveFilename(String(r?.data?.active || ''))
      setNovelActiveFilename(String(r?.data?.novel_active || ''))
      setGlobalActiveFilename(String(r?.data?.global_active || ''))
      setEffectiveSource(String(r?.data?.effective_source || ''))
    } catch {
      setPresets([])
      setActiveFilename('')
      setNovelActiveFilename('')
      setGlobalActiveFilename('')
      setEffectiveSource('')
    }
  }, [isNovelScope, novelName])

  useEffect(() => {
    loadPresets()
  }, [loadPresets])

  const handlePreview = async (filename) => {
    const fn = String(filename || '').trim()
    if (!fn) return
    if (previewFilename === fn) {
      setPreviewFilename('')
      setPreviewContent('')
      return
    }
    setPreviewFilename(fn)
    setPreviewContent('')
    setPreviewLoading(true)
    try {
      const r = await getRefinePromptPreset(fn)
      setPreviewContent(String(r?.data?.content ?? ''))
    } catch (e) {
      setPreviewContent(`（加载失败：${formatApiErrorMessage(e, '未知')}）`)
    } finally {
      setPreviewLoading(false)
    }
  }

  const handleActivate = async (filename) => {
    if (!filename || activating) return
    setActivating(true)
    setMsg('')
    try {
      const r = isNovelScope
        ? await activateNovelRefinePromptPreset(novelName, filename)
        : await activateRefinePromptPreset(filename)
      const active = r?.data?.active || filename
      setActiveFilename(active)
      if (isNovelScope) {
        setNovelActiveFilename(String(r?.data?.novel_active || active))
        setGlobalActiveFilename(String(r?.data?.global_active || globalActiveFilename))
        setEffectiveSource(String(r?.data?.effective_source || 'novel'))
      } else {
        setGlobalActiveFilename(active)
      }
      await loadPresets()
      onChanged?.()
      setMsg(isNovelScope ? '✓ 已为本书启用润色提示词' : '✓ 已设为全局默认润色提示词')
      setTimeout(() => setMsg(''), 2000)
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '启用失败'))
    } finally {
      setActivating(false)
    }
  }

  const handleClearNovelOverride = async () => {
    if (!isNovelScope || clearing || !novelActiveFilename) return
    setClearing(true)
    setMsg('')
    try {
      const r = await clearNovelRefinePromptPreset(novelName)
      const active = String(r?.data?.active || '')
      setActiveFilename(active)
      setNovelActiveFilename('')
      setGlobalActiveFilename(String(r?.data?.global_active || globalActiveFilename))
      setEffectiveSource(String(r?.data?.effective_source || 'global'))
      await loadPresets()
      onChanged?.()
      setMsg('✓ 已恢复使用全局默认提示词')
      setTimeout(() => setMsg(''), 2000)
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '恢复失败'))
    } finally {
      setClearing(false)
    }
  }

  const previewHtml = useMemo(
    () => buildRefinePromptPreviewHtml(previewContent, compact ? 480 : 720),
    [previewContent, compact],
  )

  const activeLabel = displayPresetName(activeFilename)
  const globalLabel = displayPresetName(globalActiveFilename)

  if (pickerMode) {
    return (
      <div className="agent-refine-picker agent-refine-picker--compact" aria-label="润色提示词">
        <div className="agent-refine-picker__head">
          <div className="agent-refine-picker__head-text">
            <span className="agent-refine-picker__title">润色提示词</span>
            {activeFilename ? (
              <span className="agent-refine-picker__active">
                当前：<strong>{activeLabel}</strong>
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
          {presets.length === 0 ? (
            <p className="agent-refine-picker__empty">暂无预设，请先在「提示词」页新增。</p>
          ) : (
            <ul className="agent-refine-picker__list">
              {presets.map((p) => {
                const isExpanded = previewFilename === p.filename
                const isEffective = !!p.active || p.filename === activeFilename
                const isNovelOnly = isNovelScope && (p.novel_active || p.filename === novelActiveFilename)
                const isGlobalDefault = p.global_active || p.filename === globalActiveFilename
                const canActivate = isNovelScope ? !isNovelOnly : !isEffective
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
                          {isNovelOnly && <span className="agent-refine-picker__badge">本书</span>}
                          {isGlobalDefault && <span className="agent-refine-picker__badge is-muted">全局</span>}
                          {isEffective && <span className="agent-refine-picker__badge is-on">生效中</span>}
                        </span>
                      </div>
                      <div className="agent-refine-picker__actions">
                        <button
                          type="button"
                          className="agent-refine-picker__btn is-ghost"
                          onClick={() => handlePreview(p.filename)}
                        >
                          {isExpanded ? '收起' : '预览'}
                        </button>
                        <button
                          type="button"
                          className="agent-refine-picker__btn is-primary"
                          disabled={activating || !canActivate}
                          onClick={() => handleActivate(p.filename)}
                        >
                          {activating
                            ? '…'
                            : canActivate
                              ? (isNovelScope ? '启用' : '设为默认')
                              : '已启用'}
                        </button>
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
              })}
            </ul>
          )}
        </div>
        {isNovelScope && novelActiveFilename && (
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
    <aside className="chapter-prompt-sidebar refine-prompt-panel" aria-label="润色提示词">
      <div className="chapter-prompt-sidebar-head">
        <span className="chapter-prompt-sidebar-title">
          {isNovelScope ? '本书润色提示词' : '润色提示词'}
        </span>
        {onOpenPromptEditor && (
          <button type="button" className="btn-small btn-ghost" onClick={onOpenPromptEditor}>
            编辑提示词
          </button>
        )}
      </div>
      {isNovelScope ? (
        <>
          {activeFilename ? (
            <p className="writer-prompt-picker-active-line">
              当前生效：<strong>{activeLabel}</strong>
              {effectiveSource === 'novel' ? '（本书专属）' : '（全局兜底）'}
            </p>
          ) : (
            <p className="writer-prompt-picker-active-line">当前未配置润色提示词</p>
          )}
          {globalActiveFilename && (
            <p className="writer-prompt-picker-active-line writer-prompt-picker-subline">
              全局默认：{globalLabel || '—'}
            </p>
          )}
          {/* {novelActiveFilename && (
            <div className="writer-prompt-picker-actions writer-prompt-picker-head-actions">
              <button
                type="button"
                className="btn-small btn-ghost"
                disabled={clearing}
                onClick={handleClearNovelOverride}
              >
                {clearing ? '恢复中…' : '恢复全局默认'}
              </button>
            </div>
          )} */}
        </>
      ) : (
        activeFilename && (
          <p className="writer-prompt-picker-active-line">
            全局默认（兜底）：<strong>{activeLabel}</strong>
          </p>
        )
      )}
      {!isNovelScope && !compact && (
        <p className="chapter-prompt-sidebar-hint">点击预览，确认后启用</p>
      )}
      {msg && <p className="refine-prompt-panel-msg">{msg}</p>}
      {presets.length === 0 ? (
        <p className="refine-prompt-empty">
          暂无预设。
          {onOpenPromptEditor ? '请前往顶部「提示词 → 润色提示词」新增。' : '请先在顶部「提示词」页新增。'}
        </p>
      ) : (
        <ul className="refine-prompt-list" role="listbox">
          {presets.map((p) => {
            const isExpanded = previewFilename === p.filename
            const isEffective = !!p.active || p.filename === activeFilename
            const isNovelOnly = isNovelScope && (p.novel_active || p.filename === novelActiveFilename)
            const isGlobalDefault = p.global_active || p.filename === globalActiveFilename
            return (
              <li
                key={p.filename}
                className={`refine-prompt-item${isExpanded ? ' is-expanded' : ''}${isEffective ? ' is-current' : ''}`}
              >
                <button
                  type="button"
                  className={`refine-prompt-option${isEffective ? ' is-active' : ''}${isExpanded ? ' is-open' : ''}`}
                  onClick={() => handlePreview(p.filename)}
                  aria-expanded={isExpanded}
                >
                  <span className="refine-prompt-option-top">
                    <span className="refine-prompt-option-name">
                      {displayPresetName(p.filename)}
                    </span>
                    <span className="refine-prompt-option-meta">
                      <PresetSourceTag source={p.source} />
                      {isNovelOnly && <span className="refine-prompt-badge">本书</span>}
                      {!isNovelScope && isGlobalDefault && (
                        <span className="refine-prompt-badge">全局默认</span>
                      )}
                      {isNovelScope && !isNovelOnly && isEffective && effectiveSource === 'global' && (
                        <span className="refine-prompt-badge">全局兜底</span>
                      )}
                      <span className="refine-prompt-caret" aria-hidden>{isExpanded ? '▴' : '▾'}</span>
                    </span>
                  </span>
                  {p.intro && !isExpanded && (
                    <p className="refine-prompt-option-desc">{p.intro}</p>
                  )}
                </button>
                {isExpanded && (
                  <div className="refine-prompt-preview-inner">
                    {previewLoading ? (
                      <p className="refine-prompt-preview-loading">加载中…</p>
                    ) : (
                      <>
                        {previewHtml ? (
                          <div
                            className="refine-prompt-preview-body refine-prompt-preview-md markdown-body"
                            dangerouslySetInnerHTML={{ __html: previewHtml }}
                          />
                        ) : (
                          <p className="refine-prompt-preview-empty">（暂无内容）</p>
                        )}
                        {!compact && (
                          <div className="refine-prompt-option-stats">
                            {p.mtime ? <span>{formatPresetMtime(p.mtime)}</span> : null}
                            {p.size ? <span>{formatPresetSize(p.size)}</span> : null}
                          </div>
                        )}
                        <div className="refine-prompt-preview-actions">
                          <button
                            type="button"
                            className="btn-small btn-primary"
                            disabled={activating || (isNovelScope ? isNovelOnly : isEffective)}
                            onClick={() => handleActivate(p.filename)}
                          >
                            {activating
                              ? '启用中…'
                              : isNovelScope
                                ? (isNovelOnly ? '本书已启用' : '为本书启用')
                                : (isEffective ? '当前已启用' : '设为全局默认')}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </aside>
  )
}
