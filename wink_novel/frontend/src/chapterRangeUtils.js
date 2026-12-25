const CHAPTER_RANGE_PATTERNS = [
  /第\s*(\d+)\s*章\s*[-–—至~～到]\s*第?\s*(\d+)\s*章/,
  /第\s*(\d+)\s*章\s*[-–—至~～到]\s*(\d+)\s*章/,
  /第\s*(\d+)\s*[-–—至~～到]\s*(\d+)\s*章/,
  /(?:^|[^\d])(\d+)\s*[-–—~至～到]\s*(\d+)\s*章/,
  /(?:对应章节|章节范围|章数范围)\s*(?:为|是|[:：])?\s*第?\s*(\d+)\s*[-–—~至～到]\s*第?\s*(\d+)(?:\s*章)?/,
]

// 兼容旧数据中的纯数字范围（如 `1-60`），但只允许整个字段都是范围。
// 自由文本必须带“章”或明确的章节范围关键词，避免把年份、字数、卷号和块号当成章节范围。
const CHAPTER_RANGE_BARE_RE = /^\s*第?\s*(\d+)\s*[-–—~至～到]\s*第?\s*(\d+)\s*$/

const CN_DIGIT = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
const CN_UNIT = { 十: 10, 百: 100 }

function cnNumeralToInt(text) {
  const s = String(text || '').trim()
  if (!s) return null
  if (/^\d+$/.test(s)) return parseInt(s, 10)
  if (s in CN_DIGIT) return CN_DIGIT[s]
  let total = 0
  let num = 0
  for (const ch of s) {
    if (ch in CN_DIGIT) {
      num = CN_DIGIT[ch]
    } else if (ch in CN_UNIT) {
      const unit = CN_UNIT[ch]
      if (num === 0) num = 1
      total += num * unit
      num = 0
    } else {
      return null
    }
  }
  return total + num
}

/** @returns {[number, number] | null} */
export function parseChapterRange(text) {
  const s = String(text || '')
  for (const pattern of CHAPTER_RANGE_PATTERNS) {
    const m = s.match(pattern)
    if (m) {
      let a = parseInt(m[1], 10)
      let b = parseInt(m[2], 10)
      if (Number.isNaN(a) || Number.isNaN(b)) continue
      if (b < a) [a, b] = [b, a]
      return [a, b]
    }
  }
  const mBare = s.match(CHAPTER_RANGE_BARE_RE)
  if (mBare) {
    let a = parseInt(mBare[1], 10)
    let b = parseInt(mBare[2], 10)
    if (!Number.isNaN(a) && !Number.isNaN(b)) {
      if (b < a) [a, b] = [b, a]
      return [a, b]
    }
  }
  const mCn = s.match(
    /第?\s*([一二两三四五六七八九十百]+)\s*章\s*[-–—~至～到]\s*第?\s*([一二两三四五六七八九十百]+)\s*章/,
  ) || s.match(
    /第?\s*([一二两三四五六七八九十百]+)\s*[-–—~至～到]\s*第?\s*([一二两三四五六七八九十百]+)\s*章/,
  ) || s.match(
    /^\s*第?\s*([一二两三四五六七八九十百]+)\s*[-–—~至～到]\s*第?\s*([一二两三四五六七八九十百]+)\s*$/,
  )
  if (mCn) {
    const a = cnNumeralToInt(mCn[1])
    const b = cnNumeralToInt(mCn[2])
    if (a && b) {
      return [Math.min(a, b), Math.max(a, b)]
    }
  }
  const sm = s.match(/第\s*(\d+)\s*章/)
  if (sm) {
    const n = parseInt(sm[1], 10)
    return Number.isNaN(n) ? null : [n, n]
  }
  const mCnOne = s.match(/第?\s*([一二两三四五六七八九十百]+)\s*章/)
  if (mCnOne) {
    const n = cnNumeralToInt(mCnOne[1])
    if (n) return [n, n]
  }
  return null
}

/** @returns {string} 规范为「第{a}-{b}章」或「第{n}章」；无法解析时返回去空白原文 */
export function normalizeChapterRangeLabel(text) {
  const raw = String(text || '').trim()
  if (!raw) return ''
  const range = parseChapterRange(raw)
  if (!range) return raw
  return formatChapterRangeLabel(range[0], range[1])
}

/** @returns {string} 如「第36-40章」或「第36章」 */
export function formatChapterRangeLabel(winStart, winEnd) {
  if (winStart === winEnd) return `第${winStart}章`
  return `第${winStart}-${winEnd}章`
}

/** 从用户话术/确认指令中提取 window_label，供结构规划 API 使用 */
export function extractChapterWindowLabel(text, fallbackChapter = null) {
  const range = parseChapterRange(text)
  if (range) return formatChapterRangeLabel(range[0], range[1])
  if (fallbackChapter != null && fallbackChapter >= 1) {
    return `第${fallbackChapter}章`
  }
  return ''
}
