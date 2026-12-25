/** Figma-style snap alignment for canvas node drag */

const DEFAULT_NODE_W = 260
const DEFAULT_NODE_H = 168
export const SNAP_THRESHOLD = 12
export const SNAP_STACK_GAP = 40
const GUIDE_PAD = 28

function nodeSize(node) {
  return {
    w: node.width || node.measured?.width || DEFAULT_NODE_W,
    h: node.height || node.measured?.height || DEFAULT_NODE_H,
  }
}

function bounds(node) {
  const { w, h } = nodeSize(node)
  const x = node.position?.x ?? 0
  const y = node.position?.y ?? 0
  return {
    id: node.id,
    left: x,
    right: x + w,
    top: y,
    bottom: y + h,
    centerX: x + w / 2,
    centerY: y + h / 2,
    w,
    h,
  }
}

function buildVerticalGuide(drag, ob, pos) {
  return {
    orientation: 'v',
    pos,
    y1: Math.min(drag.top, ob.top) - GUIDE_PAD,
    y2: Math.max(drag.bottom, ob.bottom) + GUIDE_PAD,
  }
}

function buildHorizontalGuide(drag, ob, pos) {
  return {
    orientation: 'h',
    pos,
    x1: Math.min(drag.left, ob.left) - GUIDE_PAD,
    x2: Math.max(drag.right, ob.right) + GUIDE_PAD,
  }
}

/**
 * @param {{ draggingNode: object, otherNodes: object[], threshold?: number, stackGap?: number }}
 * @returns {{ position: { x: number, y: number }, guides: Array<object> }}
 */
export function computeSnap({
  draggingNode,
  otherNodes,
  threshold = SNAP_THRESHOLD,
  stackGap = SNAP_STACK_GAP,
}) {
  const drag = bounds(draggingNode)
  let snapX = drag.left
  let snapY = drag.top
  let bestDx = threshold + 1
  let bestDy = threshold + 1
  let guideX = null
  let guideY = null

  for (const other of otherNodes) {
    if (other.id === draggingNode.id) continue
    const ob = bounds(other)

    const xCandidates = [
      { dv: drag.left, ov: ob.left, snap: ob.left, guidePos: ob.left },
      { dv: drag.centerX, ov: ob.centerX, snap: ob.centerX - drag.w / 2, guidePos: ob.centerX },
      { dv: drag.right, ov: ob.right, snap: ob.right - drag.w, guidePos: ob.right },
      { dv: drag.left, ov: ob.right, snap: ob.right, guidePos: ob.right },
      { dv: drag.right, ov: ob.left, snap: ob.left - drag.w, guidePos: ob.left },
    ]

    for (const c of xCandidates) {
      const dx = Math.abs(c.dv - c.ov)
      if (dx <= threshold && dx < bestDx) {
        bestDx = dx
        snapX = c.snap
        guideX = buildVerticalGuide(drag, ob, c.guidePos)
      }
    }

    const belowTop = ob.bottom + stackGap
    const aboveTop = ob.top - stackGap - drag.h

    const yCandidates = [
      { dv: drag.top, ov: ob.top, snap: ob.top, guidePos: ob.top },
      { dv: drag.centerY, ov: ob.centerY, snap: ob.centerY - drag.h / 2, guidePos: ob.centerY },
      { dv: drag.bottom, ov: ob.bottom, snap: ob.bottom - drag.h, guidePos: ob.bottom },
      { dv: drag.top, ov: belowTop, snap: belowTop, guidePos: belowTop },
      { dv: drag.bottom, ov: ob.top, snap: ob.top - drag.h, guidePos: ob.top },
      { dv: drag.top, ov: aboveTop, snap: aboveTop, guidePos: ob.top - stackGap },
    ]

    for (const c of yCandidates) {
      const dy = Math.abs(c.dv - c.ov)
      if (dy <= threshold && dy < bestDy) {
        bestDy = dy
        snapY = c.snap
        guideY = buildHorizontalGuide(drag, ob, c.guidePos)
      }
    }
  }

  const guides = [guideX, guideY].filter(Boolean)

  return {
    position: { x: snapX, y: snapY },
    guides,
  }
}
