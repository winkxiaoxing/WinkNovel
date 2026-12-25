import {
  createWorkflowAsset,
  deleteWorkflowAssetApi,
  importLocalWorkflowAssets,
  listWorkflowAssets,
  updateWorkflowAsset,
} from '../../api'
import { buildAssetSavePayload, normalizeWorkflowAsset } from './workflowAssetConfig'
import { getAssetFolders } from './assetFoldersStore'

const STORAGE_KEY = 'winknovel:workflowAssets:v1'

function readLocalStore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const data = raw ? JSON.parse(raw) : null
    return Array.isArray(data?.assets) ? data.assets : []
  } catch {
    return []
  }
}

function clearLocalStore() {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // ignore
  }
}

export async function fetchWorkflowAssets() {
  const res = await listWorkflowAssets()
  const list = res.data?.assets || []
  const { assignments } = getAssetFolders()
  return list.map((a) => normalizeWorkflowAsset({
    ...a,
    folderId: a.folderId || assignments[a.id] || '',
  })).filter(Boolean)
}

export async function migrateLocalAssetsIfNeeded() {
  const local = readLocalStore().map((a) => buildAssetSavePayload(a))
  if (!local.length) {
    return { imported: 0, skipped: 0 }
  }
  const res = await importLocalWorkflowAssets(local)
  // 只有服务端成功返回后才清理旧业务数据；迁移幂等由 workspace 对象 id 负责，
  // 不再使用与 workspace 无关的浏览器布尔标记。
  clearLocalStore()
  return res.data || { imported: 0, skipped: 0 }
}

export async function saveWorkflowAsset(asset) {
  const payload = buildAssetSavePayload(asset)
  if (payload.id) {
    const res = await updateWorkflowAsset(payload.id, payload)
    return normalizeWorkflowAsset(res.data)
  }
  const res = await createWorkflowAsset(payload)
  return normalizeWorkflowAsset(res.data)
}

export async function deleteWorkflowAsset(id) {
  await deleteWorkflowAssetApi(id)
}

export async function toggleWorkflowAssetFavorite(asset) {
  return saveWorkflowAsset({ ...asset, favorite: !asset.favorite })
}

export function hasLocalAssetsToMigrate() {
  return readLocalStore().length > 0
}

/** @deprecated sync read — use fetchWorkflowAssets */
export function listWorkflowAssetsSync() {
  return readLocalStore()
}
