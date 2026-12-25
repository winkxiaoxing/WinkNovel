import { isGenerationSessionStartEvent } from './features/workflow/workflowNovelMode.js'

const STEP_META = {
  start: { label: '启动', tone: 'neutral' },
  write: { label: '写作', tone: 'write' },
  quality_check: { label: '质检', tone: 'check' },
  state_update: { label: '状态', tone: 'state' },
  volume_outline: { label: '卷纲', tone: 'outline' },
  block_outline: { label: '块纲', tone: 'outline' },
  chapter_rewrite: { label: '重写', tone: 'write' },
  chapter: { label: '完成', tone: 'done' },
  cancel: { label: '取消', tone: 'cancel' },
  logic_check: { label: '逻辑', tone: 'check' },
  refine: { label: '润色', tone: 'write' },
  interrupt_finalize: { label: '中断收尾', tone: 'state' },
  interrupt_finalize_start: { label: '中断收尾', tone: 'state' },
  interrupt_finalize_done: { label: '收尾完成', tone: 'done' },
  batch_start: { label: '批量启动', tone: 'neutral' },
  batch_done: { label: '批量结束', tone: 'done' },
  batch_cancel: { label: '批量停止', tone: 'cancel' },
  batch_abort: { label: '批量中止', tone: 'cancel' },
  batch_runtime: { label: '批量异常', tone: 'cancel' },
  cancel_rollback: { label: '回退', tone: 'cancel' },
  state_refresh_start: { label: '状态刷新', tone: 'state' },
  state_refresh_done: { label: '刷新完成', tone: 'done' },
  logic_recheck_start: { label: '重新检验', tone: 'check' },
  snapshot: { label: '快照', tone: 'state' },
  outline: { label: '大纲', tone: 'outline' },
  transform_agent: { label: '执行Agent', tone: 'write' },
  judge_agent: { label: '评审Agent', tone: 'check' },
  workflow: { label: '工作流', tone: 'write' },
}

/** Steps that open a brand-new run card. */
const RUN_OPEN_STEPS = new Set([
  'batch_start',
  'interrupt_finalize_start',
  'logic_recheck_start',
  'state_refresh_start',
])

/** Steps that end a batch scope (still belong to the same card). */
const BATCH_SCOPE_END_STEPS = new Set([
  'batch_done',
  'batch_abort',
  'batch_cancel',
])

/** Decorative / bookend steps — keep in raw log, hide from step pipeline. */
const PIPELINE_SKIP_STEPS = new Set([
  'batch_start',
  'batch_done',
  'batch_cancel',
  'interrupt_finalize_start',
  'interrupt_finalize_done',
  'state_refresh_start',
  'state_refresh_done',
  'logic_recheck_start',
  'start',
])

export const STATUS_LABEL = {
  success: '完成',
  error: '失败',
  running: '进行中',
  cancelled: '已取消',
  idle: '未完结',
}

export function formatClock(ts) {
  if (!ts) return ''
  try {
    const d = new Date(ts)
    if (Number.isNaN(d.getTime())) return String(ts).slice(11, 19)
    return d.toLocaleTimeString('zh-CN', { hour12: false })
  } catch {
    return String(ts).slice(11, 19)
  }
}

export function formatDuration(startTs, endTs) {
  if (!startTs || !endTs) return ''
  const a = new Date(startTs).getTime()
  const b = new Date(endTs).getTime()
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return ''
  const sec = Math.round((b - a) / 1000)
  if (sec < 60) return `${sec}s`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  if (m < 60) return s ? `${m}m ${s}s` : `${m}m`
  const h = Math.floor(m / 60)
  return `${h}h ${m % 60}m`
}

export function cleanSessionTitle(message = '') {
  return String(message)
    .replace(/^[─\s]+/, '')
    .replace(/[─\s]+$/, '')
    .trim() || '执行回合'
}

export function isCancelEntry(entry) {
  return entry?.type === 'error' && (
    entry?.step === 'cancel'
    || entry?.step === 'batch_abort'
    || entry?.step === 'batch_cancel'
  )
}

export function isHardError(entry) {
  return entry?.type === 'error' && !isCancelEntry(entry)
}

/** Decorative ── separators (for raw-log highlighting only). */
export function isSessionStart(entry) {
  if (!entry) return false
  const msg = entry.message
  return typeof msg === 'string' && msg.startsWith('──')
}

/**
 * Whether this entry opens a new run card.
 * Chapter `start` inside an active batch stays in the same card.
 * Must not treat workflow「开始」节点 step_done（step 也是 start）为新回合。
 */
export function isRunOpener(entry, { inBatch = false } = {}) {
  if (!entry || typeof entry !== 'object') return false
  const step = String(entry.step || '')
  if (RUN_OPEN_STEPS.has(step)) return true
  if (isGenerationSessionStartEvent(entry)) return !inBatch
  return false
}

function stepLabel(step) {
  if (!step) return '事件'
  return STEP_META[step]?.label || step
}

function stepTone(step) {
  return STEP_META[step]?.tone || 'neutral'
}

function isSuccessMarker(entry) {
  if (!entry) return false
  if (entry.type === 'done') return true
  const step = entry.step
  return step === 'batch_done'
    || step === 'interrupt_finalize_done'
    || step === 'state_refresh_done'
}

function entrySignature(entry) {
  return [
    entry?.ts || '',
    entry?.type || '',
    entry?.step || '',
    entry?.message || '',
    entry?.chapter_number ?? '',
  ].join('\u0001')
}

function deriveSessionStatus(entries, { isLive = false } = {}) {
  if (entries.some(isHardError)) return 'error'
  if (entries.some(isCancelEntry)) return 'cancelled'
  if (entries.some(isSuccessMarker)) return 'success'
  if (isLive) return 'running'
  return 'idle'
}

function titleFromBatchMessage(message = '') {
  const text = cleanSessionTitle(message)
  const range = text.match(/第(\d+)章至第(\d+)章/)
  if (!range) return text
  const [, a, b] = range
  if (a === b) return `批量生成第${a}章`
  return `批量生成第${a}–${b}章`
}

function resolveSessionTitle(entries, fallbackMessage) {
  const chapterDone = [...entries].reverse().find(
    (e) => e.type === 'done' && e.step === 'chapter' && e.message,
  )
  if (chapterDone?.message) return cleanSessionTitle(chapterDone.message)

  const finalizeDone = [...entries].reverse().find(
    (e) => e.step === 'interrupt_finalize_done' && e.message,
  )
  if (finalizeDone?.message) return cleanSessionTitle(finalizeDone.message)

  const batchStart = entries.find((e) => e.step === 'batch_start')
  if (batchStart?.message) return titleFromBatchMessage(batchStart.message)

  const start = entries.find((e) => isGenerationSessionStartEvent(e) && e.message)
  if (start?.message) return cleanSessionTitle(start.message)

  return cleanSessionTitle(fallbackMessage)
}

function buildSteps(entries) {
  const steps = []
  for (const entry of entries) {
    const step = entry.step || ''
    if (PIPELINE_SKIP_STEPS.has(step)) continue
    if (BATCH_SCOPE_END_STEPS.has(step)) continue
    if (step === 'cancel_rollback') continue

    const key = step || entry.type || 'event'
    const last = steps[steps.length - 1]
    if (last && last.key === key) {
      last.entries.push(entry)
      if (entry.type === 'step_done' || entry.type === 'done') last.status = 'done'
      else if (isHardError(entry)) last.status = 'error'
      else if (isCancelEntry(entry)) last.status = 'cancelled'
      else if (entry.type === 'progress' && (last.status === 'info' || last.status === 'active')) {
        last.status = 'active'
      }
      last.message = entry.message || last.message
      last.endTs = entry.ts || last.endTs
      continue
    }
    let status = 'info'
    if (entry.type === 'step_done' || entry.type === 'done') status = 'done'
    else if (isHardError(entry)) status = 'error'
    else if (isCancelEntry(entry)) status = 'cancelled'
    else if (entry.type === 'progress') status = 'active'
    steps.push({
      key,
      label: stepLabel(key),
      tone: stepTone(key),
      status,
      message: entry.message || '',
      startTs: entry.ts,
      endTs: entry.ts,
      entries: [entry],
      duration: '',
    })
  }
  return steps.map((step) => ({
    ...step,
    duration: formatDuration(step.startTs, step.endTs),
  }))
}

/** Stable-enough unique id; index disambiguates same-ts retries. */
function makeSessionId(entry, startIndex) {
  return [
    's',
    startIndex,
    entry?.ts || 't',
    entry?.step || 'x',
    entry?.type || 'e',
    String(entry?.message || '').slice(0, 48),
  ].join('|')
}

export function groupExecutionLogs(logs = [], { running = false } = {}) {
  const sessions = []
  let current = null
  let currentStartIndex = 0
  let inBatch = false
  let seen = null

  const pushCurrent = () => {
    if (!current) return
    sessions.push(current)
    current = null
    inBatch = false
    seen = null
  }

  for (let i = 0; i < logs.length; i++) {
    const entry = logs[i]
    if (!entry || typeof entry !== 'object') continue

    const sig = entrySignature(entry)
    const open = isRunOpener(entry, { inBatch })
    // Poll overlap can re-append lines already in this card; keep run openers so same-second retries still split.
    if (seen?.has(sig) && !open) continue

    if (open || !current) {
      // Same batch_start fingerprint while still in that batch → treat as poll dup, don't split card
      if (
        current
        && entry.step === 'batch_start'
        && current.batchFp
        && current.batchFp === `${entry.ts || ''}\u0001${entry.message || ''}`
      ) {
        seen?.add(sig)
        continue
      }
      pushCurrent()
      currentStartIndex = i
      inBatch = entry.step === 'batch_start'
      seen = new Set([sig])
      current = {
        id: makeSessionId(entry, currentStartIndex),
        titleSeed: entry.message,
        startTs: entry.ts,
        endTs: entry.ts,
        entries: [entry],
        chapterNumber: entry.chapter_number ?? null,
        batchFp: entry.step === 'batch_start'
          ? `${entry.ts || ''}\u0001${entry.message || ''}`
          : '',
      }
      continue
    }

    seen.add(sig)
    current.entries.push(entry)
    current.endTs = entry.ts || current.endTs
    if (entry.chapter_number != null && current.chapterNumber == null) {
      current.chapterNumber = entry.chapter_number
    }
    if (BATCH_SCOPE_END_STEPS.has(entry.step)) {
      inBatch = false
    }
  }
  pushCurrent()

  return sessions.map((session, idx) => {
    const isLast = idx === sessions.length - 1
    const status = deriveSessionStatus(session.entries, { isLive: running && isLast })
    const steps = buildSteps(session.entries)
    if (running && isLast) {
      const liveStep = [...steps].reverse().find((s) => s.status === 'active')
      if (liveStep) liveStep.status = 'running'
    }
    const errorCount = session.entries.filter(isHardError).length
    return {
      id: session.id,
      title: resolveSessionTitle(session.entries, session.titleSeed),
      startTs: session.startTs,
      endTs: session.endTs,
      duration: formatDuration(session.startTs, session.endTs),
      chapterNumber: session.chapterNumber,
      status,
      steps,
      entries: session.entries,
      errorCount,
      eventCount: session.entries.length,
      index: idx + 1,
    }
  })
}

export function summarizeExecutionLogs(sessions, running = false) {
  const total = sessions.length
  let success = 0
  let error = 0
  let events = 0
  for (const s of sessions) {
    events += s.eventCount
    if (s.status === 'success') success += 1
    else if (s.status === 'error') error += 1
  }
  const latest = sessions.length ? sessions[sessions.length - 1] : null
  return { total, success, error, events, latest, running }
}
