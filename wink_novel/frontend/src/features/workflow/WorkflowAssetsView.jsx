import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatApiErrorMessage, getGatewayInfo } from '../../api'
import { subscribeLlmConfigChanged } from '../../llmConfigEvents'
import WorkflowAssetConfigForm from './WorkflowAssetConfigForm'
import WorkflowFloatingToast from './WorkflowFloatingToast'
import {
  getAssetRootGroup,
  inferAssetRootGroup,
} from './workflowAssetMeta'
import { assetRootFromLibrarySection } from './workflowAssetRootGroups'
import { LIBRARY_SECTIONS } from './nodeLibrarySchema'
import { useWorkflowLibrary } from './useWorkflowLibrary'
import WorkflowHiddenRestoreBanner from './WorkflowHiddenRestoreBanner'
import WorkflowAssetCard from './WorkflowAssetCard'
import WorkflowLibraryItemCard from './WorkflowLibraryItemCard'
import WorkflowLibraryItemPanel from './WorkflowLibraryItemPanel'
import WorkflowSnippetCard from './WorkflowSnippetCard'
import {
  recordAssetUse,
  stashPendingAsset,
  stashPendingSnippet,
} from './workflowActivityStore'
import {
  hasLocalAssetsToMigrate,
  migrateLocalAssetsIfNeeded,
  saveWorkflowAsset,
  deleteWorkflowAsset,
} from './workflowAssetsStore'
import {
  deleteWorkflowSnippet,
  listWorkflowSnippets,
  saveWorkflowSnippet,
  toggleWorkflowSnippetFavorite,
} from './workflowSnippetsStore'
import WorkflowSnippetPreviewPanel from './WorkflowSnippetPreviewPanel'
import WorkflowConfirmDialog from './WorkflowConfirmDialog'
import WorkflowComponentPreviewShell from './WorkflowComponentPreviewShell'
import { IconPlus } from './WorkflowIcons'
import WorkflowViewHero from './WorkflowViewHero'
import {
  getHiddenOfficialCounts,
  hideOfficialAsset,
  hideOfficialNode,
  restoreAllHiddenAssets,
  restoreAllHiddenOfficial,
} from './workflowHiddenStore'

const SOURCE_TABS = [
  { id: 'all', label: '全部' },
  { id: 'official', label: '官方' },
  { id: 'mine', label: '我的' },
  { id: 'favorites', label: '收藏' },
]

const KIND_TABS = [
  { id: 'all', label: '全部' },
  { id: 'agents', label: 'Agent节点' },
  { id: 'snippets', label: '片段节点' },
]

function filterBySource(item, sourceTab) {
  if (!item || sourceTab === 'all') return true
  if (sourceTab === 'favorites') return !!item.isFavorite
  if (sourceTab === 'official') return !!item.isOfficial
  if (sourceTab === 'mine') return !item.isOfficial
  return true
}

const LIBRARY_CATEGORY_TABS = [
  { id: 'all', label: '全部' },
  ...LIBRARY_SECTIONS.filter((s) => (
    s.id === 'input' || s.id === 'generation' || s.id === 'check' || s.id === 'optimize'
  )).map((s) => ({
    id: s.id,
    label: s.label,
    color: s.color,
    icon: s.icon,
  })),
]

function emptyDraft(rootGroupId = 'transform') {
  const group = getAssetRootGroup(rootGroupId)
  return {
    rootGroup: rootGroupId,
    nodeType: group?.nodeType || 'transform_agent',
    name: '',
    description: '',
    genre: 'general',
    config: group?.variant === 'summary' ? { variant: 'summary' } : {},
  }
}

function isOfficialAsset(asset) {
  return !!(asset?.isOfficial || asset?.source === 'official')
}

function assetMatches(a, b) {
  if (!a || !b) return false
  return a.id === b.id && isOfficialAsset(a) === isOfficialAsset(b)
}

export default function WorkflowAssetsView({ onGoWorkbench, onOpenSnippetInWorkbench }) {
  const [hiddenTick, setHiddenTick] = useState(0)
  const {
    loading,
    loadError,
    allAssets,
    refresh,
    refreshSnippets,
    buildTree,
  } = useWorkflowLibrary({ hiddenTick })

  const [libraryTab, setLibraryTab] = useState('all')
  const [sourceTab, setSourceTab] = useState('all')
  const [fnTab, setFnTab] = useState('all')
  const [query, _setQuery] = useState('')
  const [selectedLibraryItem, setSelectedLibraryItem] = useState(null)
  const [draft, setDraft] = useState(() => emptyDraft())
  const [editing, setEditing] = useState(null)
  const [panelMode, setPanelMode] = useState(null)
  const [previewSnippet, setPreviewSnippet] = useState(null)
  const [snippetEditMeta, setSnippetEditMeta] = useState(false)
  const [openingSnippet, setOpeningSnippet] = useState(false)
  const [savingAsset, setSavingAsset] = useState(false)
  const [msg, setMsg] = useState('')
  const [confirm, setConfirm] = useState(null)
  const [migratePrompt, setMigratePrompt] = useState(false)
  const [gatewayInfo, setGatewayInfo] = useState(null)

  const panelOpen = panelMode !== null
  const snippetPanelOpen = previewSnippet !== null
  const previewing = panelMode === 'preview' && editing
  const previewOfficial = previewing && isOfficialAsset(editing)

  const hiddenCounts = useMemo(() => getHiddenOfficialCounts(hiddenTick), [hiddenTick])

  const libraryTree = useMemo(() => {
    let tree = buildTree({
      tab: libraryTab,
      query: query.trim(),
      includeAgents: true,
      includeSnippets: true,
      includeWorkflows: false,
      includeBuiltins: false,
    })
    if (fnTab !== 'all') {
      tree = tree.filter((entry) => entry.section.id === fnTab)
    }
    if (sourceTab === 'all') return tree
    return tree.map((entry) => {
      const subgroups = entry.subgroups.map((sg) => ({
        ...sg,
        items: sg.items.filter((item) => filterBySource(item, sourceTab)),
      })).filter((sg) => sg.items.length)
      return {
        ...entry,
        subgroups,
        count: subgroups.reduce((n, sg) => n + sg.items.length, 0),
      }
    }).filter((entry) => entry.count > 0)
  }, [buildTree, libraryTab, query, fnTab, sourceTab])

  const visibleItemCount = useMemo(
    () => libraryTree.reduce((n, sec) => n + sec.count, 0),
    [libraryTree],
  )

  const userCount = useMemo(
    () => allAssets.filter((a) => !isOfficialAsset(a)).length,
    [allAssets],
  )
  const officialCount = useMemo(
    () => allAssets.filter((a) => isOfficialAsset(a)).length,
    [allAssets],
  )

  const refreshAssetsOnly = useCallback(async () => {
    await refresh()
    if (hasLocalAssetsToMigrate()) setMigratePrompt(true)
  }, [refresh])

  useEffect(() => {
    if (hasLocalAssetsToMigrate()) setMigratePrompt(true)
    getGatewayInfo().then((res) => setGatewayInfo(res?.data || null)).catch(() => {})
  }, [])

  useEffect(() => subscribeLlmConfigChanged((detail) => {
    if (detail?.reason === 'global-agent-models') return
    if (detail?.gatewayInfo) {
      setGatewayInfo(detail.gatewayInfo)
      return
    }
    if (detail?.reason === 'catalog-sync') return
    getGatewayInfo().then((res) => setGatewayInfo(res?.data || null)).catch(() => {})
  }), [])

  const notify = (text) => setMsg(text)

  const closePanel = () => {
    setPanelMode(null)
    setEditing(null)
  }

  const closeSnippetPanel = () => {
    setPreviewSnippet(null)
    setSnippetEditMeta(false)
  }

  useEffect(() => {
    if (!panelOpen && !snippetPanelOpen) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (snippetPanelOpen) closeSnippetPanel()
        else closePanel()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [panelOpen, snippetPanelOpen])

  const openPreview = (asset) => {
    if (panelMode === 'preview' && assetMatches(editing, asset)) {
      closePanel()
      return
    }
    closeSnippetPanel()
    setSelectedLibraryItem(null)
    setEditing({ ...asset })
    setPanelMode('preview')
    setMsg(`正在预览「${asset.name}」`)
  }

  const openCreate = () => {
    closeSnippetPanel()
    setSelectedLibraryItem(null)
    setEditing(null)
    const rootId = fnTab !== 'all' ? assetRootFromLibrarySection(fnTab) : 'transform'
    setDraft(emptyDraft(rootId))
    setPanelMode('create')
  }

  const openEdit = (asset) => {
    if (isOfficialAsset(asset)) {
      notify('官方资产不可编辑，请先复制后再编辑')
      return
    }
    closeSnippetPanel()
    setSelectedLibraryItem(null)
    setEditing({ ...asset })
    setPanelMode('edit')
  }

  const switchPreviewToEdit = () => {
    if (previewOfficial) {
      notify('官方资产不可编辑，请先复制后再编辑')
      return
    }
    setPanelMode('edit')
  }

  const toggleEditor = () => {
    if (panelMode === 'create') closePanel()
    else openCreate()
  }

  const handleMigrate = async () => {
    try {
      const res = await migrateLocalAssetsIfNeeded()
      setMsg(`已迁移 ${res.imported || 0} 条资产到工作区`)
      setMigratePrompt(false)
      await refresh()
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '迁移失败'))
    }
  }

  const handleCreate = async () => {
    const src = draft
    const group = getAssetRootGroup(src.rootGroup)
    if (!group) return
    setSavingAsset(true)
    try {
      await saveWorkflowAsset({
        ...src,
        name: src.name || `${group.label} 预设`,
        nodeType: group.nodeType,
        config: { ...(src.config || {}) },
      })
      setDraft(emptyDraft(src.rootGroup))
      closePanel()
      await refresh()
      setMsg('资产已保存')
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '保存失败'))
    } finally {
      setSavingAsset(false)
    }
  }

  const handleSaveEdit = async () => {
    if (!editing || isOfficialAsset(editing)) return
    setSavingAsset(true)
    try {
      await saveWorkflowAsset(editing)
      closePanel()
      await refresh()
      setMsg('已更新')
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '更新失败'))
    } finally {
      setSavingAsset(false)
    }
  }

  const executeCopyAsset = async (asset) => {
    const root = inferAssetRootGroup(asset)
    await saveWorkflowAsset({
      rootGroup: asset.rootGroup || root.id,
      nodeType: asset.nodeType || root.nodeType,
      name: `${asset.name}（副本）`,
      description: asset.description || '',
      genre: asset.genre || 'general',
      config: { ...(asset.config || {}) },
    })
    await refresh()
    setMsg('已复制到我的资产')
  }

  const requestCopyAsset = (asset) => {
    if (!asset) return
    setConfirm({
      type: 'copy-asset',
      item: asset,
      title: '复制组件',
      message: `确定复制「${asset.name}」到我的资产？\n复制后可独立编辑配置。`,
      confirmLabel: '确认复制',
    })
  }

  const executeDeleteAsset = async (asset) => {
    if (!asset?.id) return
    if (isOfficialAsset(asset)) {
      hideOfficialAsset(asset.id)
      setHiddenTick((t) => t + 1)
      if (panelMode !== null && assetMatches(editing, asset)) closePanel()
      setMsg('组件已删除')
      return
    }
    await deleteWorkflowAsset(asset.id)
    if (panelMode !== null && editing?.id === asset.id) closePanel()
    await refresh()
    setMsg('组件已删除')
  }

  const requestDeleteAsset = (asset) => {
    if (!asset?.id) return
    const official = isOfficialAsset(asset)
    setConfirm({
      type: 'delete-asset',
      item: asset,
      title: '删除组件',
      message: official
        ? `确定删除「${asset.name}」？\n官方组件是内置预设，将从创作组件和创作中心组件库移除。`
        : `确定删除「${asset.name}」？\n删除后不可恢复。`,
      confirmLabel: '删除',
      danger: true,
    })
  }

  const executeDeleteSnippet = (snippet) => {
    if (!snippet?.id) return
    deleteWorkflowSnippet(snippet.id)
    if (previewSnippet?.id === snippet.id) closeSnippetPanel()
    refreshSnippets()
    setMsg('片段已删除')
  }

  const executeDeleteBuiltin = (item) => {
    const nodeType = item?.nodeType || item?.id
    if (!nodeType) return
    hideOfficialNode(nodeType)
    setHiddenTick((t) => t + 1)
    if (selectedLibraryItem?.id === item.id && selectedLibraryItem?.kind === item.kind) {
      setSelectedLibraryItem(null)
    }
    setMsg('组件已删除')
  }

  const _requestDeleteBuiltin = (item) => {
    if (!item?.nodeType && !item?.id) return
    setConfirm({
      type: 'delete-builtin',
      item,
      title: '删除组件',
      message: `确定删除「${item.label}」？\n内置流程节点将从创作组件和创作中心组件库移除。`,
      confirmLabel: '删除',
      danger: true,
    })
  }

  const requestDeleteSnippet = (snippet) => {
    if (!snippet?.id) return
    setConfirm({
      type: 'delete-snippet',
      item: snippet,
      title: '删除片段',
      message: `确定删除「${snippet.name}」？\n删除后不可恢复。`,
      confirmLabel: '删除',
    })
  }

  const runConfirm = async () => {
    if (!confirm?.item) return
    const { type, item } = confirm
    if (type === 'copy-asset') {
      await executeCopyAsset(item)
    } else if (type === 'delete-asset') {
      await executeDeleteAsset(item)
    } else if (type === 'delete-snippet') {
      executeDeleteSnippet(item)
    } else if (type === 'delete-builtin') {
      executeDeleteBuiltin(item)
    }
  }

  const handleAddToWorkflow = (asset) => {
    recordAssetUse(asset.id)
    stashPendingAsset(asset)
    setMsg(`「${asset.name}」已就绪，请在创作中心组件库拖入对应节点`)
    onGoWorkbench?.()
  }

  const handleAddSnippetToWorkflow = (snippet) => {
    stashPendingSnippet(snippet)
    setMsg(`「${snippet.name}」已就绪，请在创作中心「片段」分区拖入画布（折叠插入）`)
    onGoWorkbench?.()
  }

  const openSnippetPreview = (snippet) => {
    if (previewSnippet?.id === snippet.id) {
      closeSnippetPanel()
      return
    }
    closePanel()
    setSelectedLibraryItem(null)
    setPreviewSnippet({ ...snippet })
    setSnippetEditMeta(false)
    setMsg(`正在预览片段「${snippet.name}」`)
  }

  const openSnippetEditMeta = (snippet) => {
    closePanel()
    setSelectedLibraryItem(null)
    setPreviewSnippet({ ...snippet })
    setSnippetEditMeta(true)
  }

  const handleSaveSnippetMeta = (updates) => {
    if (!previewSnippet) return
    try {
      const saved = saveWorkflowSnippet({ ...previewSnippet, ...updates })
      setPreviewSnippet(saved)
      setSnippetEditMeta(false)
      refreshSnippets()
      setMsg('片段信息已更新')
    } catch (e) {
      setMsg(e?.message || '保存失败')
    }
  }

  const handleOpenSnippetInWorkbench = async (snippet) => {
    if (!onOpenSnippetInWorkbench) {
      notify('请从创作中心打开片段编辑')
      return
    }
    setOpeningSnippet(true)
    try {
      const ok = await onOpenSnippetInWorkbench(snippet)
      if (ok) closeSnippetPanel()
    } finally {
      setOpeningSnippet(false)
    }
  }

  const _handleDeleteAsset = requestDeleteAsset

  const handleDeleteSnippet = requestDeleteSnippet

  const _handleToggleSnippetFavorite = (snippet) => {
    toggleWorkflowSnippetFavorite(snippet.id)
    const updated = listWorkflowSnippets().find((s) => s.id === snippet.id)
    refreshSnippets()
    if (previewSnippet?.id === snippet.id && updated) {
      setPreviewSnippet({ ...updated })
    }
  }

  const panelTitle = panelMode === 'preview'
    ? '预览资产'
    : panelMode === 'edit'
      ? '编辑资产'
      : '新建资产'

  const assetPreviewPanel = panelOpen && panelMode === 'preview' && editing ? createPortal(
    <WorkflowComponentPreviewShell
      title="预览资产"
      panelTitleId="wf-asset-panel-title"
      onClose={closePanel}
      readonlyHint={
        previewOfficial
          ? '官方资产需先复制到我的资产，方可修改配置。'
          : '当前仅可查看配置。如需修改，请点击下方「编辑」。'
      }
      footer={(
        <>
          <button type="button" className="wf-btn-raised wf-btn-raised--sm" onClick={() => handleAddToWorkflow(editing)}>
            加入工作流
          </button>
          <button
            type="button"
            className={`wf-btn-ghost wf-btn-ghost--sm ${previewOfficial ? 'is-locked' : ''}`}
            aria-disabled={previewOfficial}
            title={previewOfficial ? '官方资产不可编辑，请先复制' : undefined}
            onClick={switchPreviewToEdit}
          >
            编辑
          </button>
          <button type="button" className="wf-btn-ghost wf-btn-ghost--sm" onClick={() => requestCopyAsset(editing)}>
            复制
          </button>
        </>
      )}
    >
      <WorkflowAssetConfigForm
        mode="edit"
        value={editing}
        readOnly
        onChange={() => {}}
        gatewayInfo={gatewayInfo}
      />
    </WorkflowComponentPreviewShell>,
    document.body,
  ) : null

  const assetEditPanel = panelOpen && panelMode !== 'preview' ? createPortal(
    <>
      <div
        className="wf-market-panel-backdrop wf-asset-panel-backdrop"
        role="presentation"
        onClick={closePanel}
        aria-hidden
      />
      <aside
        className="wf-inspector wf-asset-editor-float wf-asset-panel--flush-top"
        data-novelos="1"
        role="dialog"
        aria-labelledby="wf-asset-edit-panel-title"
        aria-modal="true"
      >
        <div className="wf-inspector-header">
          <div className="wf-inspector-tabs">
            <span className="wf-inspector-tab is-active" id="wf-asset-edit-panel-title">
              {panelTitle}
            </span>
          </div>
          <button type="button" className="wf-asset-editor-float-close" onClick={closePanel} aria-label="关闭">
            ×
          </button>
        </div>
        <div className="wf-inspector-body">
          {panelMode === 'edit' && editing && (
            <>
              <WorkflowAssetConfigForm
                mode="edit"
                value={editing}
                onChange={setEditing}
                gatewayInfo={gatewayInfo}
              />
              <div className="wf-assets-form-actions">
                <button type="button" className="wf-btn-raised wf-btn-raised--sm" disabled={savingAsset} aria-busy={savingAsset ? 'true' : 'false'} onClick={handleSaveEdit}>
                  {savingAsset ? '保存中…' : '保存'}
                </button>
                <button type="button" className="wf-btn-ghost wf-btn-ghost--sm" onClick={closePanel}>取消</button>
              </div>
            </>
          )}
          {panelMode === 'create' && (
            <>
              <WorkflowAssetConfigForm
                mode="create"
                value={draft}
                onChange={setDraft}
                gatewayInfo={gatewayInfo}
                showRootGroupPicker
              />
              <div className="wf-assets-form-actions">
                <button type="button" className="wf-btn-raised wf-btn-raised--sm" disabled={savingAsset} aria-busy={savingAsset ? 'true' : 'false'} onClick={handleCreate}>
                  {savingAsset ? '保存中…' : '保存为资产'}
                </button>
                <button type="button" className="wf-btn-ghost wf-btn-ghost--sm" onClick={() => setDraft(emptyDraft(draft.rootGroup))}>
                  清空
                </button>
              </div>
            </>
          )}
        </div>
      </aside>
    </>,
    document.body,
  ) : null

  const handleSnippetEditMeta = (snippet, enable = true) => {
    if (enable) {
      openSnippetEditMeta(snippet)
      return
    }
    setSnippetEditMeta(false)
    if (snippet) setPreviewSnippet({ ...snippet })
  }

  const snippetPreviewPanel = previewSnippet ? (
    <WorkflowSnippetPreviewPanel
      snippet={previewSnippet}
      editMeta={snippetEditMeta}
      opening={openingSnippet}
      onClose={closeSnippetPanel}
      onAddToWorkflow={handleAddSnippetToWorkflow}
      onOpenInWorkbench={handleOpenSnippetInWorkbench}
      onEditMeta={handleSnippetEditMeta}
      onSaveMeta={handleSaveSnippetMeta}
      onDelete={handleDeleteSnippet}
    />
  ) : null

  const handleLibraryItemSelect = (item) => {
    if (item.kind === 'asset' && item.asset) {
      setSelectedLibraryItem(null)
      openPreview(item.asset)
      return
    }
    if (item.kind === 'snippet' && item.snippet) {
      setSelectedLibraryItem(null)
      openSnippetPreview(item.snippet)
      return
    }
    closeSnippetPanel()
    setSelectedLibraryItem(item)
    closePanel()
  }

  const handleGoWorkbenchFromItem = (item) => {
    if (item?.kind === 'asset' && item.asset) {
      handleAddToWorkflow(item.asset)
      return
    }
    if (item?.kind === 'snippet' && item.snippet) {
      handleAddSnippetToWorkflow(item.snippet)
      return
    }
    onGoWorkbench?.()
    setMsg('请在创作中心左侧组件库拖入该组件')
  }

  const libraryItemPanel = selectedLibraryItem ? createPortal(
    <WorkflowLibraryItemPanel
      item={selectedLibraryItem}
      onClose={() => setSelectedLibraryItem(null)}
      onGoWorkbench={handleGoWorkbenchFromItem}
    />,
    document.body,
  ) : null

  const renderLibraryItem = (item) => {
    if (item.kind === 'asset' && item.asset) {
      const asset = item.asset
      const official = item.isOfficial || isOfficialAsset(asset)
      return (
        <WorkflowAssetCard
          key={`asset:${item.id}`}
          asset={asset}
          isOfficial={official}
          isFavorite={item.isFavorite}
          previewActive={panelMode === 'preview' && assetMatches(editing, asset)}
          onPreview={openPreview}
          onEdit={openEdit}
          onLockedAction={notify}
          onDelete={requestDeleteAsset}
        />
      )
    }

    if (item.kind === 'snippet' && item.snippet) {
      const snippet = item.snippet
      return (
        <WorkflowSnippetCard
          key={`snippet:${item.id}`}
          snippet={snippet}
          isFavorite={item.isFavorite}
          previewActive={previewSnippet?.id === snippet.id}
          onPreview={openSnippetPreview}
          onEdit={openSnippetEditMeta}
          onDelete={requestDeleteSnippet}
        />
      )
    }

    // 不再投放 kind=builtin 的流程节点；未知条目仅预览
    return (
      <WorkflowLibraryItemCard
        key={`${item.kind}:${item.id}`}
        item={item}
        previewActive={selectedLibraryItem?.id === item.id && selectedLibraryItem?.kind === item.kind}
        onSelect={handleLibraryItemSelect}
        onLockedAction={notify}
        onEdit={() => notify('该组件不可在此编辑')}
        onDelete={undefined}
      />
    )
  }

  return (
    <div className={`wf-view wf-view--assets wf-view--market ${panelOpen || snippetPanelOpen || selectedLibraryItem ? 'is-editor-open' : ''}`}>
      <div className="wf-view-body wf-view-body--market">
        <WorkflowViewHero
          variant="assets"
          title="创作组件"
          meta={loading
            ? '加载中…'
            : `${visibleItemCount} 项与创作中心组件库同步 · Agent 预设 官方 ${officialCount} · 我的 ${userCount}`}
          actions={(
            <button
              type="button"
              className={`wf-btn-raised wf-btn-raised--sm ${panelMode === 'create' ? 'is-active' : ''}`}
              onClick={toggleEditor}
              aria-expanded={panelMode === 'create'}
            >
              <IconPlus size={16} />
              {panelMode === 'create' ? '关闭' : '新建 Agent 预设'}
            </button>
          )}
        />

        <WorkflowHiddenRestoreBanner
          hiddenPresets={0}
          hiddenAssets={hiddenCounts.assets + hiddenCounts.nodes}
          onRestoreAssets={() => { restoreAllHiddenAssets(); setHiddenTick((t) => t + 1) }}
          onRestoreAll={() => { restoreAllHiddenOfficial(); setHiddenTick((t) => t + 1) }}
        />

        <nav className="wf-assets-source-tabs wf-category-tabs" role="tablist" aria-label="组件库分类">
          {KIND_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={libraryTab === tab.id}
              className={`wf-asset-source-tab ${libraryTab === tab.id ? 'is-active' : ''}`}
              onClick={() => setLibraryTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        <div className="wf-assets-toolbar-anchor">
          <div className="wf-assets-toolbar-row">
            {(libraryTab === 'all' || libraryTab === 'agents' || libraryTab === 'snippets') && (
              <nav className="wf-assets-source-tabs wf-category-tabs" role="tablist" aria-label="分区筛选">
                {LIBRARY_CATEGORY_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={fnTab === tab.id}
                    className={`wf-asset-source-tab ${fnTab === tab.id ? 'is-active' : ''}`}
                    onClick={() => setFnTab(tab.id)}
                  >
                    {tab.label}
                  </button>
                ))}
              </nav>
            )}
          </div>
        </div>

        {assetPreviewPanel}
        {assetEditPanel}
        {snippetPreviewPanel}
        {libraryItemPanel}

        <nav className="wf-assets-source-tabs" role="tablist" aria-label="来源筛选">
          {SOURCE_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={sourceTab === tab.id}
              className={`wf-asset-source-tab ${sourceTab === tab.id ? 'is-active' : ''}`}
              onClick={() => setSourceTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        {migratePrompt && (
          <div className="wf-migrate-banner">
            <span>检测到浏览器本地资产，可迁移到工作区持久保存</span>
            <button type="button" className="wf-btn-raised wf-btn-raised--sm" onClick={handleMigrate}>立即迁移</button>
            <button type="button" className="wf-btn-ghost wf-btn-ghost--sm" onClick={() => setMigratePrompt(false)}>稍后</button>
          </div>
        )}

        {loadError && !loading && (
          <div className="wf-inline-load-error">
            <span>{loadError}</span>
            <button type="button" className="wf-mini-btn" onClick={refreshAssetsOnly}>重试</button>
          </div>
        )}

        {loading && <div className="wf-skeleton wf-skeleton--grid" />}

        {!loading && !loadError && visibleItemCount === 0 && (
          <p className="wf-inline-empty">
            {libraryTab === 'recent' && '暂无最近使用的组件'}
            {libraryTab === 'favorites' && '还没有收藏的组件'}
            {libraryTab === 'agents' && !query && '暂无 Agent 节点'}
            {libraryTab === 'snippets' && !query && '暂无片段节点'}
            {libraryTab === 'all' && !query && '当前筛选下暂无组件'}
            {(libraryTab === 'all' || libraryTab === 'agents' || libraryTab === 'snippets') && query && '没有匹配的组件'}
          </p>
        )}

        {!loading && !loadError && libraryTree.map((entry) => {
          const items = entry.subgroups.flatMap((sg) => sg.items)
          return (
            <section key={entry.section.id} className="wf-market-section">
              <header className="wf-market-section-head">
                <h3>
                  <span className="wf-fn-section-icon" style={{ color: entry.section.color }}>{entry.section.icon}</span>
                  {entry.section.label}
                  <em>{entry.count}</em>
                </h3>
              </header>
              <div className="wf-asset-market-grid">
                {items.map(renderLibraryItem)}
              </div>
            </section>
          )
        })}
      </div>

      <WorkflowFloatingToast message={msg} onClear={() => setMsg('')} />

      <WorkflowConfirmDialog
        open={!!confirm}
        title={confirm?.title}
        message={confirm?.message}
        confirmLabel={confirm?.confirmLabel}
        danger={!!confirm?.danger || confirm?.type?.includes('delete')}
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          try {
            await runConfirm()
          } catch (e) {
            const fallback = confirm?.type === 'copy-asset' ? '复制失败' : '删除失败'
            setMsg(formatApiErrorMessage(e, fallback))
            throw e
          }
        }}
      />
    </div>
  )
}
