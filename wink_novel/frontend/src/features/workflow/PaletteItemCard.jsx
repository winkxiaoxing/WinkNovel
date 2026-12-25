import { useRef } from 'react'
import { PaletteIcon } from './paletteIcons'

function highlightLabel(text, query) {
  const q = String(query || '').trim()
  if (!q) return text
  const str = String(text || '')
  const idx = str.toLowerCase().indexOf(q.toLowerCase())
  if (idx < 0) return text
  return (
    <>
      {str.slice(0, idx)}
      <mark className="wf-search-hit">{str.slice(idx, idx + q.length)}</mark>
      {str.slice(idx + q.length)}
    </>
  )
}

export default function PaletteItemCard({
  item,
  query = '',
  isSelected = false,
  onDragStart,
  onItemSelect,
}) {
  const draggedRef = useRef(false)

  const handleDragStart = (e) => {
    draggedRef.current = true
    e.stopPropagation()
    if (item.kind === 'snippet') {
      e.dataTransfer.setData('application/workflow-snippet', item.snippet.id)
    } else if (item.kind === 'template') {
      e.dataTransfer.setData('application/workflow-template', item.template.id)
      e.dataTransfer.setData('application/workflow-template-official', item.isOfficial ? '1' : '0')
    } else {
      const type = item.nodeType || item.id
      e.dataTransfer.setData('application/workflow-node', type)
      e.dataTransfer.setData('application/reactflow', type)
      if (item.asset) {
        e.dataTransfer.setData('application/workflow-asset', item.asset.id)
      }
    }
    e.dataTransfer.effectAllowed = 'move'
    onDragStart?.(e, item)
  }

  const handleDragEnd = () => {
    requestAnimationFrame(() => { draggedRef.current = false })
  }

  const handleClick = () => {
    if (draggedRef.current) return
    onItemSelect?.(item)
  }

  const sub = item.kind === 'template'
    ? `${item.template?.node_count ?? item.template?.nodes?.length ?? 0} 节点`
    : item.kind === 'snippet'
      ? item.description
      : (item.description || item.agent || '\u00A0')

  return (
    <div
      role="button"
      tabIndex={0}
      className={[
        'wf-palette-card',
        item.kind === 'snippet' ? 'wf-palette-card--snippet' : '',
        item.kind === 'template' ? 'wf-palette-card--workflow' : '',
        item.isOfficial ? 'is-official' : '',
        item.isFavorite ? 'is-favorite' : '',
        isSelected ? 'is-selected' : '',
        query ? 'is-filtered' : '',
      ].filter(Boolean).join(' ')}
      draggable
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          handleClick()
        }
      }}
      title={item.description || item.label}
      style={{ '--layer-color': item.layerColor || 'var(--wf-accent)' }}
    >
      <span className="wf-palette-card-accent" aria-hidden />
      {(item.isFavorite || item.isOfficial) && (
        <div className="wf-palette-card-badges">
          {item.isOfficial && <span className="wf-palette-card-badge">官方</span>}
          {item.isFavorite && <span className="wf-palette-card-badge is-fav">★</span>}
        </div>
      )}
      <div className="wf-palette-card-icon-wrap">
        <span className="wf-palette-card-icon">
          <PaletteIcon item={item} size={18} />
        </span>
      </div>
      <div className="wf-palette-card-body">
        <span className="wf-palette-card-label">{highlightLabel(item.label, query)}</span>
        <span className="wf-palette-card-sub">{sub}</span>
      </div>
    </div>
  )
}
