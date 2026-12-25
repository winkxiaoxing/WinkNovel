export function buildCatalogMaps(gatewayInfo) {
  const options = Array.isArray(gatewayInfo?.options) ? gatewayInfo.options : []
  const groups = Array.isArray(gatewayInfo?.groups) ? gatewayInfo.groups : []
  const groupLabelById = Object.fromEntries(groups.map((g) => [g.id, g.label || g.id]))
  const enriched = options.map((o) => ({
    ...o,
    _groupLabel: groupLabelById[o.group] || o.group || '',
  }))
  const byId = Object.fromEntries(enriched.map((o) => [o.id, o]))
  const allIds = enriched.map((o) => o.id).filter(Boolean)
  const ids = enriched
    .filter((o) => o.status !== 'maintenance')
    .map((o) => o.id)
    .filter(Boolean)
  return { options: enriched, byId, ids, allIds, groups, groupLabelById }
}

export function formatCatalogOptionSummary(option) {
  if (!option) return '模型不可用'
  const label = option.label || option.model
  return label === option.model ? label : [label, option.model].filter(Boolean).join(' · ')
}
