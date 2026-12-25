export const CHAPTER_WRITE_MODES = {
  traditional: 'traditional',
  workflow: 'workflow',
}

export function parseChapterWriteMode(value) {
  return String(value || '').trim() === CHAPTER_WRITE_MODES.workflow
    ? CHAPTER_WRITE_MODES.workflow
    : CHAPTER_WRITE_MODES.traditional
}

export async function commitChapterWriteMode({
  novelName,
  mode,
  saveMode,
  storage = null,
}) {
  const key = String(novelName || '').trim()
  if (!key) throw new Error('小说名称为空，无法保存写作模式')
  if (typeof saveMode !== 'function') throw new Error('写作模式保存服务不可用')
  const normalized = parseChapterWriteMode(mode)
  const response = await saveMode(key, normalized)
  const confirmed = parseChapterWriteMode(response?.data?.write_mode)
  if (confirmed !== normalized) {
    throw new Error('服务端未确认本次写作模式切换')
  }
  storage?.setItem?.(`wink.chapterWriteMode.${key}`, confirmed)
  return confirmed
}

/**
 * 识别「章节生成会话」起点，而非工作流「开始」节点完成事件。
 *
 * 后端会同时发出：
 * - progress + step=start +「── 开始生成…」→ 真正的生成会话横幅
 * - step_done + step=start + workflow_node → 画布「开始」节点跑完
 * 二者 step 都是 start；若混用，第一个节点一结束就会被当成新会话并清空画布。
 */
export function isGenerationSessionStartEvent(event) {
  if (!event || typeof event !== 'object') return false
  const message = String(event.message || '')
  if (message.startsWith('── 开始生成') || message.startsWith('── 试运行')) return true
  const step = String(event.step || '')
  const type = String(event.type || '')
  // 仅 progress 横幅；step_done 属于节点完成，绝不能当地会话边界
  if (step === 'start' && type === 'progress' && !String(event.workflow_node || '').trim()) {
    return true
  }
  return false
}

function isWorkflowSessionCloser(event) {
  const type = String(event?.type || '')
  const step = String(event?.step || '')
  const message = String(event?.message || '')
  return type === 'done'
    || step === 'done'
    || step === 'logic_recheck_start'
    || step === 'state_refresh_start'
    || message.startsWith('── 手动')
    || message.startsWith('── 章节打断后处理')
    || message.includes('批量任务结束')
    || message.startsWith('── 用户已停止')
}

/**
 * 从日志中切出当前生成会话。
 * 横幅被显示缓冲截断时，回退到「上一会话结束点之后」，避免把历史 run 灌进画布。
 */
export function sliceWorkflowGenerationRun(events = []) {
  const list = Array.isArray(events) ? events : []
  if (!list.length) return { slice: [], startEvent: null, hasBanner: false }

  let lastStart = -1
  for (let i = 0; i < list.length; i += 1) {
    if (isGenerationSessionStartEvent(list[i])) lastStart = i
  }
  if (lastStart >= 0) {
    return {
      slice: list.slice(lastStart),
      startEvent: list[lastStart],
      hasBanner: true,
    }
  }

  let afterCloser = 0
  for (let i = 0; i < list.length; i += 1) {
    if (isWorkflowSessionCloser(list[i])) afterCloser = i + 1
  }
  return {
    slice: list.slice(afterCloser),
    startEvent: null,
    hasBanner: false,
  }
}

function sliceHasWorkflowIdentity(events) {
  return events.some((event) => (
    Boolean(String(event?.workflow_id || '').trim())
    || Boolean(String(event?.workflow_node || '').trim())
  ))
}

/** 当前运行片段中是否存在工作流节点信号；历史运行不应影响新的传统写作。 */
export function hasActiveWorkflowRunSignal(running, logs = []) {
  if (!running || !Array.isArray(logs) || !logs.length) return false
  const { slice, hasBanner } = sliceWorkflowGenerationRun(logs)
  if (!slice.length) return false

  if (hasBanner) {
    const sessionClosed = slice.some((event, index) => (
      index > 0 && isWorkflowSessionCloser(event)
    ))
    if (sessionClosed) return false
    return sliceHasWorkflowIdentity(slice)
  }

  // 横幅已截断：切片已是 closer 之后；只要还有工作流身份即视为进行中
  return sliceHasWorkflowIdentity(slice)
}

const NOVEL_WORKFLOW_EVENT_TYPES = new Set(['progress', 'delta', 'step_done', 'error', 'done'])

/**
 * 仅同步真正带工作流身份的日志。
 * Agent 手动「状态更新 / 逻辑检验 / 润色」也会写 state_update、quality_check、refine 等 step，
 * 但没有 workflow_id / workflow_node；若按 step 名匹配，会误激活上一轮画布节点并驱动桌宠。
 */
export function isNovelWorkflowLogEvent(ev) {
  const t = String(ev?.type || '')
  if (!NOVEL_WORKFLOW_EVENT_TYPES.has(t)) return false
  return Boolean(String(ev?.workflow_id || '').trim() || String(ev?.workflow_node || '').trim())
}
