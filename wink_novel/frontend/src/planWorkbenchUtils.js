import { PLAN_FIELDS } from './components/workbench/planFieldConfig.js'

export const PLAN_DRAFT_BACKUP_PREFIX = 'planWorkbench:pendingDraft:v1:'

export function planDraftBackupKey(novelName) {
  const name = String(novelName || '').trim()
  return name ? `${PLAN_DRAFT_BACKUP_PREFIX}${name}` : ''
}

export function hasPendingPlanDrafts(snapshot) {
  return Boolean(snapshot?.volDirty || snapshot?.blockDirty || snapshot?.chDirty)
}

export function chapterPlanUiStatus(card, isWritten = false) {
  if (isWritten) return { kind: 'written', label: '已写正文', hasAnyPlan: true }
  const filled = PLAN_FIELDS.filter(
    ({ key }) => String(card?.[key] ?? '').trim(),
  ).length
  if (String(card?.本章剧情 ?? '').trim()) {
    return { kind: 'planned', label: '已规划', hasAnyPlan: true }
  }
  if (filled > 0) {
    return { kind: 'partial', label: '规划未完整', hasAnyPlan: true }
  }
  return { kind: 'empty', label: '未规划', hasAnyPlan: false }
}

export function createKeyedSerialQueue() {
  const queues = new Map()
  return {
    enqueue(key, operation) {
      if (!key || typeof operation !== 'function') return Promise.resolve()
      const previous = queues.get(key) || Promise.resolve()
      const next = previous.catch(() => {}).then(operation)
      queues.set(key, next)
      next.finally(() => {
        if (queues.get(key) === next) queues.delete(key)
      }).catch(() => {})
      return next
    },
    has(key) {
      return queues.has(key)
    },
  }
}
