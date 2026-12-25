const CRITICAL_JSON_KEYS = new Set([
  'winknovel:appNav:v1',
  'wink_questionnaire_form_draft_v1',
  'createStudio:templateBuild:v1',
  'createStudio:importPanel:v1',
  'winknovel:workflowSnippets:v1',
  'winknovel:workflowAssets:v1',
  'winknovel:assetFolders:v1',
  'winknovel:wfGroups:v1',
  'winknovel:wfActivity:v1',
  'winknovel:snippetRecent:v1',
  'winknovel:wfHiddenOfficial:v1',
  'winknovel:wfDeletedCatalogTemplates:v1',
  'winknovel:wfSession:v1',
])

const CRITICAL_JSON_PREFIXES = [
  'winknovel:wfDraft:v1:',
  'outlineDraft:recentDrafts:',
  'outlineDraft:messages:',
]

function browserStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

export function safeStorageGet(key, fallback = '', storage = browserStorage()) {
  try {
    const value = storage?.getItem?.(key)
    return value == null ? fallback : value
  } catch {
    return fallback
  }
}

export function safeStorageSet(key, value, storage = browserStorage()) {
  if (!storage) return false
  try {
    storage.setItem(key, String(value))
    return true
  } catch {
    return false
  }
}

export function safeStorageRemove(key, storage = browserStorage()) {
  if (!storage) return false
  try {
    storage.removeItem(key)
    return true
  } catch {
    return false
  }
}

export function safeStorageReadJson(
  key,
  fallback = null,
  { storage = browserStorage(), validate = null, removeCorrupt = true } = {},
) {
  const raw = safeStorageGet(key, '', storage)
  if (!raw) return fallback
  try {
    const value = JSON.parse(raw)
    if (typeof validate === 'function' && !validate(value)) {
      if (removeCorrupt) safeStorageRemove(key, storage)
      return fallback
    }
    return value
  } catch {
    if (removeCorrupt) safeStorageRemove(key, storage)
    return fallback
  }
}

export function safeStorageWriteJson(key, value, storage = browserStorage()) {
  try {
    return safeStorageSet(key, JSON.stringify(value), storage)
  } catch {
    return false
  }
}

/**
 * 启动时只检查明确应为 JSON 的界面缓存。
 * 正文草稿等业务内容不在清理范围内，避免自愈误删用户数据。
 */
export function repairCriticalLocalStorage(storage = browserStorage()) {
  if (!storage) return { checked: 0, removed: 0 }
  let keys = []
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (key) keys.push(key)
    }
  } catch {
    return { checked: 0, removed: 0 }
  }

  keys = keys.filter((key) => (
    CRITICAL_JSON_KEYS.has(key)
    || CRITICAL_JSON_PREFIXES.some((prefix) => key.startsWith(prefix))
  ))
  let removed = 0
  keys.forEach((key) => {
    const raw = safeStorageGet(key, '', storage)
    if (!raw) return
    try {
      JSON.parse(raw)
    } catch {
      if (safeStorageRemove(key, storage)) removed += 1
    }
  })
  return { checked: keys.length, removed }
}
