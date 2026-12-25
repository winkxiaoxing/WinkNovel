import { useMemo } from 'react'
import { formatDuration, formatRelativeTime, getWorkflowActivity } from './workflowActivityStore'
import WorkflowSourceBadge from './WorkflowSourceBadge'
import {
  getWorkflowGenreLabel,
} from './workflowFunctionMeta'

export default function WorkflowUniverseCard({
  item,
  isPreset = false,
  isFavorite = false,
  isActive = false,
  opening = false,
  duplicating = false,
  deleting = false,
  exporting = false,
  selectMode = false,
  selected = false,
  onToggleSelect,
  onOpen,
  onDuplicate,
  onExport,
  onDelete,
}) {
  const activity = useMemo(() => getWorkflowActivity(item.id), [item.id])
  const genreLabel = getWorkflowGenreLabel(item)
  const lastRun = activity.lastRunAt || activity.lastOpenedAt || item.updated_at

  const excerpt = (item.description || item.scenario || '')
    .replace(/\s+/g, ' ').trim()

  const activityHint = [
    `最近 ${formatRelativeTime(lastRun)}`,
    activity.runCount > 0 ? `运行 ${activity.runCount} 次` : null,
    activity.avgDurationMs > 0 ? `均时 ${formatDuration(activity.avgDurationMs)}` : null,
  ].filter(Boolean).join(' · ')

  const handleOpen = () => {
    if (selectMode && !isPreset) {
      onToggleSelect?.(item.id)
      return
    }
    onOpen?.(item)
  }

  return (
    <article
      className={`wf-asset-market-card wf-asset-market-card--static wf-market-card--workflow ${isPreset ? 'is-preset' : ''} ${isFavorite ? 'is-fav' : ''} ${isActive ? 'is-active' : ''} ${selectMode ? 'is-select-mode' : ''} ${selected ? 'is-selected' : ''}`}
      style={{ '--wf-asset-accent': 'var(--wf-accent)' }}
    >
      <div
        className="wf-asset-market-card-face wf-market-card-face--clickable"
        role="button"
        tabIndex={0}
        aria-label={selectMode && !isPreset
          ? `${selected ? '取消选择' : '选择'}工作流 ${item.name || item.id}`
          : `打开工作流 ${item.name || item.id}`}
        aria-pressed={selectMode && !isPreset ? selected : undefined}
        onClick={handleOpen}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            handleOpen()
          }
        }}
      >
        {selectMode && !isPreset ? (
          <span className={`wf-market-card-check ${selected ? 'is-on' : ''}`} aria-hidden>
            {selected ? '✓' : ''}
          </span>
        ) : null}
        <div className="wf-market-card-top">
          <span className="wf-asset-market-icon" aria-hidden>{isPreset ? '📋' : '◆'}</span>
          <div className="wf-market-card-badges">
            <WorkflowSourceBadge kind={isPreset ? 'official' : 'mine'} />
            {isFavorite && <span className="wf-market-badge wf-market-badge--fav">已收藏</span>}
          </div>
        </div>

        <div className="wf-market-card-body">
          <h4 className="wf-market-card-title">{item.name || item.id}</h4>
          <p className="wf-market-card-sub">{isPreset ? '官方模板' : '创作工作流'} · {genreLabel}</p>
          <p className="wf-market-card-excerpt">
            {excerpt
              ? `${excerpt.slice(0, 96)}${excerpt.length > 96 ? '…' : ''}`
              : (isPreset ? '内置官方工作流，复制后可编辑' : '自定义创作工作流')}
          </p>
          {activityHint && <p className="wf-market-card-excerpt-meta">{activityHint}</p>}
        </div>

        <div className="wf-market-card-metrics wf-market-card-metrics--activity">
          <span><em>最近</em>{formatRelativeTime(lastRun)}</span>
          <span><em>打开</em>{activity.usageCount || '—'}</span>
          <span><em>运行</em>{activity.runCount || '—'}</span>
          <span><em>{isPreset ? '状态' : '编辑'}</em>{isPreset ? '只读' : '可编辑'}</span>
        </div>
      </div>

      {!selectMode ? (
      <footer className="wf-market-card-foot" onClick={(e) => e.stopPropagation()}>
        {isPreset ? (
          <>
            <button
              type="button"
              className="wf-btn-raised wf-btn-raised--sm"
              disabled={duplicating || deleting}
              onClick={() => onDuplicate?.(item)}
            >
              {duplicating ? '复制中…' : '复制到我的'}
            </button>
            <button
              type="button"
              className={`wf-btn-ghost wf-btn-ghost--sm ${isActive ? 'is-active' : ''}`}
              disabled={opening || deleting}
              onClick={() => onOpen?.(item)}
            >
              {opening ? '打开中…' : '预览'}
            </button>
            {onDelete && (
              <button
                type="button"
                className="wf-btn-ghost wf-btn-ghost--sm wf-btn-ghost--danger"
                disabled={opening || duplicating || deleting}
                onClick={() => onDelete?.(item)}
              >
                {deleting ? '删除中…' : '删除'}
              </button>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              className={`wf-btn-ghost wf-btn-ghost--sm ${isActive ? 'is-active' : ''}`}
              disabled={opening || deleting || exporting}
              onClick={() => onOpen?.(item)}
            >
              {opening ? '打开中…' : '打开'}
            </button>
            {onExport && (
              <button
                type="button"
                className="wf-btn-ghost wf-btn-ghost--sm"
                disabled={opening || duplicating || deleting || exporting}
                onClick={() => onExport?.(item)}
                title="无损导出工作流 JSON"
              >
                {exporting ? '导出中…' : '导出'}
              </button>
            )}
            <button
              type="button"
              className="wf-btn-raised wf-btn-raised--sm"
              disabled={duplicating || deleting || exporting}
              onClick={() => onDuplicate?.(item)}
            >
              {duplicating ? '复制中…' : '复制'}
            </button>
            {onDelete && (
              <button
                type="button"
                className="wf-btn-ghost wf-btn-ghost--sm wf-btn-ghost--danger"
                disabled={opening || duplicating || deleting || exporting}
                onClick={() => onDelete?.(item)}
              >
                {deleting ? '删除中…' : '删除'}
              </button>
            )}
          </>
        )}
      </footer>
      ) : null}
    </article>
  )
}
