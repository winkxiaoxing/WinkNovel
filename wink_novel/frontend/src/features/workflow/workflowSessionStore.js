/** 创作中心 / 工作流工作室 — 浏览器会话恢复（含 TTL） */

const STORAGE_KEY = 'winknovel:wfSession:v1'
/** 7 天后过期，视为「未打开过」 */
export const WORKFLOW_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000

export function saveWorkflowSession({ nav = 'workbench', workflowId = '', snippetEditId = '' } = {}) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      nav: nav || 'workbench',
      workflowId: String(workflowId || '').trim(),
      snippetEditId: String(snippetEditId || '').trim(),
      openedAt: new Date().toISOString(),
    }))
  } catch {
    // ignore quota / private mode
  }
}

export function loadWorkflowSession() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw)
    if (!data || typeof data !== 'object' || !data.openedAt) return null
    const openedAt = new Date(data.openedAt)
    if (Number.isNaN(openedAt.getTime())) {
      localStorage.removeItem(STORAGE_KEY)
      return null
    }
    const age = Date.now() - openedAt.getTime()
    if (age < 0 || age > WORKFLOW_SESSION_TTL_MS) {
      localStorage.removeItem(STORAGE_KEY)
      return null
    }
    return {
      nav: data.nav || 'workbench',
      workflowId: String(data.workflowId || '').trim(),
      snippetEditId: String(data.snippetEditId || '').trim(),
      openedAt: data.openedAt,
    }
  } catch {
    return null
  }
}

export function clearWorkflowSession() {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // ignore
  }
}
