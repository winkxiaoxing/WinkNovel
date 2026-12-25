import { useEffect, useMemo, useRef, useState } from 'react'

import { normalizeActivityPreferences } from '../petConstants'
import { choosePetAsset } from './petRuntime'
import {
  motionDuration,
  nextAutonomousAction,
  nextWalkPosition,
  pickWanderMoveAxis,
  resolvePetBehavior,
  verticalMotionKey,
} from './petBehavior'

const MOVING = new Set(['walk', 'rise', 'fall'])

/**
 * 项目内悬浮宠：空闲站立 / 左右跑 / 上移 / 下移。
 * onActionChange(action, meta) — 开跑/到站时可绑定说话等副作用。
 */
export default function useWorkflowPetActivity({
  enabled = false,
  taskState = 'idle',
  dragging = false,
  interaction = '',
  petConfig = {},
  fabPos = { x: 18, y: 18 },
  setFabPos,
  petSizeHint = { width: 128, height: 220 },
  onActionChange,
}) {
  const [autonomous, setAutonomous] = useState('stand')
  const [facing, setFacing] = useState(1)
  const [moveAxis, setMoveAxis] = useState('x')
  const [moveDir, setMoveDir] = useState(1)
  const [celebrating, setCelebrating] = useState(false)
  const prefs = useMemo(
    () => normalizeActivityPreferences(petConfig.activity_preferences || petConfig.desktop_preferences),
    [petConfig.activity_preferences, petConfig.desktop_preferences],
  )
  const fabPosRef = useRef(fabPos)
  const hasMadeIdleDecisionRef = useRef(false)
  const wasWalkingRef = useRef(false)
  const onActionChangeRef = useRef(onActionChange)
  onActionChangeRef.current = onActionChange
  fabPosRef.current = fabPos

  const anims = useMemo(
    () => petConfig.animations || {},
    [petConfig.animations],
  )
  const hasRiseAnimation = Boolean(anims.rise?.file)
  const hasFallAnimation = Boolean(anims.fall?.file)
  const hasClimbAnimation = Boolean(anims.climb?.file)

  useEffect(() => {
    if (taskState !== 'done' && taskState !== 'success') {
      setCelebrating(false)
      return undefined
    }
    setCelebrating(true)
    const timer = window.setTimeout(() => setCelebrating(false), 1800)
    return () => window.clearTimeout(timer)
  }, [taskState])

  const behaviorState = (taskState === 'done' || taskState === 'success') && !celebrating
    ? 'idle'
    : (taskState === 'success' ? 'done' : taskState)

  useEffect(() => {
    if (!enabled || behaviorState !== 'idle' || prefs.reduced_motion || interaction || dragging) {
      if (!dragging) {
        if (wasWalkingRef.current) {
          wasWalkingRef.current = false
          onActionChangeRef.current?.('stand', { reason: 'interrupt', facing, moveAxis })
        }
        setAutonomous('stand')
      }
      if (!enabled || behaviorState !== 'idle') hasMadeIdleDecisionRef.current = false
      return undefined
    }
    if (prefs.position_locked || prefs.allow_walk === false) {
      if (MOVING.has(autonomous)) {
        wasWalkingRef.current = false
        setAutonomous('stand')
        onActionChangeRef.current?.('stand', { reason: 'locked', facing, moveAxis })
      }
      return undefined
    }
    if (MOVING.has(autonomous)) {
      wasWalkingRef.current = true
      const boutMs = Math.max(
        2800,
        Math.min(20000, Math.round((Number(prefs.walk_bout_sec) || 5) * 1000)),
      )
      const animKey = moveAxis === 'y'
        ? (verticalMotionKey(moveDir) === 'rise'
          ? (anims.rise?.file ? 'rise' : (anims.climb?.file ? 'climb' : 'idle'))
          : (anims.fall?.file ? 'fall' : (anims.climb?.file ? 'climb' : 'idle')))
        : 'walk'
      const animMs = motionDuration(anims[animKey] || anims.walk, boutMs)
      const timer = window.setTimeout(() => {
        wasWalkingRef.current = false
        setAutonomous('stand')
        onActionChangeRef.current?.('stand', { reason: 'arrive', facing, moveAxis })
      }, Math.max(boutMs, animMs))
      return () => window.clearTimeout(timer)
    }
    const baseDelay = Math.max(3000, Number(prefs.wander_interval_sec || 12) * 1000)
    const delay = hasMadeIdleDecisionRef.current ? baseDelay : 1000
    const timer = window.setTimeout(() => {
      hasMadeIdleDecisionRef.current = true
      const probability = Math.max(0, Math.min(1, (Number(prefs.walk_probability) || 70) / 100))
      const nextAction = nextAutonomousAction(Math.random(), probability)
      if (nextAction === 'walk') {
        const axis = pickWanderMoveAxis(prefs.wander_axis)
        const nextDir = Math.random() < 0.5 ? -1 : 1
        setMoveAxis(axis)
        setMoveDir(nextDir)
        setFacing(nextDir)
        wasWalkingRef.current = true
        const nextAuto = axis === 'y' ? verticalMotionKey(nextDir) : 'walk'
        setAutonomous(nextAuto)
        onActionChangeRef.current?.('walk', {
          reason: 'wander',
          facing: nextDir,
          moveAxis: axis,
          motion: nextAuto,
        })
      } else {
        setAutonomous('stand')
      }
    }, delay)
    return () => window.clearTimeout(timer)
  }, [
    enabled,
    behaviorState,
    prefs.reduced_motion,
    prefs.wander_interval_sec,
    prefs.position_locked,
    prefs.allow_walk,
    prefs.walk_probability,
    prefs.walk_bout_sec,
    prefs.wander_axis,
    autonomous,
    interaction,
    dragging,
    facing,
    moveAxis,
    moveDir,
    anims,
  ])

  // 上下移撞边掉头时，同步切换 rise ↔ fall
  useEffect(() => {
    if (!MOVING.has(autonomous) || moveAxis !== 'y') return
    const next = verticalMotionKey(moveDir)
    if (autonomous !== next) setAutonomous(next)
  }, [autonomous, moveAxis, moveDir])

  const behavior = useMemo(() => resolvePetBehavior({
    taskState: behaviorState,
    dragging,
    interaction,
    autonomous,
    moveAxis,
    moveDir,
    reducedMotion: prefs.reduced_motion,
    hasRiseAnimation,
    hasFallAnimation,
    hasClimbAnimation,
  }), [
    behaviorState, dragging, interaction, autonomous, moveAxis, moveDir,
    prefs.reduced_motion, hasRiseAnimation, hasFallAnimation, hasClimbAnimation,
  ])

  const canWalk = Boolean(
    enabled
    && behavior.canWalk
    && prefs.allow_walk !== false
    && !prefs.position_locked
    && !prefs.reduced_motion
    && !dragging
    && typeof setFabPos === 'function',
  )

  useEffect(() => {
    if (!canWalk) return undefined
    let raf = 0
    let last = 0
    const tick = (now) => {
      if (!last) last = now
      const deltaMs = Math.max(1, Math.min(100, now - last))
      last = now
      const current = fabPosRef.current
      const next = nextWalkPosition({
        x: current.x,
        y: current.y,
        direction: moveDir,
        axis: moveAxis,
        speed: prefs.speed,
        width: petSizeHint.width,
        height: petSizeHint.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        topGap: 96,
        deltaMs,
      })
      setMoveDir(next.direction)
      setFacing(next.direction)
      setFabPos({ x: next.x, y: next.y })
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(raf)
  }, [canWalk, moveDir, moveAxis, prefs.speed, petSizeHint.width, petSizeHint.height, setFabPos])

  useEffect(() => {
    if (!dragging) return undefined
    let lastX = fabPosRef.current.x
    let lastY = fabPosRef.current.y
    const id = window.setInterval(() => {
      const x = fabPosRef.current.x
      const y = fabPosRef.current.y
      const dx = x - lastX
      const dy = y - lastY
      if (Math.abs(dx) >= Math.abs(dy) && Math.abs(dx) > 2) {
        setFacing(dx > 0 ? 1 : -1)
      } else if (Math.abs(dy) > 2) {
        setFacing(dy > 0 ? 1 : -1)
      }
      lastX = x
      lastY = y
    }, 50)
    return () => window.clearInterval(id)
  }, [dragging])

  const asset = useMemo(
    () => choosePetAsset(petConfig, behavior.animationState),
    [petConfig, behavior.animationState],
  )

  return {
    prefs,
    behavior,
    autonomous,
    setAutonomous,
    facing,
    setFacing,
    moveAxis,
    moveDir,
    displayAnimation: asset.animation,
    displayImage: asset.image,
    motionDuration,
  }
}
