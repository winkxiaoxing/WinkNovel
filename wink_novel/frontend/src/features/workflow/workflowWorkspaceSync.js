import {
  bootstrapWorkflowUserData,
  saveChapterWorkflowMode,
  updateWorkflowUserDataSection,
} from '../../api'
import { formatApiErrorMessage, normalizeApiError } from './workflowApiError'

const KEYS = {
  snippets: 'winknovel:workflowSnippets:v1',
  assetFolders: 'winknovel:assetFolders:v1',
  workflowGroups: 'winknovel:wfGroups:v1',
  activity: 'winknovel:wfActivity:v1',
  snippetRecent: 'winknovel:snippetRecent:v1',
  hidden: 'winknovel:wfHiddenOfficial:v1',
  deletedTemplates: 'winknovel:wfDeletedCatalogTemplates:v1',
}
const DRAFT_PREFIX = 'winknovel:wfDraft:v1:'
const MODE_PREFIX = 'wink.chapterWriteMode.'
const STATUS_EVENT = 'winknovel:workflow-sync-status'

let bootstrapPromise = null
let sectionRevisions = {}
const sectionQueues = new Map()

function parseJson(raw, fallback) {
  try {
    const value = raw ? JSON.parse(raw) : null
    return value == null ? fallback : value
  } catch {
    return fallback
  }
}

function emitStatus(detail) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(STATUS_EVENT, { detail }))
}

function localKeys() {
  if (typeof localStorage === 'undefined') return []
  const keys = []
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (key) keys.push(key)
  }
  return keys
}

export function collectWorkflowLocalData() {
  if (typeof localStorage === 'undefined') return {}
  const snippetStore = parseJson(localStorage.getItem(KEYS.snippets), { snippets: [] })
  const activity = parseJson(localStorage.getItem(KEYS.activity), {})
  activity.snippetRecent = parseJson(localStorage.getItem(KEYS.snippetRecent), [])
  const drafts = {}
  const chapterWriteModes = {}
  for (const key of localKeys()) {
    if (key.startsWith(DRAFT_PREFIX)) {
      const workflowId = key.slice(DRAFT_PREFIX.length)
      const draft = parseJson(localStorage.getItem(key), null)
      if (workflowId && draft) drafts[workflowId] = draft
    } else if (key.startsWith(MODE_PREFIX)) {
      const novelName = key.slice(MODE_PREFIX.length)
      if (novelName) chapterWriteModes[novelName] = localStorage.getItem(key) === 'workflow' ? 'workflow' : 'traditional'
    }
  }
  return {
    snippets: Array.isArray(snippetStore?.snippets) ? snippetStore.snippets : [],
    asset_folders: parseJson(localStorage.getItem(KEYS.assetFolders), {}),
    workflow_groups: parseJson(localStorage.getItem(KEYS.workflowGroups), {}),
    activity,
    drafts,
    preferences: {
      hidden_official: parseJson(localStorage.getItem(KEYS.hidden), {}),
      deleted_catalog_templates: parseJson(localStorage.getItem(KEYS.deletedTemplates), []),
      chapter_write_modes: chapterWriteModes,
    },
  }
}

function setJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value))
}

function hydrateLocalCache(sections = {}) {
  if (typeof localStorage === 'undefined') return
  setJson(KEYS.snippets, { snippets: Array.isArray(sections.snippets) ? sections.snippets : [] })
  setJson(KEYS.assetFolders, sections.asset_folders || {})
  setJson(KEYS.workflowGroups, sections.workflow_groups || {})
  const activity = { ...(sections.activity || {}) }
  setJson(KEYS.snippetRecent, activity.snippetRecent || [])
  delete activity.snippetRecent
  delete activity.events
  setJson(KEYS.activity, activity)
  setJson(KEYS.hidden, sections.preferences?.hidden_official || {})
  setJson(KEYS.deletedTemplates, sections.preferences?.deleted_catalog_templates || [])

  const serverDrafts = sections.drafts || {}
  for (const key of localKeys().filter((item) => item.startsWith(DRAFT_PREFIX))) {
    const workflowId = key.slice(DRAFT_PREFIX.length)
    if (!Object.prototype.hasOwnProperty.call(serverDrafts, workflowId)) localStorage.removeItem(key)
  }
  Object.entries(serverDrafts).forEach(([workflowId, draft]) => setJson(`${DRAFT_PREFIX}${workflowId}`, draft))

  const serverModes = sections.preferences?.chapter_write_modes || {}
  Object.entries(serverModes).forEach(([novelName, mode]) => {
    localStorage.setItem(`${MODE_PREFIX}${novelName}`, mode === 'workflow' ? 'workflow' : 'traditional')
  })
}

async function syncNovelModes(sections = {}) {
  const modes = sections.preferences?.chapter_write_modes || {}
  const results = await Promise.allSettled(
    Object.entries(modes).map(([novelName, mode]) => saveChapterWorkflowMode(novelName, mode)),
  )
  const failed = results.filter((item) => item.status === 'rejected').length
  if (failed) emitStatus({ status: 'warning', message: `${failed} 本小说的写作模式暂未同步，可稍后重试` })
}

export function bootstrapWorkflowWorkspace({ force = false } = {}) {
  if (bootstrapPromise && !force) return bootstrapPromise
  bootstrapPromise = (async () => {
    emitStatus({ status: 'syncing', message: '正在核对工作流 workspace 数据…' })
    const local = collectWorkflowLocalData()
    const response = await bootstrapWorkflowUserData(local)
    const data = response?.data || {}
    sectionRevisions = { ...(data.section_revisions || {}) }
    hydrateLocalCache(data.sections || {})
    await syncNovelModes(data.sections || {})
    const migration = data.migration
    if (migration) {
      emitStatus({
        status: 'migrated',
        message: '浏览器中的工作流数据已校验并迁入 workspace，旧缓存仍保留为本机副本',
        migration,
      })
    } else {
      emitStatus({ status: 'ready', message: '工作流数据已从 workspace 恢复' })
    }
    return data
  })().catch((error) => {
    bootstrapPromise = null
    const detail = normalizeApiError(error)
    emitStatus({
      status: 'error',
      message: detail.message || '工作流 workspace 数据同步失败；浏览器旧数据未清理',
      error,
    })
    throw error
  })
  return bootstrapPromise
}

export function persistWorkflowWorkspaceSection(section, value) {
  const previous = sectionQueues.get(section) || Promise.resolve()
  const next = previous
    .catch(() => {})
    .then(async () => {
      await bootstrapWorkflowWorkspace()
      emitStatus({ status: 'saving', section, message: '正在保存到 workspace…' })
      try {
        const response = await updateWorkflowUserDataSection(section, value, sectionRevisions[section])
        const data = response?.data || {}
        sectionRevisions[section] = data.section_revision
        emitStatus({ status: 'saved', section, message: '已保存到 workspace', updatedAt: data.updated_at })
        return data
      } catch (error) {
        if (error?.response?.status === 409) {
          await bootstrapWorkflowWorkspace({ force: true })
          emitStatus({
            status: 'conflict',
            section,
            message: '检测到其他窗口的修改，双方数据已保留；请检查带“local”标记的冲突副本',
          })
          return null
        }
        emitStatus({
          status: 'error',
          section,
          message: formatApiErrorMessage(error, '保存到 workspace 失败；本机缓存仍保留，可重试'),
          error,
        })
        throw error
      }
    })
  sectionQueues.set(section, next)
  return next
}

export function onWorkflowWorkspaceStatus(listener) {
  if (typeof window === 'undefined') return () => {}
  const handler = (event) => listener(event.detail || {})
  window.addEventListener(STATUS_EVENT, handler)
  return () => window.removeEventListener(STATUS_EVENT, handler)
}
