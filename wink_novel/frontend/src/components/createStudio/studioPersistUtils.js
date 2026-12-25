export const TEMPLATE_BUILD_STATE_KEY = 'createStudio:templateBuild:v1'
export const IMPORT_PANEL_STATE_KEY = 'createStudio:importPanel:v1'

const MAX_PASTE_CHARS = 200_000
const MAX_REF_CONTENT = 80_000
const MAX_REFS = 8

function readJson(key) {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify({ ...value, savedAt: Date.now() }))
    return true
  } catch {
    return false
  }
}

function removeJson(key) {
  try {
    localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

function trimText(text, max) {
  const s = String(text ?? '')
  return s.length > max ? s.slice(0, max) : s
}

export function readTemplateBuildState() {
  return readJson(TEMPLATE_BUILD_STATE_KEY)
}

export function saveTemplateBuildState(payload = {}) {
  const stage = payload.stage === 'confirm' ? 'confirm' : 'form'
  return writeJson(TEMPLATE_BUILD_STATE_KEY, {
    stage,
    answers: payload.answers || null,
    outline: payload.outline || null,
    draftId: String(payload.draftId || '').trim(),
  })
}

export function clearTemplateBuildState() {
  removeJson(TEMPLATE_BUILD_STATE_KEY)
}

export function readImportPanelState() {
  const raw = readJson(IMPORT_PANEL_STATE_KEY)
  if (!raw) return null
  const refs = Array.isArray(raw.refs)
    ? raw.refs.slice(0, MAX_REFS).map((r) => ({
      name: String(r?.name || '').slice(0, 200),
      content: trimText(r?.content, MAX_REF_CONTENT),
    })).filter((r) => r.name && r.content.trim())
    : []
  return {
    importMode: raw.importMode === 'deconstruct' ? 'deconstruct' : 'paste',
    pasteText: trimText(raw.pasteText, MAX_PASTE_CHARS),
    refs,
    cards: Array.isArray(raw.cards) ? raw.cards.slice(0, 20) : [],
    importStep: Math.max(1, Math.min(3, Number(raw.importStep) || 1)),
  }
}

export function saveImportPanelState(payload = {}) {
  const refs = Array.isArray(payload.refs)
    ? payload.refs.slice(0, MAX_REFS).map((r) => ({
      name: String(r?.name || '').slice(0, 200),
      content: trimText(r?.content, MAX_REF_CONTENT),
    }))
    : []
  return writeJson(IMPORT_PANEL_STATE_KEY, {
    importMode: payload.importMode === 'deconstruct' ? 'deconstruct' : 'paste',
    pasteText: trimText(payload.pasteText, MAX_PASTE_CHARS),
    refs,
    cards: Array.isArray(payload.cards) ? payload.cards.slice(0, 20) : [],
    importStep: Math.max(1, Math.min(3, Number(payload.importStep) || 1)),
  })
}

export function clearImportPanelState() {
  removeJson(IMPORT_PANEL_STATE_KEY)
}
