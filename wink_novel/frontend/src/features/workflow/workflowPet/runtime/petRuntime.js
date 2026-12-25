import { resolvePetAssetKey } from '../petConstants.js'

export const PET_RUNTIME_STATES = Object.freeze({
  IDLE: 'idle',
  BUSY: 'busy',
  DONE: 'done',
  ERROR: 'error',
})

export const PET_STATE_PRIORITY = Object.freeze({
  idle: 0,
  done: 20,
  busy: 50,
  error: 100,
})

export const PET_STATE_LABELS = Object.freeze({
  idle: '待命',
  busy: '工作中',
  done: '已完成',
  error: '需要处理',
})

const LEGACY_TO_RUNTIME = Object.freeze({
  thinking: 'busy',
  writing: 'busy',
  checking: 'busy',
  success: 'done',
  poke: 'idle',
})

function text(value, max = 160) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

export function normalizePetState(value, fallback = PET_RUNTIME_STATES.IDLE) {
  const raw = String(value || '').toLowerCase()
  const state = LEGACY_TO_RUNTIME[raw] || raw
  return Object.values(PET_RUNTIME_STATES).includes(state) ? state : fallback
}

export function stateFromTask(task = {}) {
  if (task.pet_state) return normalizePetState(task.pet_state)
  if (task.error || task.last_error || task.status === 'error') return PET_RUNTIME_STATES.ERROR

  if (task.running || task.status === 'running') return PET_RUNTIME_STATES.BUSY
  if (task.status === 'completed' || task.completed) return PET_RUNTIME_STATES.DONE
  return PET_RUNTIME_STATES.IDLE
}

export function normalizePipeline(pipeline) {
  if (!Array.isArray(pipeline)) return []
  return pipeline.slice(0, 12).map((item, index) => ({
    id: text(item?.id || `step-${index + 1}`, 48),
    label: text(item?.label || `步骤 ${index + 1}`, 36),
    detail: text(item?.detail, 120),
    status: ['pending', 'running', 'completed', 'error', 'skipped'].includes(item?.status)
      ? item.status
      : 'pending',
  }))
}

export function normalizeDesktopPetSnapshot(raw = {}) {
  const task = raw.active_task && typeof raw.active_task === 'object' ? raw.active_task : {}
  const state = stateFromTask(task)
  const progressRaw = task.progress && typeof task.progress === 'object' ? task.progress : {}
  const done = Math.max(0, Number(progressRaw.done) || 0)
  const total = Math.max(0, Number(progressRaw.total) || 0)
  const percent = total > 0
    ? Math.max(0, Math.min(100, Math.round((done / total) * 100)))
    : null

  return {
    bootId: text(raw.boot_id, 64),
    revision: Math.max(0, Number(raw.revision) || 0),
    emittedAt: text(raw.emitted_at, 40),
    connection: text(raw.connection || 'online', 20),
    pet: raw.pet && typeof raw.pet === 'object' ? raw.pet : {},
    task: {
      id: text(task.id, 120),
      novelName: text(task.novel_name, 80),
      taskName: text(task.task_name, 100),
      chapter: Number(task.current_chapter) || null,
      rangeStart: Number(task.start_chapter) || null,
      rangeEnd: Number(task.end_chapter) || null,
      state,
      stateLabel: PET_STATE_LABELS[state],
      running: Boolean(task.running),
      status: text(task.status || (task.running ? 'running' : 'idle'), 20),
      step: text(task.current_step, 80),
      nodeId: text(task.current_node_id, 80),
      nodeLabel: text(task.current_node_label, 80),
      message: text(task.stage_message || task.message, 180),
      outputPreview: text(task.output_preview, 220),
      outputChars: Math.max(0, Number(task.output_chars) || 0),
      error: text(task.error || task.last_error, 260),
      progress: {
        done,
        total,
        percent,
        indeterminate: progressRaw.indeterminate !== false && total <= 0,
      },
      pipeline: normalizePipeline(task.pipeline),
    },
  }
}

export function mergePetSnapshot(previous, incoming) {
  const next = normalizeDesktopPetSnapshot(incoming)
  if (!previous) return next
  if (next.bootId && next.bootId !== previous.bootId) return next
  if (next.revision && previous.revision && next.revision < previous.revision) return previous
  return next
}

export function choosePetAsset(pet = {}, state = PET_RUNTIME_STATES.IDLE) {
  const animations = pet.animations && typeof pet.animations === 'object' ? pet.animations : {}
  const images = pet.images && typeof pet.images === 'object' ? pet.images : {}
  const anim = resolvePetAssetKey(animations, state)
  const image = resolvePetAssetKey(images, state)
  return {
    animation: anim.value || null,
    image: typeof image.value === 'string' ? image.value : '',
  }
}

export function shouldAutonomousWalk(snapshot, preferences = {}) {
  if (preferences.allow_walk === false) return false
  const state = snapshot?.task?.state || PET_RUNTIME_STATES.IDLE
  return state === PET_RUNTIME_STATES.IDLE && snapshot?.connection !== 'offline'
}

export function accessiblePetAnnouncement(snapshot) {
  const task = snapshot?.task || {}
  const parts = [task.stateLabel || '待命']
  if (task.taskName) parts.push(task.taskName)
  if (task.message) parts.push(task.message)
  return parts.join(' · ')
}
