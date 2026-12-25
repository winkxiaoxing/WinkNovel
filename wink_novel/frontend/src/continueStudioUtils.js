export const CONTINUE_IMPORT_MAX_FILES = 500
export const CONTINUE_IMPORT_MAX_FILE_BYTES = 20 * 1024 * 1024
export const CONTINUE_IMPORT_MAX_TOTAL_BYTES = 50 * 1024 * 1024

export function getUtf8ByteLength(text = '') {
  return new TextEncoder().encode(String(text || '')).byteLength
}

export function validateContinueImportFiles(files = []) {
  const rows = Array.from(files || [])
  if (rows.length > CONTINUE_IMPORT_MAX_FILES) {
    return `一次最多选择 ${CONTINUE_IMPORT_MAX_FILES} 个 TXT 文件`
  }
  let total = 0
  for (const file of rows) {
    const name = String(file?.name || '')
    const type = String(file?.type || '').toLowerCase()
    if (!name.toLowerCase().endsWith('.txt') && type !== 'text/plain') {
      return `「${name || '未命名文件'}」不是 TXT 文本文件`
    }
    const size = Number(file?.size || 0)
    if (size > CONTINUE_IMPORT_MAX_FILE_BYTES) {
      return `「${name || '文件'}」超过 20 MB，请拆分后再导入`
    }
    total += size
  }
  if (total > CONTINUE_IMPORT_MAX_TOTAL_BYTES) {
    return '所选文件合计超过 50 MB，请分批导入'
  }
  return ''
}

export function shouldApplyContinueChapterLoad({
  requestId,
  latestRequestId,
  chapterNumber,
  selectedChapter,
}) {
  return Number(requestId) === Number(latestRequestId)
    && Number(chapterNumber) === Number(selectedChapter)
}

export function getContinueSourceChapterRows(chapters = []) {
  const rows = Array.isArray(chapters) ? chapters : []
  const hasSourceMarkers = rows.some((row) => (
    row && Object.prototype.hasOwnProperty.call(row, 'continue_source')
  ))
  if (hasSourceMarkers) return rows.filter((row) => row?.continue_source)
  const hasImportedMarkers = rows.some((row) => row?.imported)
  return rows.filter((row) => !hasImportedMarkers || row?.imported)
}

export function getContinueSourceChapterCount(chapters = []) {
  return getContinueSourceChapterRows(chapters)
    .filter((row) => Number(row?.size || 0) > 0)
    .length
}

export function getInitialContinueWorkspaceMode(novel = {}) {
  return novel?.can_continue === true ? 'create' : 'prep'
}
