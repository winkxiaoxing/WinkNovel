/** 章节正文字数（不含空白），与编辑器标题栏、Agent 上下文一致 */
export function countChapterChars(text) {
  return String(text || '').replace(/\s/g, '').length
}

/** 将流式 JSON 片段里未解码的字面量 \\n / \\r / \\t 转为真实空白符 */
export function normalizeChapterBodyText(text) {
  const s = String(text ?? '')
  if (!s) return ''
  if (!s.includes('\\n') && !s.includes('\\r') && !s.includes('\\t')) return s
  return s
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
}
