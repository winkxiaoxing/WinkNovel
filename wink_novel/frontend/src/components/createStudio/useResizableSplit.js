import { useCallback, useEffect, useRef, useState } from 'react'

const BODY_RESIZE_CLASS = 'outline-split-resizing'

/**
 * 左右分栏拖拽比例（fr 单位，左侧占比）
 */
export function useResizableSplit({
  storageKey = '',
  defaultLeftFr = 1,
  defaultRightFr = 1.2,
  minLeftPx = 300,
  minRightPx = 360,
  disabled = false,
}) {
  const layoutRef = useRef(null)
  const ratioRef = useRef(defaultLeftFr / (defaultLeftFr + defaultRightFr))
  const resizeCleanupRef = useRef(null)
  const [leftFr, setLeftFr] = useState(defaultLeftFr)
  const [rightFr, setRightFr] = useState(defaultRightFr)

  useEffect(() => {
    if (!storageKey) return
    try {
      const raw = localStorage.getItem(storageKey)
      const n = Number(raw)
      if (Number.isFinite(n) && n > 0.15 && n < 0.85) {
        ratioRef.current = n
        const total = defaultLeftFr + defaultRightFr
        setLeftFr(n * total)
        setRightFr((1 - n) * total)
      }
    } catch { /* ignore */ }
  }, [storageKey, defaultLeftFr, defaultRightFr])

  useEffect(() => () => {
    resizeCleanupRef.current?.()
    resizeCleanupRef.current = null
  }, [])

  const onResizeStart = useCallback((e) => {
    if (disabled || e.button !== 0) return
    e.preventDefault()
    const layout = layoutRef.current
    if (!layout) return

    const onMove = (ev) => {
      const rect = layout.getBoundingClientRect()
      const totalFr = defaultLeftFr + defaultRightFr
      const maxLeft = rect.width - minRightPx - 8
      const nextLeft = Math.max(minLeftPx, Math.min(maxLeft, ev.clientX - rect.left))
      const ratio = nextLeft / Math.max(rect.width, 1)
      ratioRef.current = ratio
      setLeftFr(ratio * totalFr)
      setRightFr((1 - ratio) * totalFr)
    }

    let active = true
    const cleanup = (commit = false) => {
      if (!active) return
      active = false
      document.body.classList.remove(BODY_RESIZE_CLASS)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      if (commit && storageKey) {
        try { localStorage.setItem(storageKey, String(ratioRef.current)) } catch { /* ignore */ }
      }
      resizeCleanupRef.current = null
    }
    const onUp = () => cleanup(true)

    resizeCleanupRef.current?.()
    resizeCleanupRef.current = cleanup
    document.body.classList.add(BODY_RESIZE_CLASS)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }, [disabled, defaultLeftFr, defaultRightFr, minLeftPx, minRightPx, storageKey])

  const gridStyle = {
    gridTemplateColumns: disabled
      ? undefined
      : `${leftFr}fr 8px ${rightFr}fr`,
  }

  return { layoutRef, gridStyle, onResizeStart, disabled }
}
