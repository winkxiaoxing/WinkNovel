/** 从流式 JSON 片段中解码不完整的 JSON 字符串值 */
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
      else if (n === '/') out += '/'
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

/** Agent 普通对话：从流式 JSON 中提取顶层 message 字段（Markdown 正文） */
export function extractStreamingAgentMessage(rawText) {
  const start = findJsonStringFieldStart(String(rawText || ''), 'message')
  if (start < 0) return ''
  return decodePartialJsonString(String(rawText).slice(start))
}

/** 大纲维护流：从 work/chating JSON 中提取 message.message 说明文字 */
export function extractStreamingMaintainMessage(rawText) {
  const text = String(rawText || '')
  const nested = /"message"\s*:\s*\{[\s\S]*?"message"\s*:\s*"/g
  let last = null
  let m
  while ((m = nested.exec(text)) !== null) last = m
  if (last) {
    const start = last.index + last[0].length
    const decoded = decodePartialJsonString(text.slice(start))
    if (decoded) return decoded
  }
  return extractStreamingAgentMessage(text)
}

export function normalizeOutlineChatMessage(m) {
  if (!m || typeof m !== 'object') return null
  if (m.kind === 'maintain_stream') {
    return {
      id: m.id || `maintain-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind: 'maintain_stream',
      running: false,
      stage: m.stage || 'all',
      stageLabel: m.stageLabel || '全量维护',
      userHint: String(m.userHint || ''),
      thinking: String(m.thinking || ''),
      streamText: String(m.streamText || ''),
      summary: String(m.summary || ''),
      applied: Boolean(m.applied),
    }
  }
  const role = m.role
  if (role !== 'user' && role !== 'assistant') return null
  return {
    id: m.id,
    role,
    content: String(m.content || ''),
    reasoning: String(m.reasoning || ''),
    status: m.status || 'done',
  }
}

export function serializeOutlineChatMessage(m) {
  if (!m || typeof m !== 'object') return null
  if (m.kind === 'maintain_stream') {
    return {
      kind: 'maintain_stream',
      id: m.id,
      stage: m.stage || 'all',
      stageLabel: m.stageLabel || '全量维护',
      userHint: String(m.userHint || '').slice(0, 2000),
      thinking: String(m.thinking || '').slice(0, 6000),
      streamText: String(m.streamText || '').slice(0, 16000),
      summary: String(m.summary || '').slice(0, 8000),
      applied: Boolean(m.applied),
      running: false,
    }
  }
  if (m.role !== 'user' && m.role !== 'assistant') return null
  return {
    id: m.id,
    role: m.role,
    content: String(m.content || '').slice(0, 8000),
    status: m.status || 'done',
  }
}
