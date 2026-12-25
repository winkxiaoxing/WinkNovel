import WorkflowSourceBadge from './WorkflowSourceBadge'
import { NODE_LAYERS, NODE_TYPES } from './nodeRegistry'
import {
  describeSnippetAgents,
  getSnippetStats,
} from './workflowSnippetUtils'

const SNIPPET_LAYER = NODE_LAYERS[NODE_TYPES.snippet?.layer] || NODE_LAYERS.planning || {}

export default function WorkflowSnippetCard({
  snippet,
  isFavorite = false,
  previewActive = false,
  onPreview,
  onEdit,
  onDelete,
}) {
  const stats = getSnippetStats(snippet)
  const excerpt = (snippet.description || describeSnippetAgents(snippet))
    .replace(/\s+/g, ' ')
    .trim()
  const accent = SNIPPET_LAYER.color || 'var(--wf-accent)'

  const openPreview = () => onPreview?.(snippet)

  return (
    <article
      className={`wf-asset-market-card wf-asset-market-card--static wf-market-card--snippet ${isFavorite ? 'is-fav' : ''} ${previewActive ? 'is-active' : ''}`}
      style={{ '--wf-asset-accent': accent }}
    >
      <div
        className="wf-asset-market-card-face wf-market-card-face--clickable"
        role="button"
        tabIndex={0}
        aria-label={`预览片段 ${snippet.name}`}
        onClick={openPreview}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            openPreview()
          }
        }}
      >
        <div className="wf-market-card-top">
          <span className="wf-asset-market-icon" aria-hidden>{NODE_TYPES.snippet?.icon || '📦'}</span>
          <div className="wf-market-card-badges">
            <WorkflowSourceBadge kind="mine" />
            <span className="wf-market-badge wf-market-badge--snippet">流程片段</span>
            {isFavorite && <span className="wf-market-badge wf-market-badge--fav">已收藏</span>}
          </div>
        </div>

        <div className="wf-market-card-body">
          <h4 className="wf-market-card-title">{snippet.name || '未命名片段'}</h4>
          <p className="wf-market-card-sub">{SNIPPET_LAYER.label || '策划层'} · 折叠插入</p>
          <p className="wf-market-card-excerpt">
            {excerpt
              ? `${excerpt.slice(0, 96)}${excerpt.length > 96 ? '…' : ''}`
              : '暂无描述'}
          </p>
          <p className="wf-market-card-excerpt-meta">{describeSnippetAgents(snippet, 3)}</p>
        </div>

        <div className="wf-market-card-metrics wf-market-card-metrics--params">
          <span><em>Agent</em>{stats.nodeCount}</span>
          <span><em>连线</em>{stats.edgeCount}</span>
          <span><em>步数</em>{stats.stepCount}</span>
        </div>
      </div>

      <footer className="wf-market-card-foot" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className={`wf-btn-ghost wf-btn-ghost--sm ${previewActive ? 'is-active' : ''}`}
          onClick={openPreview}
        >
          查看
        </button>
        <button type="button" className="wf-btn-ghost wf-btn-ghost--sm" onClick={() => onEdit?.(snippet)}>
          编辑
        </button>
        <button type="button" className="wf-btn-ghost wf-btn-ghost--sm wf-btn-ghost--danger" onClick={() => onDelete?.(snippet)}>
          删除
        </button>
      </footer>
    </article>
  )
}
