/** 规划工作台 Agent 会话粒度：卷级（全书共享）/ 块级（卷内共享）/ 章级（块内共享） */

export function resolvePlanSessionTarget(volKey, blockIndex, selectedChapter) {
  const vk = String(volKey || '').trim()
  if (!vk) return null

  const hasBlock = blockIndex != null && Number(blockIndex) >= 0
  const hasChapter = selectedChapter != null && Number(selectedChapter) >= 1

  if (hasBlock && hasChapter) {
    return { level: 'chapters', volKey: vk, blockIndex: Number(blockIndex) }
  }
  if (hasBlock) {
    return { level: 'blocks', volKey: vk }
  }
  return { level: 'volume', volKey: vk }
}

export function planSessionMemoryKey(novelName, target) {
  if (!novelName || !target) return ''
  if (target.level === 'chapters') {
    return `${novelName}:plan:vol:${target.volKey}:block:${target.blockIndex}:chapters`
  }
  if (target.level === 'blocks') {
    return `${novelName}:plan:vol:${target.volKey}:blocks`
  }
  return `${novelName}:plan:volume`
}

/** GET/DELETE plan-chat API 查询参数 */
export function planSessionApiParams(target) {
  if (!target) return {}
  const params = { session_level: target.level }
  if (target.level === 'blocks' || target.level === 'chapters') {
    params.vol_key = target.volKey
  }
  if (target.level === 'chapters') {
    params.block_index = target.blockIndex
  }
  return params
}

/** PUT plan-chat 请求体（含 session 快照字段） */
export function buildPlanSessionSaveBody(target, sessionPayload) {
  if (!target) return sessionPayload
  const body = { session_level: target.level, ...sessionPayload }
  if (target.level === 'blocks' || target.level === 'chapters') {
    body.vol_key = target.volKey
  }
  if (target.level === 'chapters') {
    body.block_index = target.blockIndex
  }
  return body
}

const PLAN_SCOPE_LABELS = {
  volume: '卷级',
  blocks: '块级',
  chapters: '章级',
}

const PLAN_SCOPE_NAV_HINTS = {
  volume: '请在左侧只选择「卷」（不要展开块或章）',
  blocks: '请在左侧选择「卷 + 块」（不要选具体章节）',
  chapters: '请在左侧选择「卷 + 块 + 具体章节」',
}

/** 推断写回类 system_action 需要的规划会话级别 */
export function inferPlanWriteTargetLevel(systemAction, ctx = {}) {
  const act = String(systemAction?.action || '').trim()
  if (!act) return null
  if (act === 'generate_plan' || act === 'load_plan_context') return 'chapters'

  const params = systemAction?.params || {}
  const explicit = String(params.plan_scope || params.scope || '').trim().toLowerCase()
  if (explicit === 'volume') return 'volume'
  if (explicit === 'block' || explicit === 'blocks') return 'blocks'
  if (explicit === 'chapter' || explicit === 'chapters') return 'chapters'

  const hint = String(params.user_hint || '').trim()
  const discuss = String(ctx.discussionText || '').trim()
  const combined = `${hint}\n${discuss}`
  if (!combined.trim()) return 'volume'

  // 块结构修改（对应章节/跨度/块故事）—— 即使文中大量出现「第N章」也属于块级，不是章级
  const blockStructure = /对应章节|章节跨度|跨越章节|章跨度|块故事|块目标|块冲突|块标题|块纲|焦点块|块\s*\d|第\s*\d+\s*块|修改本块|调整本块|本块|延长至|扩张至|压缩至/.test(combined)
  const volumeStructure = /本卷故事|卷级|主欲望层|卷末期待|情绪锚点|分块结构|卷数|卷结构|全卷|各卷后移|卷\s*[1-9\d]|卷\d/.test(combined)
  const chapterFieldWork = /本章剧情|本章目标|章末钩子|单章规划|完善本章|生成本章|章节列表.*规划|批量.*章级字段/.test(combined)

  if (chapterFieldWork && !blockStructure) return 'chapters'
  if (blockStructure) return 'blocks'
  if (volumeStructure) return 'volume'

  // plot_plan_work 兜底：有章段范围但无章级字段 → 块级结构规划
  if (/第\s*\d+\s*[-–—~至]\s*\d+\s*章|批量.*章|多章/.test(combined)) return 'blocks'

  return 'volume'
}

/** 当前会话是否可执行 targetLevel 的写回操作 */
export function isPlanSessionCompatible(currentLevel, targetLevel, systemAction) {
  if (!currentLevel || !targetLevel || currentLevel === targetLevel) return true
  const act = String(systemAction?.action || '').trim()

  if (act === 'plot_plan_work') {
    // 深度规划支持显式跨卷、跨块、跨章批量维护；当前会话仅提供默认焦点。
    return true
  }

  if (act === 'generate_plan' || act === 'load_plan_context') {
    return targetLevel === 'chapters' && currentLevel === 'chapters'
  }

  return currentLevel === targetLevel
}

/** 当前会话级别与写回目标不一致时返回提醒文案 */
export function checkPlanSessionScopeMismatch(sessionTarget, systemAction, ctx = {}) {
  if (!sessionTarget?.level || !systemAction?.action) return null
  const writeActions = new Set(['generate_plan', 'plot_plan_work', 'load_plan_context'])
  if (!writeActions.has(systemAction.action)) return null

  const targetLevel = inferPlanWriteTargetLevel(systemAction, ctx)
  if (!targetLevel) return null
  if (isPlanSessionCompatible(sessionTarget.level, targetLevel, systemAction)) return null

  return {
    targetLevel,
    currentLevel: sessionTarget.level,
    message: [
      `⚠️ 当前处于【${PLAN_SCOPE_LABELS[sessionTarget.level]}】对话空间，`,
      `而此操作需要在【${PLAN_SCOPE_LABELS[targetLevel]}】对话空间执行。`,
      PLAN_SCOPE_NAV_HINTS[targetLevel],
      '切换后再说「执行」或「写回」。',
    ].join(''),
  }
}

export function buildPlanSessionLevelContext(level) {
  const hints = {
    volume: '卷级焦点：“本卷”指当前卷；点名其它卷、块、章时可跨目标批量维护。',
    blocks: '块级焦点：“本块”指当前块；点名其它卷、块、章时可跨目标批量维护。',
    chapters: '章级焦点：“本章”指当前章；深度规划可跨目标批量维护，单章生成仍绑定焦点章。',
  }
  return hints[level] || hints.volume
}

/** chapter_plan/chat API 锚点块：卷级会话默认用块 0 */
export function planChatApiBlockIndex(blockIndex) {
  if (blockIndex != null && Number(blockIndex) >= 0) return Number(blockIndex)
  return 0
}

export function buildPlanQuickActions({ volKey, blockIndex, selectedChapter, busy }) {
  const disabled = Boolean(busy)
  const hasVol = Boolean(String(volKey || '').trim())
  const hasBlock = blockIndex != null && Number(blockIndex) >= 0
  const hasChapter = selectedChapter != null && Number(selectedChapter) >= 1

  const actions = []
  if (hasVol) {
    actions.push({
      key: 'volume-review',
      label: '梳理本卷',
      icon: '📖',
      taskHint: 'review',
      prompt: '请梳理本卷整体节奏与冲突走向，指出薄弱处与改进建议。',
      disabled,
    })
    actions.push({
      key: 'volume-split',
      label: '将卷划分故事块（强烈建议）',
      icon: '🔄',
      taskHint: 'review',
      prompt: '请梳理本卷故事弧线，对当前卷进行分块设计，并给出分块理由。',
      disabled,
    })
    actions.push({
      key: 'volume-structure',
      label: '完善卷故事结构',
      icon: '🏗',
      taskHint: 'review',
      prompt: '我想调整本卷的分块设计（块数、各块章段与主题），请先分析现状并给出分块方案。',
      disabled,
    })
  }
  if (hasBlock) {
    actions.push({
      key: 'block-review',
      label: '规划后续剧情',
      icon: '🧱',
      taskHint: 'review',
      prompt: '请梳理本块剧情走向，指出节奏问题，并对后 3 章给出剧情建议。',
      disabled,
    })
    actions.push({
      key: 'block-design',
      label: '完善块故事',
      icon: '📝',
      taskHint: 'review',
      prompt: '请帮我完善当前块的块故事与块目标，说明与上一块的承接关系。',
      disabled,
    })
  }
  if (hasChapter) {
    actions.push({
      key: 'chapter-suggest',
      label: '本章建议',
      icon: '💡',
      taskHint: 'plan_patch',
      prompt: '我想完善本章剧情规划，请先帮我理清方向和关键节拍，再调用系统生成。',
      disabled,
    })
  }
  return actions
}

export function buildPlanEmptyHint({ volKey, blockIndex, selectedChapter }) {
  const hasVol = Boolean(String(volKey || '').trim())
  const hasBlock = blockIndex != null && Number(blockIndex) >= 0
  const hasChapter = selectedChapter != null && Number(selectedChapter) >= 1

  if (!hasVol) {
    return (
      <>
        <span className="agent-chat__empty-title">规划助手</span>
        请从左侧选择卷、块或章节。支持卷级审阅、分块设计、块内批量章规划与单章生成。
      </>
    )
  }
  if (!hasBlock) {
    return (
      <>
        <span className="agent-chat__empty-title">卷级规划</span>
        可新建卷、块、章剧情故事。梳理各卷节奏、调整分块结构。
      </>
    )
  }
  if (!hasChapter) {
    return (
      <>
        <span className="agent-chat__empty-title">块级规划</span>
        可完善块故事、批量规划章段。同卷内切换块不会丢失对话（卷内块级共享）；选中具体章节后进入章级会话。
      </>
    )
  }
  return (
    <>
      <span className="agent-chat__empty-title">章节规划</span>
      先讨论方向与节拍，确认后系统生成规划字段。同块内切换章节不会丢失对话记忆。
    </>
  )
}
