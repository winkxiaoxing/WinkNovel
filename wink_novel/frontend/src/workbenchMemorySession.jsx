/** 记忆系统工作台 Agent 会话：全书共享，不按实体隔离 */

export function resolveMemorySessionTarget(novelName) {
  const name = String(novelName || '').trim()
  if (!name) return null
  return { scope: 'memory' }
}

export function memorySessionMemoryKey(novelName, target) {
  if (!novelName || !target) return ''
  return `${novelName}:memory:global`
}

export function memorySessionApiParams() {
  return {}
}

export function buildMemorySessionSaveBody(_target, sessionPayload) {
  return sessionPayload
}

export function buildMemoryEmptyHint({ entityCard, entityType }) {
  if (!entityCard) {
    return (
      <>
        <span className="agent-chat__empty-title">状态维护助手</span>
        在此补全/修正实体卡片、查一致性或刷新全书状态。章节状态追踪请去状态追踪页。对话全局共享。
      </>
    )
  }
  const typeLabel = entityType === 'characters' ? '角色'
    : entityType === 'locations' ? '地点'
      : entityType === 'items' ? '物品'
        : entityType === 'factions' ? '阵营' : '实体'
  return (
    <>
      <span className="agent-chat__empty-title">状态维护助手</span>
      {`当前${typeLabel}：${entityCard.name || '未命名'}。点「补全当前实体」流式分析；正文范围可在输入框上方切换（出场章+前N章）。`}
    </>
  )
}
