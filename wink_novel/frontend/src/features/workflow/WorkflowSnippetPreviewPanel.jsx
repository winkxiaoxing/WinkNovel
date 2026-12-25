import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { NODE_LAYERS, NODE_TYPES } from './nodeRegistry'
import WorkflowAlternateViews from './WorkflowAlternateViews'
import WorkflowComponentPreviewShell from './WorkflowComponentPreviewShell'
import WorkflowInspectorSection from './WorkflowInspectorSection'
import {
  describeSnippetAgents,
  getSnippetStats,
  snippetToMiniWorkflow,
} from './workflowSnippetUtils'

const SNIPPET_META = NODE_TYPES.snippet || {}
const SNIPPET_LAYER = NODE_LAYERS[SNIPPET_META.layer] || NODE_LAYERS.planning || {}

export default function WorkflowSnippetPreviewPanel({
  snippet,
  editMeta = false,
  onClose,
  onOpenInWorkbench,
  onEditMeta,
  onSaveMeta,
  onDelete,
  onAddToWorkflow,
  opening = false,
}) {
  const [metaDraft, setMetaDraft] = useState({ name: snippet?.name || '', description: snippet?.description || '' })
  const miniWorkflow = useMemo(() => snippetToMiniWorkflow(snippet), [snippet])
  const stats = useMemo(() => getSnippetStats(snippet), [snippet])
  const layerColor = SNIPPET_LAYER.color || 'var(--wf-accent)'

  useEffect(() => {
    setMetaDraft({ name: snippet?.name || '', description: snippet?.description || '' })
  }, [snippet?.id, snippet?.name, snippet?.description])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  if (!snippet) return null

  const panelTitle = editMeta ? '编辑片段' : '预览资产'
  const readonlyHint = editMeta
    ? '修改片段名称与描述，内部结构请在创作中心编辑。'
    : '当前仅可查看片段结构。如需修改基本信息，请点击下方「编辑」。'

  return createPortal(
    <WorkflowComponentPreviewShell
      title={panelTitle}
      panelTitleId="wf-snippet-panel-title"
      onClose={onClose}
      showReadonlyBanner={!editMeta}
      readonlyHint={readonlyHint}
      footer={editMeta ? (
        <>
          <button
            type="button"
            className="wf-btn-raised wf-btn-raised--sm"
            onClick={() => onSaveMeta?.({ name: metaDraft.name.trim(), description: metaDraft.description.trim() })}
          >
            保存
          </button>
          <button type="button" className="wf-btn-ghost wf-btn-ghost--sm" onClick={() => onEditMeta?.(snippet, false)}>
            取消
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            className="wf-btn-raised wf-btn-raised--sm"
            onClick={() => (onAddToWorkflow ? onAddToWorkflow(snippet) : onOpenInWorkbench?.(snippet))}
            disabled={opening}
          >
            {opening ? '打开中…' : '加入工作流'}
          </button>
          <button type="button" className="wf-btn-ghost wf-btn-ghost--sm" onClick={() => onEditMeta?.(snippet, true)}>
            编辑
          </button>
          <button type="button" className="wf-btn-ghost wf-btn-ghost--sm wf-btn-ghost--danger" onClick={() => onDelete?.(snippet)}>
            删除
          </button>
        </>
      )}
    >
      <div className={`wf-asset-config-form ${editMeta ? '' : 'is-readonly'}`}>
        <div className="wf-inspector-hero" style={{ '--wf-node-accent': layerColor }}>
          <span className="wf-inspector-node-icon" aria-hidden>{SNIPPET_META.icon || '📦'}</span>
          <div className="wf-inspector-hero-text">
            <div className="wf-inspector-hero-badges">
              <span className="wf-inspector-layer-badge">{SNIPPET_LAYER.label || '策划层'}</span>
              <span className="wf-inspector-cat-badge wf-inspector-cat-badge--readonly">只读</span>
              <span className="wf-inspector-cat-badge">流程片段</span>
              {snippet.favorite && <span className="wf-inspector-cat-badge">已收藏</span>}
            </div>
            <div className="wf-inspector-node-title">{snippet.name || '未命名片段'}</div>
            <div className="wf-inspector-node-desc">
              {snippet.description || describeSnippetAgents(snippet) || '折叠插入画布，复用一组已编排节点'}
            </div>
          </div>
        </div>

        {editMeta ? (
          <WorkflowInspectorSection sectionId="basic" defaultOpen summary={metaDraft.name || '未命名片段'}>
            <label className="wf-field wf-field--light">
              <span>片段名称</span>
              <input
                type="text"
                value={metaDraft.name}
                onChange={(e) => setMetaDraft((d) => ({ ...d, name: e.target.value }))}
              />
            </label>
            <label className="wf-field wf-field--light">
              <span>描述</span>
              <textarea
                rows={3}
                value={metaDraft.description}
                onChange={(e) => setMetaDraft((d) => ({ ...d, description: e.target.value }))}
              />
            </label>
          </WorkflowInspectorSection>
        ) : (
          <>
            <WorkflowInspectorSection
              sectionId="basic"
              summary={`${stats.nodeCount} Agent · ${stats.edgeCount} 连线`}
            >
              <div className="wf-universe-tile-metrics wf-market-panel-metrics">
                <div className="wf-universe-tile-metric">
                  <span className="wf-universe-tile-metric-val">{stats.nodeCount}</span>
                  <span className="wf-universe-tile-metric-lbl">Agent</span>
                </div>
                <div className="wf-universe-tile-metric">
                  <span className="wf-universe-tile-metric-val">{stats.edgeCount}</span>
                  <span className="wf-universe-tile-metric-lbl">连线</span>
                </div>
                <div className="wf-universe-tile-metric">
                  <span className="wf-universe-tile-metric-val">{stats.stepCount}</span>
                  <span className="wf-universe-tile-metric-lbl">步数</span>
                </div>
              </div>
              <label className="wf-field wf-field--light">
                <span>片段说明</span>
                <textarea
                  rows={3}
                  value={snippet.description || describeSnippetAgents(snippet) || ''}
                  disabled
                  readOnly
                />
              </label>
            </WorkflowInspectorSection>

            <WorkflowInspectorSection sectionId="context" title="片段结构" icon="◫" defaultOpen summary={`${stats.nodeCount} 节点`}>
              <WorkflowAlternateViews workflow={miniWorkflow} view="list" compact />
            </WorkflowInspectorSection>
          </>
        )}
      </div>
    </WorkflowComponentPreviewShell>,
    document.body,
  )
}
