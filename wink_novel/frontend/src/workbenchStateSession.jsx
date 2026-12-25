/** 状态追踪工作台 Agent 会话：按卷存储，与正文/规划/记忆会话隔离 */

export function resolveStateSessionTarget(volKey) {
  const vk = String(volKey || '').trim()
  if (!vk) return null
  return { volKey: vk }
}

export function stateSessionMemoryKey(novelName, target) {
  if (!novelName || !target?.volKey) return ''
  return `${novelName}:state:vol:${target.volKey}`
}

export function stateSessionApiParams(target) {
  if (!target?.volKey) return {}
  return { vol_key: target.volKey }
}

export function buildStateSessionSaveBody(target, sessionPayload) {
  if (!target) return sessionPayload
  return { vol_key: target.volKey, ...sessionPayload }
}

export function buildStateEmptyHint({ volKey, focusChapter }) {
  if (!volKey) {
    return (
      <>
        <span className="agent-chat__empty-title">状态追踪助手</span>
        请从左侧卷宗选择卷/章，或点击中间栏章节行后再对话。
      </>
    )
  }
  return (
    <>
      <span className="agent-chat__empty-title">状态追踪助手</span>
      {focusChapter
        ? `当前卷 · 焦点第 ${focusChapter} 章。审阅/补录前须本章已写正文且已执行状态更新；实体卡片请去记忆系统页。`
        : '选择章节后，可审阅/补录本章剧情追踪（须已写正文且已状态更新）；实体信息请去记忆系统页。'}
    </>
  )
}
