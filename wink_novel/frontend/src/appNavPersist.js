import {
  safeStorageGet,
  safeStorageReadJson,
  safeStorageWriteJson,
} from './safeStorage'

const APP_NAV_KEY = 'winknovel:appNav:v1'
const CREATE_STUDIO_TAB_KEY = 'createStudio:activeTab:v1'

const VALID_VIEWS = new Set([
  'home', 'tips', 'list', 'detail', 'continue', 'refine', 'trace', 'backup', 'ai_config', 'prompts', 'create', 'workflow',
])

const VALID_STUDIO_TABS = new Set(['template', 'import', 'co-create'])

function readJson(key) {
  return safeStorageReadJson(
    key,
    null,
    { validate: (value) => !!value && typeof value === 'object' && !Array.isArray(value) },
  )
}

function writeJson(key, value) {
  safeStorageWriteJson(key, value)
}

export function readAppNav() {
  const raw = readJson(APP_NAV_KEY)
  if (!raw) return null
  const view = VALID_VIEWS.has(raw.view) ? raw.view : null
  if (!view) return null
  return {
    view,
    novelName: String(raw.novelName || '').trim(),
    bookshelfTab: raw.bookshelfTab === 'continue' ? 'continue' : 'original',
  }
}

export function saveAppNav({ view, novelName = '', bookshelfTab = 'original' }) {
  if (!VALID_VIEWS.has(view)) return
  writeJson(APP_NAV_KEY, {
    view,
    novelName: String(novelName || '').trim(),
    bookshelfTab: bookshelfTab === 'continue' ? 'continue' : 'original',
  })
}

export function readCreateStudioTab() {
  const tab = String(safeStorageGet(CREATE_STUDIO_TAB_KEY, '')).trim()
  return VALID_STUDIO_TABS.has(tab) ? tab : 'template'
}

export function saveCreateStudioTab(tab) {
  const id = String(tab || '').trim()
  if (!VALID_STUDIO_TABS.has(id)) return
  try {
    localStorage.setItem(CREATE_STUDIO_TAB_KEY, id)
  } catch {
    // ignore
  }
}
