import { useMemo } from 'react'
import { getInjectionSchemaForNodeType } from './agentInjectionSchema'
import { readCreativePrompt } from './workflowAssetConfig'
import { inferAssetRootGroup } from './workflowAssetMeta'
import { isRecentlyUsedAsset } from './workflowActivityStore'
import { NODE_TYPES } from './nodeRegistry'
import WorkflowSourceBadge from './WorkflowSourceBadge'

function countEnabledInjections(config, nodeType) {
  if (nodeType === 'style_samples' || nodeType === 'text_input') return 1
  const schema = getInjectionSchemaForNodeType(nodeType)
  if (!schema?.fields?.length) return 0
  return schema.fields.filter((f) => config?.[`inj_enabled_${f.key}`] !== false).length
}

function formatTokenMetric(maxTokens) {
  const n = Number(maxTokens) || 4000
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return String(n)
}

export default function WorkflowAssetCard({
  asset,
  isOfficial = false,
  isFavorite = false,
  isRecommended = false,
  previewActive = false,
  onPreview,
  onEdit,
  onLockedAction,
  onDelete,
}) {
  const root = inferAssetRootGroup(asset)
  const nodeType = asset.nodeType || root.nodeType
  const nodeMeta = NODE_TYPES[nodeType] || {}
  const config = useMemo(() => asset.config || {}, [asset.config])
  const creative = readCreativePrompt(config)
  const temperature = config.temperature ?? 0.7
  const maxTokens = config.max_tokens ?? 4000
  const promptLen = creative.length
  const inputCount = countEnabledInjections(config, nodeType)
  const outputCount = nodeMeta.outputs?.length || 0
  const inUse = isRecentlyUsedAsset(asset.id)

  const injectionLabels = useMemo(() => {
    const schema = getInjectionSchemaForNodeType(nodeType)
    if (!schema?.fields) return []
    return schema.fields
      .filter((f) => config[`inj_enabled_${f.key}`] !== false)
      .slice(0, 3)
      .map((f) => f.label)
  }, [nodeType, config])

  const openPreview = () => onPreview?.(asset)

  const handleEditClick = () => {
    if (isOfficial) {
      onLockedAction?.('官方资产不可编辑，请先复制后再编辑')
      return
    }
    onEdit?.(asset)
  }

  const excerpt = creative
    ? creative.replace(/\s+/g, ' ').trim()
    : (asset.description || '').replace(/\s+/g, ' ').trim()

  const ioHint = [
    inputCount > 0 ? `输入 ${inputCount}` : null,
    outputCount > 0 ? `输出 ${outputCount}` : null,
    injectionLabels.length ? injectionLabels.slice(0, 2).join(' · ') : null,
  ].filter(Boolean).join(' · ')

  return (
    <article
      className={`wf-asset-market-card wf-asset-market-card--static wf-market-card--asset ${isOfficial ? 'is-official' : ''} ${isFavorite ? 'is-fav' : ''} ${inUse ? 'is-in-use' : ''} ${previewActive ? 'is-active' : ''}`}
      style={{ '--wf-asset-accent': root.color || 'var(--wf-accent)' }}
    >
      <div
        className="wf-asset-market-card-face wf-market-card-face--clickable"
        role="button"
        tabIndex={0}
        aria-label={`预览资产 ${asset.name}`}
        onClick={openPreview}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            openPreview()
          }
        }}
      >
        <div className="wf-market-card-top">
          <span className="wf-asset-market-icon" aria-hidden>{root.icon}</span>
          <div className="wf-market-card-badges">
            <WorkflowSourceBadge kind={isOfficial ? 'official' : 'mine'} />
            {isRecommended && <span className="wf-market-badge wf-market-badge--rec">推荐</span>}
            {isFavorite && <span className="wf-market-badge wf-market-badge--fav">已收藏</span>}
            {inUse && <span className="wf-market-badge wf-market-badge--live">正在使用</span>}
          </div>
        </div>

        <div className="wf-market-card-body">
          <h4 className="wf-market-card-title">{asset.name}</h4>
          <p className="wf-market-card-sub">{root.label} · {root.agentKey}</p>
          <p className="wf-market-card-excerpt">
            {excerpt
              ? `${excerpt.slice(0, 96)}${excerpt.length > 96 ? '…' : ''}`
              : '暂无创作指令或描述'}
          </p>
          {ioHint && <p className="wf-market-card-excerpt-meta">{ioHint}</p>}
        </div>

        <div className="wf-market-card-metrics wf-market-card-metrics--params">
          <span><em>温度</em>{temperature}</span>
          <span><em>Token</em>{formatTokenMetric(maxTokens)}</span>
          <span><em>指令</em>{promptLen || '—'}</span>
          <span><em>输入</em>{inputCount}</span>
        </div>

        {/* {(genreLabel && genreLabel !== '通用') && (
          <div className="wf-market-card-tags">
            <span className="wf-market-tag">{genreLabel}</span>
          </div>
        )}

        {usageCount > 0 && (
          <div className="wf-market-card-footnote">已使用 {usageCount} 次</div>
        )} */}
      </div>

      <footer className="wf-market-card-foot" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className={`wf-btn-ghost wf-btn-ghost--sm ${previewActive ? 'is-active' : ''}`}
          onClick={openPreview}
        >
          查看
        </button>
        <button
          type="button"
          className={`wf-btn-ghost wf-btn-ghost--sm ${isOfficial ? 'is-locked' : ''}`}
          aria-disabled={isOfficial}
          title={isOfficial ? '官方资产不可编辑，请先复制' : undefined}
          onClick={handleEditClick}
        >
          编辑
        </button>
        <button
          type="button"
          className="wf-btn-ghost wf-btn-ghost--sm wf-btn-ghost--danger"
          onClick={() => onDelete?.(asset)}
        >
          删除
        </button>
      </footer>
    </article>
  )
}
