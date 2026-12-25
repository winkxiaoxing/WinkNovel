/** 结构级问题类型（润色可能难以完全修复） */
export const STRUCTURAL_ISSUE_TYPES = new Set([
  '跨章吞并',
  '块故事越界',
  '终结实体违规',
  '能力越权',
  '信息越权',
  '逻辑断层',
  '动机断裂',
  '巧合过载',
  '工具人推进',
  '设定冲突',
  '连续性错误',
  '角色OOC',
  '代价缺失',
  '阻力失真',
])

export const LOGIC_REFINE_IMPORT_MODE_KEY = 'winknovel-logic-refine-import-mode'

export function readLogicRefineImportMode() {
  try {
    const v = localStorage.getItem(LOGIC_REFINE_IMPORT_MODE_KEY)
    return v === 'text_only' ? 'text_only' : 'all'
  } catch {
    return 'all'
  }
}

export function writeLogicRefineImportMode(mode) {
  try {
    localStorage.setItem(LOGIC_REFINE_IMPORT_MODE_KEY, mode === 'text_only' ? 'text_only' : 'all')
  } catch { /* ignore */ }
}

export function getIssueUserStatus(review, idx) {
  const userMap = review?.issue_user_status && typeof review.issue_user_status === 'object'
    ? review.issue_user_status
    : {}
  return userMap[String(idx)] || 'open'
}

export function getOpenIssueIndices(review) {
  const issues = Array.isArray(review?.问题列表) ? review.问题列表 : []
  return issues
    .map((_, idx) => idx)
    .filter((idx) => getIssueUserStatus(review, idx) === 'open')
}

export function countOpenIssues(review) {
  return getOpenIssueIndices(review).length
}

export function isStructuralLogicIssue(item) {
  if (!item || typeof item !== 'object') return false
  const typ = String(item.问题类型 || '').trim()
  return STRUCTURAL_ISSUE_TYPES.has(typ)
}

/** 适合走润色通道的意见：建议优化，或非结构级的必须修改 */
export function isTextOptimizationIssue(item) {
  if (!item || typeof item !== 'object') return false
  const sev = String(item.严重程度 || '').trim()
  if (sev === '建议优化') return true
  if (isStructuralLogicIssue(item)) return false
  return true
}

function filterIndicesByMode(review, indices, mode) {
  const issues = Array.isArray(review?.问题列表) ? review.问题列表 : []
  return indices.filter((idx) => {
    const item = issues[idx]
    if (!item) return false
    if (mode === 'text_only') return isTextOptimizationIssue(item)
    return true
  })
}

function formatSingleIssue(item, displayIndex) {
  const sev = String(item?.严重程度 || '').trim()
  const typ = String(item?.问题类型 || '').trim()
  const desc = String(item?.具体描述 || item?.描述 || '').trim()
  const suggest = String(item?.修改建议 || '').trim()
  const tags = [typ, sev].filter(Boolean).join(' · ')
  const head = tags ? `### 第${displayIndex}条 [${tags}]` : `### 第${displayIndex}条`
  const lines = [head]
  if (desc) lines.push(`问题：${desc}`)
  if (suggest) lines.push(`建议：${suggest}`)
  return lines.join('\n')
}

/**
 * 将审稿意见格式化为润色要求文本。
 * @returns {{ text: string, hasStructural: boolean, issueCount: number, indices: number[] }}
 */
export function formatLogicIssuesForRefine(review, {
  indices = null,
  mode = 'all',
  openOnly = true,
} = {}) {
  const issues = Array.isArray(review?.问题列表) ? review.问题列表 : []
  let targetIndices = Array.isArray(indices) && indices.length
    ? indices.map((i) => Number(i)).filter((i) => i >= 0 && i < issues.length)
    : issues.map((_, i) => i)

  if (openOnly) {
    targetIndices = targetIndices.filter((idx) => getIssueUserStatus(review, idx) === 'open')
  }
  targetIndices = filterIndicesByMode(review, targetIndices, mode)

  if (targetIndices.length === 0) {
    return { text: '', hasStructural: false, issueCount: 0, indices: [] }
  }

  const hasStructural = targetIndices.some((idx) => isStructuralLogicIssue(issues[idx]))
  const blocks = targetIndices.map((idx, i) => formatSingleIssue(issues[idx], i + 1))
  const intro = [
    '请根据以下质量评估意见修改正文。优先落实「建议」中的修改方向；',
    '若某条意见涉及大幅剧情结构调整且无法在原文框架内修复，请尽量做最小改动并保持前后衔接自然。',
    '',
    '## 待处理审稿意见',
    '',
  ].join('\n')

  return {
    text: `${intro}${blocks.join('\n\n')}`,
    hasStructural,
    issueCount: targetIndices.length,
    indices: targetIndices,
  }
}

export function reviewHasStructuralOpenIssues(review) {
  const indices = getOpenIssueIndices(review)
  const issues = Array.isArray(review?.问题列表) ? review.问题列表 : []
  if (review?.verdict === 'regenerate') return true
  return indices.some((idx) => isStructuralLogicIssue(issues[idx]))
}
