/** 工作流 / 资产本地活动记录（最近使用、运行历史、使用次数） */

import { persistWorkflowWorkspaceSection } from './workflowWorkspaceSync'

const STORAGE_KEY = 'winknovel:wfActivity:v1'
const PENDING_ASSET_KEY = 'winknovel:pendingAsset:v1'
const PENDING_SNIPPET_KEY = 'winknovel:pendingSnippet:v1'
const SNIPPET_RECENT_KEY = 'winknovel:snippetRecent:v1'

const MAX_RUNS = 40
const MAX_RECENT = 24

export const FEATURED_PRESET_IDS = [
  'preset_standard',
  'preset_human_final',
  'preset_deai_rate',
  'preset_style_transfer',
  'preset_screenplay_adaptation',
  'preset_audio_drama_adaptation',
  'preset_ensemble_conflict',
]
export const RECOMMENDED_ASSET_IDS = [
  'official_quality_review',
  'official_revision_final',
  'official_chapter_draft',
]

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const data = raw ? JSON.parse(raw) : null
    if (!data || typeof data !== 'object') {
      return { recent: [], runs: [], usage: {}, assetRecent: [], assetUsage: {}, nodeTypeRecent: [] }
    }
    return {
      recent: Array.isArray(data.recent) ? data.recent : [],
      runs: Array.isArray(data.runs) ? data.runs : [],
      usage: data.usage && typeof data.usage === 'object' ? data.usage : {},
      assetRecent: Array.isArray(data.assetRecent) ? data.assetRecent : [],
      assetUsage: data.assetUsage && typeof data.assetUsage === 'object' ? data.assetUsage : {},
      nodeTypeRecent: Array.isArray(data.nodeTypeRecent) ? data.nodeTypeRecent : [],
    }
  } catch {
    return { recent: [], runs: [], usage: {}, assetRecent: [], assetUsage: {}, nodeTypeRecent: [] }
  }
}

function save(data) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
    const snippetRecent = (() => {
      try {
        const raw = localStorage.getItem(SNIPPET_RECENT_KEY)
        return raw ? JSON.parse(raw) : []
      } catch {
        return []
      }
    })()
    persistWorkflowWorkspaceSection('activity', { ...data, snippetRecent }).catch(() => {})
  } catch {
    // workspace 同步模块会统一提示保存错误
  }
}

export function recordWorkflowOpen(workflowId) {
  if (!workflowId) return
  const data = load()
  const now = new Date().toISOString()
  data.recent = [
    { id: workflowId, at: now },
    ...data.recent.filter((r) => r.id !== workflowId),
  ].slice(0, MAX_RECENT)
  data.usage[workflowId] = (data.usage[workflowId] || 0) + 1
  save(data)
}

export function recordWorkflowRun({ workflowId, workflowName, status = 'done', durationMs = 0 }) {
  if (!workflowId) return
  const data = load()
  const now = new Date().toISOString()
  data.runs = [
    {
      id: `run_${Date.now()}`,
      workflowId,
      workflowName: workflowName || workflowId,
      status,
      durationMs: Math.max(0, Number(durationMs) || 0),
      at: now,
    },
    ...data.runs,
  ].slice(0, MAX_RUNS)
  save(data)
}

export function getWorkflowActivity(workflowId) {
  const data = load()
  const runs = data.runs.filter((r) => r.workflowId === workflowId)
  const durations = runs.filter((r) => r.durationMs > 0).map((r) => r.durationMs)
  const avgDurationMs = durations.length
    ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
    : 0
  const lastRun = runs[0]
  const recentEntry = data.recent.find((r) => r.id === workflowId)
  return {
    usageCount: data.usage[workflowId] || 0,
    lastRunAt: lastRun?.at || '',
    lastOpenedAt: recentEntry?.at || '',
    avgDurationMs,
    runCount: runs.length,
  }
}

export function getRecentWorkflowIds(limit = 8) {
  return load().recent.slice(0, limit).map((r) => r.id)
}

export function getRunHistory(limit = 12) {
  return load().runs.slice(0, limit)
}

export function recordAssetUse(assetId, nodeType) {
  if (!assetId) return
  const data = load()
  const now = new Date().toISOString()
  data.assetRecent = [
    { id: assetId, at: now },
    ...data.assetRecent.filter((r) => r.id !== assetId),
  ].slice(0, MAX_RECENT)
  data.assetUsage[assetId] = (data.assetUsage[assetId] || 0) + 1
  save(data)
  if (nodeType) recordNodeTypeUse(nodeType)
}

export function recordNodeTypeUse(nodeType) {
  if (!nodeType) return
  const data = load()
  const now = new Date().toISOString()
  data.nodeTypeRecent = [
    { id: nodeType, at: now },
    ...data.nodeTypeRecent.filter((r) => r.id !== nodeType),
  ].slice(0, MAX_RECENT)
  save(data)
}

export function getRecentNodeTypes(limit = 8) {
  return load().nodeTypeRecent.slice(0, limit).map((r) => r.id)
}

export function getRecentAssetIds(limit = 8) {
  return load().assetRecent.slice(0, limit).map((r) => r.id)
}

export function getAssetUsageCount(assetId) {
  return load().assetUsage[assetId] || 0
}

export function isRecentlyUsedAsset(assetId, withinMs = 1000 * 60 * 60 * 24) {
  const entry = load().assetRecent.find((r) => r.id === assetId)
  if (!entry?.at) return false
  return Date.now() - new Date(entry.at).getTime() < withinMs
}

export function stashPendingAsset(asset) {
  if (!asset) return
  try {
    sessionStorage.setItem(PENDING_ASSET_KEY, JSON.stringify({
      id: asset.id,
      name: asset.name,
      nodeType: asset.nodeType,
      rootGroup: asset.rootGroup,
      config: asset.config || {},
      at: Date.now(),
    }))
  } catch {
    // ignore
  }
}

export function peekPendingAsset() {
  try {
    const raw = sessionStorage.getItem(PENDING_ASSET_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export function clearPendingAsset() {
  try {
    sessionStorage.removeItem(PENDING_ASSET_KEY)
  } catch {
    // ignore
  }
}

export function stashPendingSnippet(snippet) {
  if (!snippet?.id) return
  try {
    sessionStorage.setItem(PENDING_SNIPPET_KEY, JSON.stringify({
      id: snippet.id,
      name: snippet.name,
      at: Date.now(),
    }))
  } catch {
    // ignore
  }
}

export function peekPendingSnippet() {
  try {
    const raw = sessionStorage.getItem(PENDING_SNIPPET_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export function clearPendingSnippet() {
  try {
    sessionStorage.removeItem(PENDING_SNIPPET_KEY)
  } catch {
    // ignore
  }
}

export function recordSnippetUse(snippetId) {
  if (!snippetId) return
  try {
    const raw = localStorage.getItem(SNIPPET_RECENT_KEY)
    const list = raw ? JSON.parse(raw) : []
    const now = new Date().toISOString()
    const next = [
      { id: snippetId, at: now },
      ...list.filter((r) => r.id !== snippetId),
    ].slice(0, MAX_RECENT)
    localStorage.setItem(SNIPPET_RECENT_KEY, JSON.stringify(next))
    const data = load()
    persistWorkflowWorkspaceSection('activity', { ...data, snippetRecent: next }).catch(() => {})
  } catch {
    // workspace 同步模块会统一提示保存错误
  }
}

export function getRecentSnippetIds(limit = 8) {
  try {
    const raw = localStorage.getItem(SNIPPET_RECENT_KEY)
    const list = raw ? JSON.parse(raw) : []
    return list.slice(0, limit).map((r) => r.id)
  } catch {
    return []
  }
}

export function formatDuration(ms) {
  const n = Number(ms) || 0
  if (n <= 0) return '—'
  if (n < 1000) return `${n}ms`
  const sec = Math.round(n / 1000)
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return rem ? `${min}m ${rem}s` : `${min}m`
}

export function formatRelativeTime(iso) {
  if (!iso) return '—'
  try {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return '—'
    const diff = Date.now() - d.getTime()
    if (diff < 60000) return '刚刚'
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
    if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
    if (diff < 604800000) return `${Math.floor(diff / 86400000)} 天前`
    return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return '—'
  }
}
