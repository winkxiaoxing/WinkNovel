/** 从流式 JSON 中提取可读展示文本（Agent 系统流 / 规划 / 检验等） */

function decodePartialJsonString(raw) {
  let out = ''
  let i = 0
  while (i < raw.length) {
    const ch = raw[i]
    if (ch === '\\' && i + 1 < raw.length) {
      const n = raw[i + 1]
      if (n === 'n') out += '\n'
      else if (n === 't') out += '\t'
      else if (n === 'r') out += '\r'
      else if (n === '"') out += '"'
      else if (n === '\\') out += '\\'
      else if (n === '/' ) out += '/'
      else if (n === 'u' && i + 5 < raw.length) {
        try {
          out += String.fromCharCode(parseInt(raw.slice(i + 2, i + 6), 16))
          i += 5
        } catch {
          out += n
        }
      } else out += n
      i += 2
      continue
    }
    if (ch === '"') break
    out += ch
    i += 1
  }
  return out
}

function findJsonStringFieldStart(text, field) {
  const re = new RegExp(`"${field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:\\s*"`, 'g')
  let match = null
  let m
  while ((m = re.exec(text)) !== null) match = m
  return match ? match.index + match[0].length : -1
}

export function extractStreamingJsonField(rawText, field) {
  const start = findJsonStringFieldStart(String(rawText || ''), field)
  if (start < 0) return ''
  return decodePartialJsonString(String(rawText).slice(start))
}

export function extractStreamingJsonFields(rawText, fields = []) {
  for (const field of fields) {
    const piece = extractStreamingJsonField(rawText, field)
    if (piece) return piece
  }
  return ''
}

export function extractStreamingPlanDisplay(rawText) {
  return extractStreamingJsonFields(rawText, ['message', '说明', 'summary', '规划说明'])
}

export function extractStreamingLogicDisplay(rawText) {
  return extractStreamingJsonFields(rawText, ['message', '总结', 'summary', 'verdict', '检验说明'])
}

export function extractStreamingStateDisplay(rawText) {
  return extractStreamingJsonFields(rawText, ['message', 'summary', '说明', '更新说明'])
}

export function extractStreamingRefineDisplay(rawText) {
  return extractStreamingJsonFields(rawText, ['正文', 'message', '润色说明'])
}

export function extractStreamingTraceDisplay(rawText) {
  return extractStreamingJsonFields(rawText, ['message', 'summary', '审阅说明', '建议'])
}

function extractAgentStreamDisplayOnly(rawText, kind = 'generic') {
  const raw = String(rawText || '')
  if (!raw.trim()) return ''
  switch (kind) {
    case 'plan':
      return extractStreamingPlanDisplay(raw)
    case 'logic':
      return extractStreamingLogicDisplay(raw)
    case 'state':
      return extractStreamingStateDisplay(raw)
    case 'refine':
      return extractStreamingRefineDisplay(raw)
    case 'trace':
    case 'trace_patch':
    case 'entity_enrich':
      return extractStreamingTraceDisplay(raw)
    default:
      return extractStreamingJsonFields(raw, ['message', '正文', 'summary'])
  }
}

export function looksLikeStreamingJson(text) {
  const s = String(text || '').trim()
  if (!s) return false
  if (s.startsWith('{') || s.startsWith('[') || s.startsWith('```')) return true
  return /"\w+"\s*:/.test(s.slice(0, 480))
}

/** 工作空间气泡：流式阶段优先 streamDisplay，其次 JSON 字段抽取，再次纯文本 / 占位 */
export function resolveWorkspaceStreamDisplay({
  streamText = '',
  streamDisplay = '',
  kind = 'generic',
  running = false,
  emptyLabel = '',
} = {}) {
  const raw = String(streamText || '')
  const preset = String(streamDisplay || '').trim()
  if (!running) {
    return preset || raw || emptyLabel || '（无内容）'
  }
  if (preset) return preset
  const extracted = extractAgentStreamDisplayOnly(raw, kind)
  if (extracted) return extracted
  if (raw.trim() && !looksLikeStreamingJson(raw)) return raw
  return emptyLabel || '…'
}

export function resolveAgentStreamDisplayText(rawText, kind = 'generic') {
  const raw = String(rawText || '')
  if (!raw.trim()) return ''
  const extracted = extractAgentStreamDisplayOnly(raw, kind)
  if (extracted) return extracted
  return raw
}

/** Chat Agent 流式原文中提取 ```workbench-agent``` / ```json``` 块（含未闭合） */
export function extractWorkbenchAgentStreamTail(rawText) {
  const raw = String(rawText || '')
  if (!raw.trim()) return ''
  const lower = raw.toLowerCase()
  const wbIdx = lower.indexOf('```workbench-agent')
  if (wbIdx >= 0) return raw.slice(wbIdx)
  const jsonIdx = lower.lastIndexOf('```json')
  if (jsonIdx >= 0) return raw.slice(jsonIdx)
  const trimmed = raw.trim()
  if (trimmed.startsWith('{') && looksLikeStreamingJson(trimmed)) return trimmed
  return ''
}
