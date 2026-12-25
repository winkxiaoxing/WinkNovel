import { useCallback, useMemo, useState } from 'react'
import { formatApiErrorMessage } from '../../api'
import { IconDownload, IconGrid, IconPlus, IconSpark, IconWorkflows } from './WorkflowIcons'
import WorkflowConfirmDialog from './WorkflowConfirmDialog'
import WorkflowFloatingToast from './WorkflowFloatingToast'
import WorkflowImportModal from './WorkflowImportModal'
import WorkflowUniverseCard from './WorkflowUniverseCard'
import WorkflowUniverseView from './WorkflowUniverseView'
import WorkflowViewHero from './WorkflowViewHero'
import {
  FEATURED_PRESET_IDS,
  formatDuration,
  formatRelativeTime,
  getRecentWorkflowIds,
  getRunHistory,
  recordWorkflowOpen,
} from './workflowActivityStore'
import {
  getWorkflowFavorites,
  toggleWorkflowFavorite,
} from './workflowGroupsStore'
import {
  workflowMatchesGenre,
} from './workflowFunctionMeta'
import { filterHiddenPresets, hideOfficialPreset } from './workflowHiddenStore'
import { TEMPLATE_GENRES } from './workflowTemplateMeta'

const UNIVERSE_MODE_KEY = 'winknovel:wfUniverseMode:v1'

const LIBRARY_TABS = [
  { id: 'all', label: '全部' },
  { id: 'custom', label: '我的' },
  { id: 'favorites', label: '收藏' },
  { id: 'recent', label: '最近使用' },
  { id: 'preset', label: '内置快捷' },
  { id: 'team', label: '团队共享' },
]

function RunHistoryRow({ run }) {
  const statusLabel = run.status === 'error' ? '失败' : run.status === 'running' ? '运行中' : '完成'
  return (
    <div className={`wf-run-history-row wf-run-history-row--${run.status || 'done'}`}>
      <span className="wf-run-history-name">{run.workflowName}</span>
      <span className="wf-run-history-meta">{formatRelativeTime(run.at)}</span>
      <span className="wf-run-history-meta">{formatDuration(run.durationMs)}</span>
      <span className="wf-run-history-status">{statusLabel}</span>
    </div>
  )
}

function UniverseSummary({ libraryCount, custom, favorites, recentCount, runHistory }) {
  const recentRuns = runHistory.filter((r) => r.status !== 'error').length

  return (
    <div className="wf-universe-summary" aria-label="创作库概览">
      <div className="wf-universe-summary-item">
        <strong>{libraryCount}</strong>
        <span>创作库</span>
      </div>
      <div className="wf-universe-summary-item">
        <strong>{custom.length}</strong>
        <span>我的</span>
      </div>
      <div className="wf-universe-summary-item">
        <strong>{favorites.size}</strong>
        <span>收藏</span>
      </div>
      <div className="wf-universe-summary-item">
        <strong>{recentCount}</strong>
        <span>最近打开</span>
      </div>
      <div className="wf-universe-summary-item wf-universe-summary-item--accent">
        <strong>{recentRuns}</strong>
        <span>近期运行</span>
      </div>
    </div>
  )
}

function StorePromoSection({ presets, onGoTemplates, renderCard }) {
  const featured = useMemo(() => {
    const byId = Object.fromEntries(presets.map((p) => [p.id, p]))
    const picked = FEATURED_PRESET_IDS.map((id) => byId[id]).filter(Boolean)
    const rest = presets.filter((p) => p.featured && !picked.some((x) => x.id === p.id))
    return [...picked, ...rest].slice(0, 3)
  }, [presets])

  if (!featured.length) return null

  return (
    <section className="wf-store-promo" aria-label="推荐官方模板">
      <header className="wf-store-promo-head">
        <div>
          <h3>探索官方模板</h3>
          <p>完整浏览、预览与下载请前往工作流模板</p>
        </div>
        <button type="button" className="wf-btn-ghost wf-btn-ghost--sm" onClick={onGoTemplates}>
          前往模板商店 →
        </button>
      </header>
      <div className="wf-asset-market-grid wf-store-promo-grid">
        {featured.map(renderCard)}
      </div>
    </section>
  )
}

function LibraryZoneHeader({ libraryFilter, count }) {
  if (libraryFilter === 'custom' || libraryFilter === 'all') {
    return (
      <header className="wf-market-section-head">
        <h3>我的创作库</h3>
        <span className="wf-run-history-hint">{count} 条可编辑工作流</span>
      </header>
    )
  }
  if (libraryFilter === 'preset') {
    return (
      <header className="wf-market-section-head">
        <h3>内置快捷</h3>
        <span className="wf-run-history-hint">官方只读预览，复制后可编辑</span>
      </header>
    )
  }
  return null
}

export default function WorkflowMyWorkflowsView({
  templates,
  selectedId,
  loading: templatesLoading = false,
  onSelect,
  onCreateBlank,
  onDuplicate,
  onExport,
  onExportBatch,
  onImport,
  onDelete,
  onGoTemplates,
}) {
  const [query, _setQuery] = useState('')
  const [libraryFilter, setLibraryFilter] = useState('custom')
  const [genreTab, setGenreTab] = useState('all')
  const [favorites, setFavorites] = useState(() => getWorkflowFavorites())
  const [msg, setMsg] = useState('')
  const [confirm, setConfirm] = useState(null)
  const [openingId, setOpeningId] = useState('')
  const [duplicatingId, setDuplicatingId] = useState('')
  const [deletingId, setDeletingId] = useState('')
  const [exportingId, setExportingId] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [batchExportMode, setBatchExportMode] = useState(false)
  const [batchSelectedIds, setBatchSelectedIds] = useState(() => new Set())
  const [batchExporting, setBatchExporting] = useState(false)
  const [hiddenTick, setHiddenTick] = useState(0)
  const [mode, setMode] = useState(() => {
    try {
      return localStorage.getItem(UNIVERSE_MODE_KEY) === 'graph' ? 'graph' : 'list'
    } catch {
      return 'list'
    }
  })

  const switchMode = (next) => {
    setMode(next)
    try {
      localStorage.setItem(UNIVERSE_MODE_KEY, next)
    } catch {
      // ignore
    }
  }

  const custom = useMemo(() => templates?.custom || [], [templates?.custom])
  const allPresets = useMemo(() => templates?.presets || [], [templates?.presets])
  const presets = useMemo(
    () => filterHiddenPresets(allPresets, hiddenTick),
    [allPresets, hiddenTick],
  )
  const presetIdSet = useMemo(() => new Set(allPresets.map((p) => p.id)), [allPresets])
  const allItems = useMemo(() => [...custom, ...presets], [custom, presets])
  const q = query.trim().toLowerCase()
  const recentIds = useMemo(
    () => getRecentWorkflowIds(12, libraryFilter, favorites),
    [libraryFilter, favorites],
  )
  const runHistory = useMemo(
    () => getRunHistory(10, libraryFilter),
    [libraryFilter],
  )

  const isUserOwned = useCallback((item) => item && !presetIdSet.has(item.id), [presetIdSet])

  /** 创作库：仅用户自有（已下载/复制/新建）的工作流，不含官方预设 */
  const libraryItems = useMemo(() => {
    const customById = Object.fromEntries(custom.map((t) => [t.id, t]))
    const seen = new Set()
    const items = []
    const push = (t) => {
      if (t && isUserOwned(t) && !seen.has(t.id)) {
        seen.add(t.id)
        items.push(t)
      }
    }
    for (const t of custom) push(t)
    for (const id of recentIds) push(customById[id])
    for (const id of favorites) push(customById[id])
    return items
  }, [custom, recentIds, favorites, isUserOwned])

  const requestOpen = useCallback((item) => {
    const isPreset = presets.some((p) => p.id === item.id)
    setConfirm({
      type: 'open',
      item,
      title: '打开到创作中心',
      message: isPreset
        ? `确定在创作中心打开「${item.name || item.id}」？\n官方预设为只读预览，如需编辑请先复制。`
        : `确定在创作中心打开「${item.name || item.id}」？`,
      confirmLabel: '进入创作中心',
    })
  }, [presets])

  const requestDuplicate = useCallback((item) => {
    setConfirm({
      type: 'duplicate',
      item,
      title: '复制工作流',
      message: `确定复制「${item.name || item.id}」为新的工作流？\n复制后可在「我的」分类中编辑。`,
      confirmLabel: '确认复制',
    })
  }, [])

  const requestDelete = useCallback((item) => {
    if (!item?.id) return
    const isPresetItem = presetIdSet.has(item.id)
    setConfirm({
      type: 'delete',
      item,
      title: isPresetItem ? '移除官方工作流' : '删除工作流',
      message: isPresetItem
        ? `确定从列表中移除「${item.name || item.id}」？\n官方模板不会被物理删除，仅从当前界面隐藏。`
        : `确定删除「${item.name || item.id}」？\n删除后无法恢复。`,
      confirmLabel: isPresetItem ? '移除' : '删除',
      danger: true,
    })
  }, [presetIdSet])

  const requestExport = useCallback((item) => {
    if (!item?.id || !onExport) return
    setConfirm({
      type: 'export',
      item,
      title: '导出工作流',
      message: `将无损导出「${item.name || item.id}」为 JSON 文件。\n包含全部节点、配置、prompt 与连线；其他用户可在「我的工作流」中导入使用。`,
      confirmLabel: '确认导出',
    })
  }, [onExport])

  const beginBatchExport = useCallback(() => {
    if (!onExportBatch) return
    if (!custom.length) {
      setMsg('暂无「我的工作流」可导出')
      return
    }
    setMode('list')
    setLibraryFilter('custom')
    setBatchExportMode(true)
    setBatchSelectedIds(new Set())
    setMsg('请勾选要导出的工作流，然后点击「确认导出」')
  }, [onExportBatch, custom.length])

  const cancelBatchExport = useCallback(() => {
    setBatchExportMode(false)
    setBatchSelectedIds(new Set())
  }, [])

  const toggleBatchSelect = useCallback((id) => {
    const tid = String(id || '').trim()
    if (!tid) return
    setBatchSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(tid)) next.delete(tid)
      else next.add(tid)
      return next
    })
  }, [])

  const requestBatchExport = useCallback(() => {
    const ids = [...batchSelectedIds]
    if (!ids.length) {
      setMsg('请至少选择一个工作流')
      return
    }
    setConfirm({
      type: 'export-batch',
      ids,
      title: '批量导出工作流',
      message: `将把已选的 ${ids.length} 个工作流无损导出为 1 个 JSON 文件。\n包含全部节点、配置、prompt 与连线。`,
      confirmLabel: '确认导出',
    })
  }, [batchSelectedIds])

  const handleImportConfirm = useCallback(async (workflows) => {
    if (!onImport) return
    setImporting(true)
    try {
      await onImport(workflows)
      setLibraryFilter('custom')
      setImportOpen(false)
    } finally {
      setImporting(false)
    }
  }, [onImport])

  const runConfirm = useCallback(async () => {
    if (!confirm) return
    const { type, item, ids } = confirm
    if (type === 'open') {
      setOpeningId(item.id)
      recordWorkflowOpen(item.id)
      const ok = await onSelect?.(item.id, item.name || item.id)
      if (ok !== false) setMsg(`已进入创作中心 · ${item.name || item.id}`)
    } else if (type === 'duplicate') {
      setDuplicatingId(item.id)
      await onDuplicate?.(item.id, { notify: false })
      setMsg(`已复制「${item.name || item.id}」到我的工作流`)
    } else if (type === 'export') {
      setExportingId(item.id)
      const ok = await onExport?.(item.id)
      if (ok === false) throw new Error('导出失败')
    } else if (type === 'export-batch') {
      setBatchExporting(true)
      const ok = await onExportBatch?.(ids)
      if (ok === false) throw new Error('导出失败')
      setBatchExportMode(false)
      setBatchSelectedIds(new Set())
    } else if (type === 'delete') {
      setDeletingId(item.id)
      if (presetIdSet.has(item.id)) {
        hideOfficialPreset(item.id)
        setHiddenTick((t) => t + 1)
        setMsg(`已从列表移除「${item.name || item.id}」`)
      } else {
        await onDelete?.(item.id, { notify: false })
        setMsg(`已删除「${item.name || item.id}」`)
      }
    }
  }, [confirm, onSelect, onDuplicate, onExport, onExportBatch, onDelete, presetIdSet])

  const handleToggleFavorite = (workflowId) => {
    const wasFavorite = favorites.has(workflowId)
    toggleWorkflowFavorite(workflowId)
    setFavorites(getWorkflowFavorites())
    const item = tabItems.find((t) => t.id === workflowId) || allItems.find((t) => t.id === workflowId)
    const name = item?.name || workflowId
    setMsg(wasFavorite ? `已取消收藏「${name}」` : `已收藏「${name}」`)
  }

  const filterList = useCallback((list) => {
    let items = [...list]
    if (q) {
      items = items.filter((t) =>
        (t.name || '').toLowerCase().includes(q)
        || (t.description || '').toLowerCase().includes(q)
        || (t.id || '').toLowerCase().includes(q))
    }
    items = items.filter((t) => workflowMatchesGenre(t, genreTab))
    return items
  }, [q, genreTab])

  const tabItems = useMemo(() => {
    if (libraryFilter === 'team') return []
    if (libraryFilter === 'recent') {
      const byId = Object.fromEntries(allItems.map((t) => [t.id, t]))
      return filterList(recentIds.map((id) => byId[id]).filter(Boolean))
    }
    if (libraryFilter === 'favorites') {
      return filterList(allItems.filter((t) => favorites.has(t.id)))
    }
    if (libraryFilter === 'preset') {
      return filterList(presets)
    }
    if (libraryFilter === 'custom') {
      return filterList(custom)
    }
    if (libraryFilter === 'all') {
      return filterList(libraryItems)
    }
    return []
  }, [libraryFilter, libraryItems, recentIds, favorites, presets, custom, filterList, allItems])

  const selectAllVisibleCustom = useCallback(() => {
    const ids = tabItems.filter((t) => !presetIdSet.has(t.id)).map((t) => t.id)
    setBatchSelectedIds(new Set(ids))
  }, [tabItems, presetIdSet])

  const renderCard = (item) => {
    const isPreset = presetIdSet.has(item.id)
    return (
      <WorkflowUniverseCard
        key={item.id}
        item={item}
        isPreset={isPreset}
        isFavorite={favorites.has(item.id)}
        isActive={selectedId === item.id}
        opening={openingId === item.id}
        duplicating={duplicatingId === item.id}
        deleting={deletingId === item.id}
        exporting={exportingId === item.id}
        selectMode={batchExportMode && !isPreset}
        selected={batchSelectedIds.has(item.id)}
        onToggleSelect={toggleBatchSelect}
        onOpen={requestOpen}
        onDuplicate={requestDuplicate}
        onExport={!isPreset && !batchExportMode ? requestExport : undefined}
        onDelete={requestDelete}
        onToggleFavorite={handleToggleFavorite}
      />
    )
  }

  const viewHero = (
    <WorkflowViewHero
      variant="my"
      title="我的工作流"
      meta={mode === 'graph'
        ? '星图模式 · 纵览创作资产关联'
        : `${libraryItems.length} 条创作库 · ${custom.length} 我的 · ${favorites.size} 收藏`}
      actions={(
        <>
          <div className="wf-universe-mode-toggle" role="tablist" aria-label="工作流视图模式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'list'}
              className={`wf-universe-mode-btn ${mode === 'list' ? 'is-active' : ''}`}
              onClick={() => switchMode('list')}
              disabled={batchExportMode}
            >
              <IconWorkflows size={14} />
              列表
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'graph'}
              className={`wf-universe-mode-btn ${mode === 'graph' ? 'is-active' : ''}`}
              onClick={() => switchMode('graph')}
              disabled={batchExportMode}
            >
              <IconGrid size={14} />
              星图
            </button>
          </div>
          {onImport && (
            <button
              type="button"
              className="wf-btn-ghost wf-btn-ghost--sm wf-hero-io-btn"
              disabled={importing || batchExportMode || batchExporting}
              onClick={() => setImportOpen(true)}
              title="导入工作流 JSON（支持批量）"
            >
              <span>导入</span>
              <IconDownload size={14} style={{ transform: 'rotate(180deg)' }} aria-hidden />
            </button>
          )}
          {onExportBatch && (
            <button
              type="button"
              className={`wf-btn-ghost wf-btn-ghost--sm wf-hero-io-btn ${batchExportMode ? 'is-active' : ''}`}
              disabled={importing || batchExporting}
              onClick={() => (batchExportMode ? cancelBatchExport() : beginBatchExport())}
              title="批量选择我的工作流并导出为 1 个 JSON"
            >
              <span>{batchExportMode ? '取消选择' : '导出'}</span>
              <IconDownload size={14} aria-hidden />
            </button>
          )}
          <button
            type="button"
            className="wf-btn-raised wf-btn-raised--sm wf-hero-action-btn"
            onClick={onCreateBlank}
            disabled={batchExportMode}
          >
            <IconPlus size={16} />
            新工作流
          </button>
        </>
      )}
    />
  )

  return (
    <div className="wf-view wf-view--my wf-view--market">
      {mode === 'graph' && (
        <div className="wf-view-body wf-view-body--fill">
          {viewHero}
          <WorkflowUniverseView
            templates={{ ...templates, presets }}
            onOpenWorkflow={(id) => {
              const item = allItems.find((t) => t.id === id)
              if (item) requestOpen(item)
            }}
            onGoTemplates={onGoTemplates}
            onCreateBlank={onCreateBlank}
            fnFilter="all"
          />
        </div>
      )}

      {mode === 'list' && (
        <div className="wf-view-body wf-view-body--market">
          {viewHero}

          {batchExportMode && (
            <div className="wf-batch-export-bar" role="status">
              <div className="wf-batch-export-bar-main">
                <strong>批量导出</strong>
                <span>已选 {batchSelectedIds.size} 个「我的工作流」</span>
              </div>
              <div className="wf-batch-export-bar-actions">
                <button
                  type="button"
                  className="wf-btn-ghost wf-btn-ghost--sm"
                  disabled={batchExporting}
                  onClick={selectAllVisibleCustom}
                >
                  全选当前列表
                </button>
                <button
                  type="button"
                  className="wf-btn-ghost wf-btn-ghost--sm"
                  disabled={batchExporting}
                  onClick={() => setBatchSelectedIds(new Set())}
                >
                  清空
                </button>
                <button
                  type="button"
                  className="wf-btn-ghost wf-btn-ghost--sm"
                  disabled={batchExporting}
                  onClick={cancelBatchExport}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="wf-btn-raised wf-btn-raised--sm"
                  disabled={batchExporting || batchSelectedIds.size === 0}
                  onClick={requestBatchExport}
                >
                  {batchExporting ? '导出中…' : `确认导出（${batchSelectedIds.size}）`}
                </button>
              </div>
            </div>
          )}

          <UniverseSummary
            libraryCount={libraryItems.length}
            custom={custom}
            favorites={favorites}
            recentCount={recentIds.length}
            runHistory={runHistory}
          />

          <div className="wf-universe-filters">
          <div className="wf-universe-toolbar wf-assets-toolbar-row">
            <nav className="wf-assets-source-tabs wf-category-tabs" role="tablist" aria-label="工作流库">
              {LIBRARY_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={libraryFilter === tab.id}
                  className={`wf-asset-source-tab ${libraryFilter === tab.id ? 'is-active' : ''}`}
                  onClick={() => setLibraryFilter(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </nav>
            {/* <div className="wf-universe-toolbar-end">
              <input
                type="search"
                className="wf-market-search"
                placeholder="搜索工作流名称或描述…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="搜索工作流"
              />
              {!templatesLoading && libraryFilter !== 'team' && (
                <span className="wf-universe-result-count">{tabItems.length} 条结果</span>
              )}
            </div> */}
          </div>

          <nav className="wf-assets-source-tabs wf-category-tabs" role="tablist" aria-label="题材分类">
            {TEMPLATE_GENRES.map((g) => (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={genreTab === g.id}
                className={`wf-asset-source-tab ${genreTab === g.id ? 'is-active' : ''}`}
                onClick={() => setGenreTab(g.id)}
              >
                {g.label}
              </button>
            ))}
          </nav>
          </div>

          {libraryFilter === 'preset' && (
            <p className="wf-view-tab-hint">
              内置官方工作流，仅供只读预览。完整浏览与下载请前往
              {' '}
              <button type="button" className="wf-promo-link" onClick={onGoTemplates}>工作流模板</button>
            </p>
          )}

          {templatesLoading && <div className="wf-skeleton wf-skeleton--grid" />}

          {!templatesLoading && libraryFilter === 'team' && (
            <div className="wf-market-empty">
              <span className="wf-market-empty-icon">👥</span>
              <h3>团队共享即将上线</h3>
              <p>与队友共享工作流、统一 Agent 配置，协作更高效</p>
            </div>
          )}

          {!templatesLoading && (libraryFilter === 'custom' || libraryFilter === 'all') && tabItems.length === 0 && (
            <div className="wf-market-empty wf-market-empty--inline">
              <IconSpark size={20} />
              <span>
                {libraryFilter === 'all' && '创作库中暂无工作流 — 从模板商店下载或新建空白画布'}
                {libraryFilter === 'custom' && '暂无自定义工作流 — 从模板商店下载或新建空白画布'}
              </span>
              <button type="button" className="wf-promo-link" onClick={onGoTemplates}>浏览模板商店</button>
            </div>
          )}

          {!templatesLoading && libraryFilter !== 'team' && libraryFilter !== 'custom' && libraryFilter !== 'all' && tabItems.length === 0 && (
            <div className="wf-market-empty wf-market-empty--inline">
              <IconSpark size={20} />
              <span>
                {libraryFilter === 'preset' && '暂无内置快捷工作流'}
                {libraryFilter === 'favorites' && '还没有收藏的工作流'}
                {libraryFilter === 'recent' && '打开工作流后会出现在这里'}
              </span>
            </div>
          )}

          {!templatesLoading && libraryFilter !== 'team' && tabItems.length > 0 && (
            <>
              <LibraryZoneHeader libraryFilter={libraryFilter} count={tabItems.length} />
              <section className="wf-market-section">
                <div className="wf-asset-market-grid">{tabItems.map(renderCard)}</div>
              </section>
            </>
          )}

          {!templatesLoading && (libraryFilter === 'custom' || libraryFilter === 'all') && (
            <StorePromoSection
              presets={presets}
              onGoTemplates={onGoTemplates}
              renderCard={renderCard}
            />
          )}

          {!templatesLoading && runHistory.length > 0 && (
            <section className="wf-run-history">
              <header className="wf-market-section-head">
                <h3>最近运行记录</h3>
                <span className="wf-run-history-hint">本地试运行与章节生成记录</span>
              </header>
              <div className="wf-run-history-list">
                {runHistory.map((run) => (
                  <RunHistoryRow key={run.id} run={run} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      <WorkflowConfirmDialog
        open={!!confirm}
        title={confirm?.title}
        message={confirm?.message}
        confirmLabel={confirm?.confirmLabel}
        danger={confirm?.danger}
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          try {
            await runConfirm()
          } catch (e) {
            const type = confirm?.type
            if (type !== 'export' && type !== 'export-batch') {
              setMsg(formatApiErrorMessage(e, (
                type === 'duplicate' ? '复制失败'
                  : type === 'delete' ? '删除失败'
                    : '打开失败'
              )))
            }
            throw e
          } finally {
            setOpeningId('')
            setDuplicatingId('')
            setDeletingId('')
            setExportingId('')
            setBatchExporting(false)
          }
        }}
      />

      <WorkflowImportModal
        open={importOpen}
        importing={importing}
        onClose={() => { if (!importing) setImportOpen(false) }}
        onConfirm={handleImportConfirm}
      />

      <WorkflowFloatingToast message={msg} onClear={() => setMsg('')} />
    </div>
  )
}
