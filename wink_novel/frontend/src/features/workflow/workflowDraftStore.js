import { workflowSnapshot } from './workflowUtils'
import { persistWorkflowWorkspaceSection } from './workflowWorkspaceSync'

const DRAFT_PREFIX = 'winknovel:wfDraft:v1:'
const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000

function draftKey(workflowId) {
  return `${DRAFT_PREFIX}${String(workflowId || 'custom_blank').trim() || 'custom_blank'}`
}

function collectDrafts() {
  const drafts = {}
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index) || ''
      if (!key.startsWith(DRAFT_PREFIX)) continue
      const workflowId = key.slice(DRAFT_PREFIX.length)
      const raw = localStorage.getItem(key)
      if (workflowId && raw) drafts[workflowId] = JSON.parse(raw)
    }
  } catch {
    return drafts
  }
  return drafts
}

function persistDrafts() {
  persistWorkflowWorkspaceSection('drafts', collectDrafts()).catch(() => {})
}

export function saveWorkflowDraft(workflow) {
  const id = String(workflow?.id || '').trim()
  if (!id) return false
  try {
    localStorage.setItem(draftKey(id), JSON.stringify({
      workflowId: id,
      revision: Number(workflow?.revision || 0),
      savedAt: Date.now(),
      snapshot: workflowSnapshot(workflow),
    }))
    persistDrafts()
    return true
  } catch {
    return false
  }
}

export function loadWorkflowDraft(workflowId) {
  try {
    const raw = localStorage.getItem(draftKey(workflowId))
    if (!raw) return null
    const data = JSON.parse(raw)
    if (!data?.snapshot || !data?.savedAt) return null
    const age = Date.now() - Number(data.savedAt || 0)
    if (age < 0 || age > DRAFT_TTL_MS) {
      clearWorkflowDraft(workflowId)
      return null
    }
    return data
  } catch {
    return null
  }
}

export function clearWorkflowDraft(workflowId) {
  try {
    localStorage.removeItem(draftKey(workflowId))
    persistDrafts()
  } catch {
    // ignore
  }
}
