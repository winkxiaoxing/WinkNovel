/** 创作资产用户文件夹（仅 UI 组织，不改变 Agent 契约） */

import { persistWorkflowWorkspaceSection } from './workflowWorkspaceSync'

const STORAGE_KEY = 'winknovel:assetFolders:v1'

const DEFAULT_FOLDERS = [
  { id: 'folder_default', name: '未分类', color: '#64748b', system: true },
]

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const data = raw ? JSON.parse(raw) : null
    if (!data || typeof data !== 'object') {
      return { folders: [...DEFAULT_FOLDERS], assignments: {} }
    }
    const folders = Array.isArray(data.folders) && data.folders.length
      ? data.folders
      : [...DEFAULT_FOLDERS]
    const hasDefault = folders.some((f) => f.id === 'folder_default')
    if (!hasDefault) folders.unshift(...DEFAULT_FOLDERS)
    return {
      folders,
      assignments: data.assignments && typeof data.assignments === 'object' ? data.assignments : {},
    }
  } catch {
    return { folders: [...DEFAULT_FOLDERS], assignments: {} }
  }
}

function save(data) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
    persistWorkflowWorkspaceSection('asset_folders', data).catch(() => {})
  } catch {
    // workspace 同步模块会统一提示保存错误
  }
}

export function getAssetFolders() {
  return load()
}

export function createAssetFolder(name, color = '#8b5cf6') {
  const data = load()
  const id = `folder_${Date.now().toString(36)}`
  data.folders.push({ id, name: String(name || '新文件夹').trim() || '新文件夹', color })
  save(data)
  return id
}

export function renameAssetFolder(folderId, name) {
  const data = load()
  const f = data.folders.find((x) => x.id === folderId)
  if (f && !f.system) f.name = String(name || f.name).trim() || f.name
  save(data)
}

export function deleteAssetFolder(folderId) {
  if (folderId === 'folder_default') return
  const data = load()
  data.folders = data.folders.filter((f) => f.id !== folderId || f.system)
  for (const [assetId, fid] of Object.entries(data.assignments)) {
    if (fid === folderId) delete data.assignments[assetId]
  }
  save(data)
}

export function assignAssetToFolder(assetId, folderId) {
  const data = load()
  if (!folderId || folderId === 'folder_default') delete data.assignments[assetId]
  else data.assignments[assetId] = folderId
  save(data)
}

export function getAssetFolderId(assetId) {
  return load().assignments[assetId] || ''
}

export function cloneAssetFolderFromRootGroup(rootGroupId, name) {
  const id = createAssetFolder(name || '克隆套件')
  return { folderId: id, rootGroupId, note: '组织用文件夹，资产仍需选择系统根分组' }
}
