import { IconCheck, IconDownload } from './WorkflowIcons'
import WorkflowSourceBadge from './WorkflowSourceBadge'

export function pseudoInstallCount(id) {
  let h = 0
  const s = String(id || '')
  for (let i = 0; i < s.length; i += 1) h = ((h << 5) - h) + s.charCodeAt(i)
  return (12000 + Math.abs(h) % 35000).toLocaleString()
}

export function starRating(item, stats) {
  const avg = Number(stats?.rating_avg)
  if (avg >= 4.5) return '★★★★★'
  if (avg >= 3.5) return '★★★★☆'
  if (avg >= 2.5) return '★★★☆☆'
  if (item.featured) return '★★★★★'
  return String(item.id || '').length % 2 === 0 ? '★★★★☆' : '★★★★★'
}

export function formatInstallCount(stats, id) {
  const n = Number(stats?.install_count)
  if (Number.isFinite(n) && n > 0) return n.toLocaleString()
  return pseudoInstallCount(id)
}

export default function WorkflowTemplateCard({
  item,
  onDownload,
  onPreview,
  onDelete,
  previewActive = false,
  downloaded = false,
  justDownloaded = false,
  downloading = false,
  deleting = false,
  stats = null,
}) {
  const functionLabels = item._functionLabels || []
  const installs = formatInstallCount(stats, item.id)
  const stars = starRating(item, stats)
  const nodeCount = item.node_count ?? 0

  const openPreview = () => onPreview?.(item)

  return (
    <article
      className={`wf-asset-market-card wf-asset-market-card--static wf-market-card--template ${item.featured ? 'is-featured' : ''} ${previewActive ? 'is-active' : ''} ${justDownloaded ? 'is-just-downloaded' : ''} ${downloaded ? 'is-downloaded' : ''}`}
      style={{ '--wf-asset-accent': 'var(--wf-accent)' }}
    >
      <div
        className="wf-asset-market-card-face wf-market-card-face--clickable"
        role="button"
        tabIndex={0}
        aria-label={`预览模板 ${item.name}`}
        onClick={openPreview}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            openPreview()
          }
        }}
      >
        <div className="wf-market-card-top">
          <span className="wf-asset-market-icon" aria-hidden>{item.icon || '📋'}</span>
          <div className="wf-market-card-badges">
            <WorkflowSourceBadge kind="official" />
            {item.featured && <span className="wf-market-badge wf-market-badge--rec">推荐</span>}
            {downloaded && <span className="wf-market-badge wf-market-badge--live">已下载</span>}
          </div>
        </div>

        <div className="wf-market-card-body">
          <h4 className="wf-market-card-title">{item.name}</h4>
          <p className="wf-market-card-sub">
            工作流模板 · {item._genreLabel || '通用'}
          </p>
          <p className="wf-market-card-desc">{item.scenario || item.description || '官方创作工作流模板'}</p>
        </div>

        <div className="wf-market-card-metrics wf-market-card-metrics--social">
          <span><em>使用</em>{installs}</span>
          <span><em>节点</em>{nodeCount}</span>
          <span><em>评分</em><i className="wf-market-card-stars">{stars}</i></span>
          <span><em>状态</em>{downloaded ? '已下载' : '未下载'}</span>
        </div>

        {functionLabels.length > 0 && (
          <div className="wf-market-card-tags">
            {functionLabels.slice(0, 3).map((t) => (
              <span key={t} className="wf-market-tag">{t}</span>
            ))}
          </div>
        )}
      </div>

      <footer className="wf-market-card-foot" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className={`wf-btn-ghost wf-btn-ghost--sm ${previewActive ? 'is-active' : ''}`}
          onClick={openPreview}
        >
          预览
        </button>
        <button
          type="button"
          className={`wf-btn-download wf-btn-raised--sm ${downloaded ? 'is-downloaded' : ''}`}
          disabled={downloading || deleting}
          onClick={() => onDownload?.(item)}
        >
          {downloading ? (
            '下载中…'
          ) : downloaded ? (
            <>
              <IconCheck size={13} />
              已下载
            </>
          ) : (
            <>
              <IconDownload size={13} />
              下载
            </>
          )}
        </button>
        {onDelete && (
          <button
            type="button"
            className="wf-btn-ghost wf-btn-ghost--sm wf-btn-ghost--danger"
            disabled={downloading || deleting}
            onClick={() => onDelete?.(item)}
          >
            {deleting ? '删除中…' : '删除'}
          </button>
        )}
      </footer>
    </article>
  )
}
