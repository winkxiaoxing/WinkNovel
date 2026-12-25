/** 快速插入弹层 — viewport 坐标，限制在画布或视口内 */

const POP_W = 340
const POP_H_EST = 380
const PAD = 12
const MIN_LIST_H = 160

export function clampQuickInsertPosition(clientX, clientY, boundsRect) {
  const rect = boundsRect || {
    left: 0,
    top: 0,
    width: typeof window !== 'undefined' ? window.innerWidth : 800,
    height: typeof window !== 'undefined' ? window.innerHeight : 600,
  }

  if (!rect.width || !rect.height) {
    return { x: clientX, y: clientY, maxHeight: POP_H_EST }
  }

  const halfW = Math.min(POP_W / 2, Math.max(0, rect.width / 2 - PAD))
  const maxH = Math.min(POP_H_EST, Math.max(MIN_LIST_H, rect.height - PAD * 2))

  const relX = clientX - rect.left
  const relY = clientY - rect.top

  const centerX = Math.max(PAD + halfW, Math.min(relX, rect.width - PAD - halfW))
  let top = Math.max(PAD, Math.min(relY + 10, rect.height - maxH - PAD))

  const maxHeight = Math.max(
    MIN_LIST_H,
    Math.min(maxH, rect.height - top - PAD),
  )

  return {
    x: rect.left + centerX,
    y: rect.top + top,
    maxHeight,
  }
}

export { POP_W, POP_H_EST, MIN_LIST_H }
