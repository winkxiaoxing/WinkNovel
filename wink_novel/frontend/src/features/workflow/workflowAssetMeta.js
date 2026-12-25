/** 创作资产：题材标签、官方资产缓存（内容来自后端 config/workflow_assets） */

import { listOfficialWorkflowAssets, getOfficialWorkflowAsset } from '../../api'
import { getAssetRootGroup } from './workflowAssetRootGroups'

export {
  ASSET_CATEGORY_TABS,
  ASSET_ROOT_GROUPS,
  ASSET_CREATE_ROOT_OPTIONS,
  getAssetRootGroup,
  inferAssetRootGroup,
  assetRootFromLibrarySection,
} from './workflowAssetRootGroups'

export const ASSET_GENRES = [
  { id: 'all', label: '全部题材' },
  { id: 'general', label: '通用' },
  { id: 'xuanhuan', label: '玄幻' },
  { id: 'urban', label: '都市' },
  { id: 'suspense', label: '悬疑' },
  { id: 'romance', label: '言情' },
]

/** @deprecated 使用 ASSET_ROOT_GROUPS */
export const ASSET_FUNCTIONS = [
  { id: 'all', label: '全部功能' },
  { id: 'write', label: '正文写作' },
  { id: 'plan', label: '剧情规划' },
  { id: 'state_summary', label: '状态总结' },
  { id: 'logic', label: '逻辑检验' },
  { id: 'state', label: '状态更新' },
  { id: 'refine', label: '润色' },
]

/** @deprecated 使用 ASSET_CATEGORY_TABS */
export const ASSET_CATEGORIES = [
  { id: 'all', label: '全部', icon: '✦', color: 'var(--accent)' },
  { id: 'world', label: '世界观', icon: '🌍', color: '#f59e0b' },
  { id: 'character', label: '人物', icon: '👤', color: '#f43f5e' },
  { id: 'prompt', label: 'Prompt', icon: '💬', color: '#8b5cf6' },
  { id: 'style', label: '文风', icon: '✍', color: '#14b8a6' },
  { id: 'knowledge', label: '知识库', icon: '📚', color: '#3b82f6' },
]

/** @type {Array<Record<string, any>>} */
let _officialAssetsCache = []

function normalizeOfficialAsset(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = String(raw.id || '').trim()
  if (!id) return null
  const rootGroup = String(raw.rootGroup || '').trim() || 'transform'
  const group = getAssetRootGroup(rootGroup)
  return {
    id,
    name: String(raw.name || id).trim() || id,
    description: String(raw.description || ''),
    genre: String(raw.genre || 'general').trim() || 'general',
    rootGroup: group?.id || rootGroup,
    nodeType: String(raw.nodeType || group?.nodeType || 'transform_agent'),
    folderId: '',
    config: { ...(raw.config || {}) },
    favorite: false,
    schema_version: Number(raw.schema_version) || 1,
    revision: Number(raw.revision) || 1,
    source: 'official',
    isOfficial: true,
    catalog_visible: raw.catalog_visible !== false,
    featured: !!raw.featured,
    created_at: String(raw.created_at || ''),
    updated_at: String(raw.updated_at || ''),
  }
}

/** 同步读取已缓存的官方资产（调用方应先 await fetchOfficialAssets） */
export function listOfficialAssets() {
  return _officialAssetsCache.map((a) => ({ ...a, config: { ...(a.config || {}) } }))
}

export function getPresetsForRootGroup(rootGroupId) {
  return listOfficialAssets().filter((p) => p.rootGroup === rootGroupId)
}

/** 将官方资产转为可编辑草稿（复制为我的资产时用） */
export function presetToAssetDraft(preset) {
  const group = getAssetRootGroup(preset.rootGroup)
  return {
    rootGroup: group?.id || preset.rootGroup || 'transform',
    nodeType: preset.nodeType || group?.nodeType || 'transform_agent',
    name: preset.name,
    description: preset.description,
    genre: preset.genre || 'general',
    config: { ...(preset.config || {}) },
  }
}

/** 从后端刷新官方资产缓存 */
export async function fetchOfficialAssets({ all = false } = {}) {
  const res = await listOfficialWorkflowAssets(all)
  const list = Array.isArray(res?.data?.assets) ? res.data.assets : []
  _officialAssetsCache = list.map(normalizeOfficialAsset).filter(Boolean)
  return listOfficialAssets()
}

/** 按 id 取官方资产：优先缓存，未命中再请求单条 */
export async function resolveOfficialAsset(assetId) {
  const aid = String(assetId || '').trim()
  if (!aid) return null
  const cached = _officialAssetsCache.find((a) => a.id === aid)
  if (cached) {
    return { ...cached, config: { ...(cached.config || {}) } }
  }
  try {
    const res = await getOfficialWorkflowAsset(aid)
    const normalized = normalizeOfficialAsset(res?.data)
    if (normalized) {
      const idx = _officialAssetsCache.findIndex((a) => a.id === aid)
      if (idx >= 0) _officialAssetsCache[idx] = normalized
      else _officialAssetsCache.push(normalized)
    }
    return normalized
  } catch {
    return null
  }
}
