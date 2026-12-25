import { persistWorkflowWorkspaceSection } from './workflowWorkspaceSync'

const STORAGE_KEY = 'winknovel:wfGroups:v1'

const DEFAULT_GROUPS = [
  { id: 'default', name: '默认', color: '#8b5cf6' },
  { id: 'daily', name: '日更连载', color: '#14b8a6' },
  { id: 'premium', name: '精品打磨', color: '#f59e0b' },
]

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const data = raw ? JSON.parse(raw) : null
    if (!data || typeof data !== 'object') {
      return { groups: [...DEFAULT_GROUPS], assignments: {} }
    }
    return {
      groups: Array.isArray(data.groups) && data.groups.length ? data.groups : [...DEFAULT_GROUPS],
      assignments: data.assignments && typeof data.assignments === 'object' ? data.assignments : {},
    }
  } catch {
    return { groups: [...DEFAULT_GROUPS], assignments: {} }
  }
}

function save(data) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
    persistWorkflowWorkspaceSection('workflow_groups', data).catch(() => {})
  } catch {
    // workspace 同步模块会统一提示保存错误
  }
}

export function getWorkflowGroups() {
  return load()
}

export function setWorkflowGroups(data) {
  save(data)
  return data
}

export function createGroup(name, color = '#8b5cf6') {
  const data = load()
  const id = `grp_${Date.now().toString(36)}`
  data.groups.push({ id, name: name || '新分组', color })
  save(data)
  return id
}

export function renameGroup(groupId, name) {
  const data = load()
  const g = data.groups.find((x) => x.id === groupId)
  if (g) g.name = name
  save(data)
}

export function deleteGroup(groupId) {
  const data = load()
  data.groups = data.groups.filter((g) => g.id !== groupId)
  for (const [wfId, gid] of Object.entries(data.assignments)) {
    if (gid === groupId) delete data.assignments[wfId]
  }
  save(data)
}

export function assignWorkflow(workflowId, groupId) {
  const data = load()
  if (!groupId) delete data.assignments[workflowId]
  else data.assignments[workflowId] = groupId
  save(data)
}

export function getWorkflowGroupId(workflowId) {
  return load().assignments[workflowId] || ''
}

const FAV_KEY = 'favorites'

export function getWorkflowFavorites() {
  const data = load()
  return new Set(Array.isArray(data[FAV_KEY]) ? data[FAV_KEY] : [])
}

export function toggleWorkflowFavorite(workflowId) {
  const data = load()
  const favs = new Set(Array.isArray(data[FAV_KEY]) ? data[FAV_KEY] : [])
  if (favs.has(workflowId)) favs.delete(workflowId)
  else favs.add(workflowId)
  data[FAV_KEY] = [...favs]
  save(data)
  return favs.has(workflowId)
}

export function isWorkflowFavorite(workflowId) {
  return getWorkflowFavorites().has(workflowId)
}
