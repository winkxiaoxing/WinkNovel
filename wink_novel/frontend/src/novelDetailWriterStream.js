/** NovelDetail 的正文流解析纯函数；独立后可在不挂载主体界面的情况下回归测试。 */

export function decodeJsonStringFragment(src) {
  let out = ''
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (ch !== '\\') {
      out += ch
      continue
    }
    const n = src[i + 1]
    if (!n) break
    if (n === 'n') { out += '\n'; i += 1; continue }
    if (n === 'r') { out += '\r'; i += 1; continue }
    if (n === 't') { out += '\t'; i += 1; continue }
    if (n === '"') { out += '"'; i += 1; continue }
    if (n === '\\') { out += '\\'; i += 1; continue }
    if (n === 'u' && i + 5 < src.length) {
      const hex = src.slice(i + 2, i + 6)
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16))
        i += 5
        continue
      }
    }
    out += n
    i += 1
  }
  return out
}

export function extractBodyFromWriterRaw(rawText) {
  const raw = String(rawText || '')
  if (!raw.trim()) return ''

  const codeFenceMatch = raw.match(/```json\s*([\s\S]*?)\s*```/i)
  const jsonCandidate = codeFenceMatch ? codeFenceMatch[1] : raw
  const l = jsonCandidate.indexOf('{')
  const r = jsonCandidate.lastIndexOf('}')
  if (l >= 0 && r > l) {
    const block = jsonCandidate.slice(l, r + 1)
    try {
      const obj = JSON.parse(block)
      if (obj && typeof obj === 'object' && typeof obj.正文 === 'string') {
        return obj.正文
      }
    } catch {
      // fallback to partial parser
    }
  }

  let keyIdx = raw.indexOf('"正文"')
  if (keyIdx < 0) keyIdx = raw.indexOf('"正文内容"')

  if (keyIdx >= 0) {
    const colonIdx = raw.indexOf(':', keyIdx)
    if (colonIdx >= 0) {
      const firstQuote = raw.indexOf('"', colonIdx + 1)
      if (firstQuote >= 0) {
        let i = firstQuote + 1
        let escaped = false
        let buf = ''
        while (i < raw.length) {
          const ch = raw[i]
          if (escaped) {
            if (ch === 'n') buf += '\n'
            else if (ch === 'r') buf += '\r'
            else if (ch === 't') buf += '\t'
            else if (ch === '"') buf += '"'
            else if (ch === '\\') buf += '\\'
            else if (ch === 'u' && i + 4 < raw.length) {
              const hex = raw.slice(i + 1, i + 5)
              if (/^[0-9a-fA-F]{4}$/.test(hex)) {
                buf += String.fromCharCode(parseInt(hex, 16))
                i += 4
              } else {
                buf += ch
              }
            } else {
              buf += ch
            }
            escaped = false
            i += 1
            continue
          }
          if (ch === '\\') {
            escaped = true
            i += 1
            continue
          }
          if (ch === '"') break
          buf += ch
          i += 1
        }
        if (buf.trim()) return buf
      }
    }
    return ''
  }

  const trimmed = raw.trim()
  if (trimmed.length < 30) return ''
  const head = trimmed.replace(/^\uFEFF/, '')
  if (head.startsWith('{') || head.startsWith('```json')) return ''
  const nl = trimmed.indexOf('\n')
  const firstLine = nl >= 0 ? trimmed.slice(0, nl).trim() : trimmed
  if (firstLine.startsWith('#') && firstLine.includes('章')) {
    return nl >= 0 ? trimmed.slice(nl + 1).trim() : ''
  }
  if (!trimmed.slice(0, 400).includes('{')) return trimmed
  return ''
}

export function extractChapterTitleFromWriterRaw(rawText) {
  const raw = String(rawText || '')
  if (!raw.trim()) return ''
  const match = raw.match(/"(?:章节名称|章节名)"\s*:\s*"((?:\\.|[^"\\])*)"/)
  if (!match) return ''
  return decodeJsonStringFragment(match[1] || '').trim()
}

export function fallbackChapterTitleFromBody(bodyText) {
  const text = String(bodyText || '').replace(/\s+/g, '')
  if (!text) return ''
  return text.slice(0, 5)
}

/**
 * 生成完成后以已经落盘的正文为权威来源。流式正文只是运行中预览，
 * 工作流后续编辑节点可能已经改写它。
 */
export function pickGeneratedChapterContent(persistedContent, streamedContent) {
  const persisted = String(persistedContent ?? '')
  if (persisted.trim()) return persisted
  return String(streamedContent ?? '')
}

/**
 * 防止较慢的完成态刷新覆盖用户随后主动切换到的其他章节。
 */
export function shouldApplyGeneratedChapterRefresh({
  chapterNumber,
  requestedViewChapter,
  currentViewChapter,
  requestId,
  latestRequestId,
}) {
  const target = Number(chapterNumber || 0)
  const requested = Number(requestedViewChapter || 0)
  const current = Number(currentViewChapter || 0)
  if (!target || requestId !== latestRequestId) return false
  if (current !== requested) return false
  return !requested || requested === target
}
