import test from 'node:test'
import assert from 'node:assert/strict'

import {
  motionDuration,
  nextAutonomousAction,
  nextWalkPosition,
  pickWanderMoveAxis,
  resolvePetBehavior,
  verticalMotionKey,
} from './petBehavior.js'

test('dragging plays walk while pointer moves the pet', () => {
  const result = resolvePetBehavior({ taskState: 'error', dragging: true, autonomous: 'stand' })
  assert.equal(result.layer, 'dragging')
  assert.equal(result.animationState, 'walk')
  assert.equal(result.canWalk, false)
})

test('click gestures keep idle animation (no react strip)', () => {
  const result = resolvePetBehavior({ taskState: 'idle', interaction: 'click' })
  assert.equal(result.layer, 'interaction')
  assert.equal(result.animationState, 'idle')
  assert.equal(result.canWalk, false)
})

test('workflow work wins over autonomous walking', () => {
  const result = resolvePetBehavior({ taskState: 'busy', autonomous: 'walk' })
  assert.equal(result.action, 'busy')
  assert.equal(result.canWalk, false)
})

test('reduced motion disables autonomous walking', () => {
  const result = resolvePetBehavior({ taskState: 'idle', autonomous: 'walk', reducedMotion: true })
  assert.equal(result.action, 'stand')
  assert.equal(result.canWalk, false)
})

test('autonomous selection respects walk probability (default 70%)', () => {
  assert.equal(nextAutonomousAction(0.69, 0.7), 'walk')
  assert.equal(nextAutonomousAction(0.7, 0.7), 'stand')
  assert.equal(nextAutonomousAction(0.49, 0.5), 'walk')
  assert.equal(nextAutonomousAction(0.5, 0.5), 'stand')
  assert.equal(nextAutonomousAction(0.99, 1), 'walk')
  assert.equal(nextAutonomousAction(0.01, 0), 'stand')
})

test('duration follows frame metadata', () => {
  assert.equal(motionDuration({ frames: 6, fps: 6 }, 999), 1120)
  assert.equal(motionDuration(null, 1800), 1800)
})

test('in-page walk turns around at edges', () => {
  const left = nextWalkPosition({ x: 12, y: 40, direction: -1, width: 100, viewportWidth: 400 })
  assert.equal(left.direction, 1)
  assert.equal(left.x, 12)
  const right = nextWalkPosition({ x: 287, y: 40, direction: 1, width: 100, viewportWidth: 400 })
  assert.equal(right.direction, -1)
  assert.equal(right.x, 288)
})

test('pickWanderMoveAxis respects preference', () => {
  assert.equal(pickWanderMoveAxis('horizontal', 0.9), 'x')
  assert.equal(pickWanderMoveAxis('vertical', 0.1), 'y')
  assert.equal(pickWanderMoveAxis('both', 0.4), 'x')
  assert.equal(pickWanderMoveAxis('both', 0.6), 'y')
})

test('verticalMotionKey maps screen y direction', () => {
  assert.equal(verticalMotionKey(-1), 'rise')
  assert.equal(verticalMotionKey(1), 'fall')
  assert.equal(verticalMotionKey(0), 'fall')
})

test('vertical roam uses rise/fall strips, idle when missing', () => {
  const rise = resolvePetBehavior({
    taskState: 'idle',
    autonomous: 'rise',
    moveAxis: 'y',
    moveDir: -1,
    hasRiseAnimation: true,
  })
  assert.equal(rise.animationState, 'rise')
  assert.equal(rise.canWalk, true)

  const fall = resolvePetBehavior({
    taskState: 'idle',
    autonomous: 'fall',
    moveAxis: 'y',
    moveDir: 1,
    hasFallAnimation: true,
  })
  assert.equal(fall.animationState, 'fall')

  const legacy = resolvePetBehavior({
    taskState: 'idle',
    autonomous: 'rise',
    moveAxis: 'y',
    moveDir: -1,
    hasClimbAnimation: true,
  })
  assert.equal(legacy.animationState, 'climb')

  const missing = resolvePetBehavior({
    taskState: 'idle',
    autonomous: 'rise',
    moveAxis: 'y',
    moveDir: -1,
  })
  assert.equal(missing.animationState, 'idle')
  assert.equal(missing.canWalk, true)
})

test('vertical walk bounces at top and bottom', () => {
  const up = nextWalkPosition({
    x: 40, y: 12, direction: -1, axis: 'y', width: 100, height: 140, viewportWidth: 400, viewportHeight: 400,
  })
  assert.equal(up.direction, 1)
  assert.equal(up.y, 12)
  assert.equal(up.axis, 'y')
  const down = nextWalkPosition({
    x: 40, y: 248, direction: 1, axis: 'y', width: 100, height: 140, viewportWidth: 400, viewportHeight: 400,
  })
  assert.equal(down.direction, -1)
  assert.equal(down.y, 248)
})
