import { NODE_TYPES } from './nodeRegistry'
import { PaletteIcon } from './paletteIcons'
import WorkflowSourceBadge from './WorkflowSourceBadge'

const KIND_LABEL = {
  builtin: '流程节点',
  asset: 'Agent 预设',
  snippet: '流程片段',
  template: '工作流',
}

export default function WorkflowLibraryItemCard({
  item,
  previewActive = false,
  onSelect,
  onEdit,
  onDelete,
  onLockedAction,
  deleting = false,
}) {
  if (!item) return null

  const kind = item.kind || 'builtin'
  const isOfficial = !!item.isOfficial
  const nodeMeta = item.nodeType ? NODE_TYPES[item.nodeType] : null
  const excerpt = (item.description || nodeMeta?.description || '').replace(/\s+/g, ' ').trim()

  const handleOpen = () => onSelect?.(item)
  const editLocked = isOfficial || kind === 'builtin'

  const handleEditClick = () => {
    if (editLocked) {
      onLockedAction?.('官方组件不可编辑')
      return
    }
    onEdit?.(item)
  }

  return (
    <article
      className={`wf-asset-market-card wf-asset-market-card--static wf-market-card--library-item wf-market-card--${kind} ${isOfficial ? 'is-official' : ''} ${previewActive ? 'is-active' : ''}`}
      style={{ '--wf-asset-accent': item.layerColor || 'var(--wf-accent)' }}
    >
      <div
        className="wf-asset-market-card-face wf-market-card-face--clickable"
        role="button"
        tabIndex={0}
        aria-label={`查看 ${item.label}`}
        onClick={handleOpen}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            handleOpen()
          }
        }}
      >
        <div className="wf-market-card-top">
          <span className="wf-asset-market-icon wf-library-item-icon" aria-hidden>
            <PaletteIcon item={item} size={20} />
          </span>
          <div className="wf-market-card-badges">
            <span className="wf-market-badge">{KIND_LABEL[kind] || kind}</span>
            {isOfficial && <WorkflowSourceBadge kind="official" />}
            {item.isFavorite && <span className="wf-market-badge wf-market-badge--fav">已收藏</span>}
          </div>
        </div>
        <div className="wf-market-card-body">
          <h4 className="wf-market-card-title">{item.label}</h4>
          <p className="wf-market-card-sub">{item.subgroupLabel || item.agent || nodeMeta?.agent || '—'}</p>
          <p className="wf-market-card-excerpt">
            {excerpt ? `${excerpt.slice(0, 96)}${excerpt.length > 96 ? '…' : ''}` : '暂无描述'}
          </p>
        </div>
      </div>
      <footer className="wf-market-card-foot" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className={`wf-btn-ghost wf-btn-ghost--sm ${previewActive ? 'is-active' : ''}`}
          onClick={handleOpen}
        >
          查看
        </button>
        <button
          type="button"
          className={`wf-btn-ghost wf-btn-ghost--sm ${editLocked ? 'is-locked' : ''}`}
          aria-disabled={editLocked}
          title={editLocked ? '官方组件不可编辑' : undefined}
          onClick={handleEditClick}
        >
          编辑
        </button>
        <button
          type="button"
          className="wf-btn-ghost wf-btn-ghost--sm wf-btn-ghost--danger"
          disabled={deleting || !onDelete}
          onClick={() => onDelete?.(item)}
        >
          {deleting ? '处理中…' : '删除'}
        </button>
      </footer>
    </article>
  )
}
