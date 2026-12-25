const BLOCKED_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function addStatsRow(target, row, fallbackTemplateId = '') {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return

  const templateId = String(row.template_id || fallbackTemplateId || '').trim()
  if (!templateId || BLOCKED_OBJECT_KEYS.has(templateId)) return

  target[templateId] = {
    ...row,
    template_id: templateId,
  }
}

/**
 * Normalize both supported API shapes:
 * - current: { templateId: { ...stats } }
 * - legacy: [{ template_id: templateId, ...stats }]
 */
export function normalizeWorkflowTemplateStats(value) {
  const normalized = {}

  if (Array.isArray(value)) {
    for (const row of value) addStatsRow(normalized, row)
    return normalized
  }

  if (value && typeof value === 'object') {
    for (const [templateId, row] of Object.entries(value)) {
      addStatsRow(normalized, row, templateId)
    }
  }

  return normalized
}
