import { PET_RUNTIME_STATES } from './petRuntime.js'

export const BEHAVIOR_PRIORITY = Object.freeze({
  autonomous: 10,
  interaction: 30,
  success: 50,
  work: 70,
  error: 90,
  dragging: 100,
})

/**
 * 根据漫游轴向偏好，抽一次本趟移动轴向。
 * @returns {'x'|'y'}
 */
export function pickWanderMoveAxis(wanderAxis = 'both', random = Math.random()) {
  const mode = String(wanderAxis || 'both').toLowerCase()
  if (mode === 'vertical') return 'y'
  if (mode === 'horizontal') return 'x'
  return random < 0.5 ? 'x' : 'y'
}

/** 垂直方向：屏幕坐标 y 增大为下（fall），减小为上（rise）。 */
export function verticalMotionKey(moveDir = 1) {
  return Number(moveDir) < 0 ? 'rise' : 'fall'
}

export function resolvePetBehavior({
  taskState = PET_RUNTIME_STATES.IDLE,
  dragging = false,
  interaction = '',
  autonomous = 'stand',
  moveAxis = 'x',
  moveDir = 1,
  reducedMotion = false,
  hasRiseAnimation = false,
  hasFallAnimation = false,
  hasClimbAnimation = false,
} = {}) {
  // 拖拽时播奔跑帧（Codex 风格），位置由指针驱动，不走自主漫步。
  if (dragging) {
    return { layer: 'dragging', action: 'drag', animationState: 'walk', canWalk: false, priority: BEHAVIOR_PRIORITY.dragging }
  }
  if (taskState === PET_RUNTIME_STATES.ERROR) {
    return { layer: 'error', action: 'error', animationState: 'error', canWalk: false, priority: BEHAVIOR_PRIORITY.error }
  }
  if (taskState === PET_RUNTIME_STATES.BUSY) {
    return { layer: 'work', action: 'busy', animationState: 'busy', canWalk: false, priority: BEHAVIOR_PRIORITY.work }
  }
  if (taskState === PET_RUNTIME_STATES.DONE) {
    return { layer: 'success', action: 'celebrate', animationState: 'done', canWalk: false, priority: BEHAVIOR_PRIORITY.success }
  }
  if (interaction) {
    const isClick = ['poke', 'click', 'press', 'react'].includes(interaction)
    return {
      layer: 'interaction',
      action: interaction,
      animationState: isClick ? 'idle' : interaction,
      canWalk: false,
      priority: BEHAVIOR_PRIORITY.interaction,
    }
  }
  const action = reducedMotion ? 'stand' : (autonomous || 'stand')
  const movingKeys = new Set(['walk', 'rise', 'fall', 'climb'])
  const isMoving = !reducedMotion && movingKeys.has(action)
  let animationState = 'idle'
  if (isMoving) {
    if (moveAxis === 'y') {
      const key = verticalMotionKey(moveDir)
      if (key === 'rise' && (hasRiseAnimation || hasClimbAnimation)) animationState = hasRiseAnimation ? 'rise' : 'climb'
      else if (key === 'fall' && (hasFallAnimation || hasClimbAnimation)) animationState = hasFallAnimation ? 'fall' : 'climb'
      else animationState = 'idle' // 无上下素材时只飘移，不播侧跑
    } else {
      animationState = 'walk'
    }
  }
  return {
    layer: 'autonomous',
    action: isMoving ? (animationState === 'idle' ? 'walk' : animationState) : action,
    animationState,
    canWalk: isMoving,
    moveAxis: isMoving ? (moveAxis === 'y' ? 'y' : 'x') : 'x',
    moveDir: Number(moveDir) < 0 ? -1 : 1,
    priority: BEHAVIOR_PRIORITY.autonomous,
  }
}

/** @deprecated use resolvePetBehavior */
export const resolveDesktopPetBehavior = resolvePetBehavior

/** 空闲决策：按 walkProbability（0–1）决定是否开跑，默认 70%。 */
export function nextAutonomousAction(random = Math.random(), walkProbability = 0.7) {
  const p = Math.max(0, Math.min(1, Number(walkProbability)))
  if (!Number.isFinite(p)) return Math.random() < 0.7 ? 'walk' : 'stand'
  return random < p ? 'walk' : 'stand'
}

export function nextIdleGesture(random = Math.random()) {
  return random < 0.7 ? 'stand' : 'stand'
}

export function motionDuration(animation, fallbackMs = 1800) {
  const frames = Math.max(1, Math.min(24, Number(animation?.frames || animation?.columns) || 1))
  const fps = Math.max(1, Math.min(20, Number(animation?.fps) || 6))
  if (frames <= 1) return Math.max(500, Math.min(6000, Number(fallbackMs) || 1800))
  return Math.max(650, Math.min(6000, Math.round((frames / fps) * 1000 + 120)))
}

/**
 * 页面内漫步一步：axis='x' 左右撞边掉头；axis='y' 上下撞边掉头。
 */
export function nextWalkPosition({
  x,
  y,
  direction = 1,
  axis = 'x',
  speed = 1,
  width = 120,
  height = 140,
  viewportWidth = 1280,
  viewportHeight = 720,
  gap = 12,
  topGap = null,
  deltaMs = 50,
} = {}) {
  const baseStep = Math.max(0.8, Math.min(4.2, 1.6 * Math.max(0.25, Number(speed) || 1)))
  const step = baseStep * Math.max(10, Math.min(125, Number(deltaMs) || 50)) / 50
  let nextDirection = Number(direction) < 0 ? -1 : 1
  const minY = Math.max(gap, topGap == null ? gap : Number(topGap) || gap)
  const maxX = Math.max(gap, Number(viewportWidth) - Number(width) - gap)
  const maxY = Math.max(minY, Number(viewportHeight) - Number(height) - gap)
  const moveAxis = axis === 'y' ? 'y' : 'x'

  if (moveAxis === 'y') {
    let nextY = Number(y) + step * nextDirection
    if (nextY <= minY) {
      nextY = minY
      nextDirection = 1
    } else if (nextY >= maxY) {
      nextY = maxY
      nextDirection = -1
    }
    const nextX = Math.round(Math.min(maxX, Math.max(gap, Number(x) || gap)))
    return {
      x: nextX,
      y: Math.round(nextY * 100) / 100,
      direction: nextDirection,
      axis: 'y',
    }
  }

  let nextX = Number(x) + step * nextDirection
  if (nextX <= gap) {
    nextX = gap
    nextDirection = 1
  } else if (nextX >= maxX) {
    nextX = maxX
    nextDirection = -1
  }
  const nextY = Math.round(Math.min(maxY, Math.max(minY, Number(y) || minY)))
  return {
    x: Math.round(nextX * 100) / 100,
    y: nextY,
    direction: nextDirection,
    axis: 'x',
  }
}
