/** @deprecated 旧版共用键，仅作迁移回退 */
export const STUDIO_DRAFT_STORAGE_KEY = 'outlineDraft:lastDraftId:studio'

/** 导入大纲独立草案 */
export const STUDIO_IMPORT_DRAFT_STORAGE_KEY = 'outlineDraft:lastDraftId:studio:import'

/** AI 共创独立草案 */
export const STUDIO_COCREATE_DRAFT_STORAGE_KEY = 'outlineDraft:lastDraftId:studio:co-create'

function readKey(key, legacyFallback = false) {
  try {
    const id = String(localStorage.getItem(key) || '').trim()
    if (id) return id
    if (legacyFallback) {
      return String(localStorage.getItem(STUDIO_DRAFT_STORAGE_KEY) || '').trim()
    }
    return ''
  } catch {
    return ''
  }
}

function writeKey(key, draftId) {
  try {
    const id = String(draftId || '').trim()
    if (id) localStorage.setItem(key, id)
    else localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

export function readImportDraftId() {
  return readKey(STUDIO_IMPORT_DRAFT_STORAGE_KEY)
}

export function readCoCreateDraftId() {
  return readKey(STUDIO_COCREATE_DRAFT_STORAGE_KEY, true)
}

export function writeImportDraftId(draftId) {
  writeKey(STUDIO_IMPORT_DRAFT_STORAGE_KEY, draftId)
}

export function writeCoCreateDraftId(draftId) {
  writeKey(STUDIO_COCREATE_DRAFT_STORAGE_KEY, draftId)
}

/** @deprecated 使用 writeImportDraftId / writeCoCreateDraftId */
export function readStudioDraftId() {
  return readCoCreateDraftId()
}

/** @deprecated 使用 writeImportDraftId / writeCoCreateDraftId */
export function writeStudioDraftId(draftId) {
  writeCoCreateDraftId(draftId)
}
