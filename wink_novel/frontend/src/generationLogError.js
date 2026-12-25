const SILENT_GENERATION_ERROR_STEPS = new Set([
  'cancel',
  'batch_cancel',
  'batch_abort',
])

/**
 * 从本轮增量日志中取出真正导致生成失败的错误。
 * batch_abort 只是上游错误的汇总，不能覆盖更具体的模型/API 错误。
 */
export function findLatestGenerationError(entries) {
  if (!Array.isArray(entries)) return ''

  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry?.type !== 'error') continue
    const step = String(entry?.step || '').trim()
    if (SILENT_GENERATION_ERROR_STEPS.has(step)) continue
    const message = String(entry?.message || '').trim()
    if (message) return message
  }
  return ''
}
