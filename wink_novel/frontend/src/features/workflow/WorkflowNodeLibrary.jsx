import { useEffect, useMemo, useState } from 'react'
import {
  LIBRARY_TABS,
  listSectionFilterChips,
} from './nodeLibrarySchema'
import PaletteItemCard from './PaletteItemCard'
import { useWorkflowLibrary } from './useWorkflowLibrary'
import {
  recordAssetUse,
  recordSnippetUse,
} from './workflowActivityStore'

function LibrarySection({ section, subgroups, collapsed, onToggle, query, selectedItemId, onDragStart, onItemSelect }) {
  if (!subgroups?.length) return null
  const items = subgroups.flatMap((sg) => sg.items)
  const total = items.length
  return (
    <section className={`wf-node-layer wf-library-section ${collapsed ? 'is-collapsed' : ''}`}>
      <button
        type="button"
        className="wf-node-layer-head"
        onClick={onToggle}
        title={section.description || undefined}
      >
        <span className="wf-node-layer-dot" style={{ background: section.color }} />
        <span className="wf-node-layer-name">{section.label}</span>
        <em>{total}</em>
        <span className="wf-node-layer-chevron" aria-hidden />
      </button>
      {!collapsed && (
        <div className="wf-palette-grid wf-palette-grid--cards">
          {items.map((item) => (
            <PaletteItemCard
              key={`${item.kind}:${item.id}`}
              item={item}
              query={query}
              isSelected={selectedItemId === item.id}
              onDragStart={(e, paletteItem) => {
                if (paletteItem.kind === 'snippet') {
                  recordSnippetUse(paletteItem.snippet.id)
                } else if (paletteItem.kind === 'asset') {
                  recordAssetUse(paletteItem.asset.id, paletteItem.nodeType)
                } else if (paletteItem.kind === 'builtin') {
                  recordAssetUse(`node:${paletteItem.nodeType}`, paletteItem.nodeType)
                }
                onDragStart?.(e, paletteItem.nodeType, paletteItem.asset)
              }}
              onItemSelect={(paletteItem) => {
                if (paletteItem.kind === 'template') {
                  onItemSelect?.({
                    id: paletteItem.id,
                    isWorkflow: true,
                    template: paletteItem.template,
                    label: paletteItem.label,
                    isOfficial: paletteItem.isOfficial,
                  })
                } else if (paletteItem.kind === 'snippet') {
                  onItemSelect?.({
                    id: paletteItem.id,
                    snippet: paletteItem.snippet,
                    isSnippet: true,
                    label: paletteItem.label,
                  })
                } else {
                  onItemSelect?.({
                    ...paletteItem,
                    id: paletteItem.id,
                    nodeType: paletteItem.nodeType || paletteItem.id,
                    label: paletteItem.label,
                    asset: paletteItem.asset,
                  })
                }
              }}
            />
          ))}
        </div>
      )}
    </section>
  )
}

export default function WorkflowNodeLibrary({
  query = '',
  contentType = 'custom',
  onDragStart,
  onItemSelect,
  selectedItemId = '',
}) {
  const q = String(query || '').trim()
  const [collapsed, setCollapsed] = useState({})
  const [sectionFilter, setSectionFilter] = useState('all')
  const [libraryTab, setLibraryTab] = useState('all')
  const { loading, buildTree } = useWorkflowLibrary()

  useEffect(() => {
    if (!q) return
    setCollapsed({})
    setSectionFilter('all')
  }, [q])

  useEffect(() => {
    if (libraryTab === 'workflows') setSectionFilter('all')
  }, [libraryTab])

  const tree = useMemo(() => buildTree({
    contentType,
    tab: libraryTab,
    query: q,
    includeAgents: true,
    includeSnippets: true,
    includeWorkflows: true,
    includeBuiltins: false,
  }), [buildTree, contentType, libraryTab, q])

  const workflowSection = useMemo(
    () => tree.find((entry) => entry.section.id === 'components') || null,
    [tree],
  )

  const nodeSections = useMemo(
    () => tree.filter((entry) => entry.section.id !== 'components'),
    [tree],
  )

  const filteredNodeSections = useMemo(() => {
    if (sectionFilter === 'all') return nodeSections
    return nodeSections.filter((entry) => entry.section.id === sectionFilter)
  }, [nodeSections, sectionFilter])

  const showWorkflowSection = libraryTab === 'all' || libraryTab === 'workflows'

  const totalCount = useMemo(() => {
    let count = filteredNodeSections.reduce((n, e) => n + e.count, 0)
    if (showWorkflowSection && workflowSection) count += workflowSection.count
    return count
  }, [filteredNodeSections, showWorkflowSection, workflowSection])

  const toggleSection = (id) => {
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const _sectionChips = listSectionFilterChips()

  return (
    <div className="wf-node-library">
      <div className="wf-node-library-top">
        <div className="wf-library-search">
        </div>
        <div className="wf-node-library-head">
          <span className="wf-node-library-title">组件库</span>
          {/* <span className="wf-node-library-hint">与「创作组件」页数据同步 · 拖入画布编排</span> */}
        </div>
        <div className="wf-library-tabs" role="tablist" aria-label="组件分类">
          {LIBRARY_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={libraryTab === tab.id}
              className={`wf-library-tab ${libraryTab === tab.id ? 'is-active' : ''}`}
              onClick={() => setLibraryTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="wf-node-library-scroll">
        {loading && <div className="wf-skeleton wf-skeleton--list" aria-label="加载组件库" />}

        {!loading && totalCount === 0 && (
          <p className="wf-library-empty">
            {libraryTab === 'recent' && '暂无最近使用的组件'}
            {libraryTab === 'favorites' && '还没有收藏的组件'}
            {libraryTab === 'agents' && !q && '暂无 Agent 节点'}
            {libraryTab === 'snippets' && !q && '暂无片段节点'}
            {libraryTab === 'workflows' && !q && '暂无工作流节点'}
            {libraryTab === 'all' && !q && '当前内容类型下暂无可用节点'}
            {(libraryTab === 'all' || libraryTab === 'agents' || libraryTab === 'snippets' || libraryTab === 'workflows') && q && '没有匹配的组件'}
          </p>
        )}

        {!loading && filteredNodeSections.map((entry) => (
          <LibrarySection
            key={entry.section.id}
            section={entry.section}
            subgroups={entry.subgroups}
            collapsed={collapsed[entry.section.id]}
            onToggle={() => toggleSection(entry.section.id)}
            query={q}
            selectedItemId={selectedItemId}
            onDragStart={onDragStart}
            onItemSelect={onItemSelect}
          />
        ))}

        {!loading && showWorkflowSection && workflowSection && (
          <LibrarySection
            key={workflowSection.section.id}
            section={workflowSection.section}
            subgroups={workflowSection.subgroups}
            collapsed={collapsed[workflowSection.section.id]}
            onToggle={() => toggleSection(workflowSection.section.id)}
            query={q}
            selectedItemId={selectedItemId}
            onDragStart={onDragStart}
            onItemSelect={onItemSelect}
          />
        )}
      </div>
    </div>
  )
}
