const EXPLICIT_CHAPTER_RANGE_RE = /第\s*\d+\s*章\s*[-–—~至～到]\s*第?\s*\d+\s*章|第?\s*\d+\s*[-–—~至～到]\s*第?\s*\d+\s*章/
const EXPLICIT_CHAPTER_LIST_RE = /第\s*\d+\s*章?\s*(?:和|与|及|、|，|,)\s*第?\s*\d+\s*章/
const BATCH_CHAPTER_WORDING_RE = /批量.*章|多章(?:节)?|所有章节|全部章节|若干章/
const RELATIVE_CHAPTER_COUNT_RE = /(?:后续|后|接下来)\s*(\d+)\s*章/g
const RELATIVE_CN_MULTI_CHAPTER_RE = /(?:后续|后|接下来)\s*[二两三四五六七八九十百]+\s*章/

/**
 * 仅识别明确的章节范围、章节列表或数量大于 1 的相对多章请求。
 * 单章话术（如“规划第5章”“后1章”）必须继续走单章规划。
 */
export function isBatchChapterPlanRequest(text) {
  const s = String(text || '')
  if (!s) return false
  if (
    EXPLICIT_CHAPTER_RANGE_RE.test(s)
    || EXPLICIT_CHAPTER_LIST_RE.test(s)
    || BATCH_CHAPTER_WORDING_RE.test(s)
    || RELATIVE_CN_MULTI_CHAPTER_RE.test(s)
  ) {
    return true
  }
  for (const match of s.matchAll(RELATIVE_CHAPTER_COUNT_RE)) {
    if (Number(match[1]) > 1) return true
  }
  return false
}
