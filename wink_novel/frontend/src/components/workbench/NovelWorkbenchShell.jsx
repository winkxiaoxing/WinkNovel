import { useCallback, useEffect, useRef, useState } from 'react'

const WORKBENCH_LEFT_WIDTH_KEY = 'winknovel-workbench-left-width'
const WORKBENCH_LEFT_WIDTH_DEFAULT = 240
const WORKBENCH_LEFT_WIDTH_MIN = 180
const WORKBENCH_LEFT_WIDTH_MAX = 480

const WORKBENCH_RIGHT_WIDTH_KEY = 'winknovel-workbench-right-width'
const WORKBENCH_RIGHT_WIDTH_DEFAULT = 360
const WORKBENCH_RIGHT_WIDTH_MIN = 280
const WORKBENCH_CENTER_MIN = 320
const WORKBENCH_RESIZER_SIZE = 8

function readStoredWidth(key, min, max, fallback) {
  try {
    const n = Number(localStorage.getItem(key))
    if (n >= min && n <= max) return Math.round(n)
  } catch {
    /* ignore */
  }
  return fallback
}

function readWorkbenchLeftWidth() {
  return readStoredWidth(
    WORKBENCH_LEFT_WIDTH_KEY,
    WORKBENCH_LEFT_WIDTH_MIN,
    WORKBENCH_LEFT_WIDTH_MAX,
    WORKBENCH_LEFT_WIDTH_DEFAULT,
  )
}

function readWorkbenchRightWidth() {
  return readStoredWidth(
    WORKBENCH_RIGHT_WIDTH_KEY,
    WORKBENCH_RIGHT_WIDTH_MIN,
    1200,
    WORKBENCH_RIGHT_WIDTH_DEFAULT,
  )
}

function startPanelResize({ onMove, onEnd }) {
  let active = true
  const onMouseMove = (ev) => onMove(ev)
  const cleanup = (commit = false) => {
    if (!active) return
    active = false
    document.body.classList.remove('workbench-panel-resizing')
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    document.removeEventListener('mousemove', onMouseMove)
    document.removeEventListener('mouseup', onMouseUp)
    if (commit) onEnd?.()
  }
  const onMouseUp = () => cleanup(true)

  document.body.classList.add('workbench-panel-resizing')
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  document.addEventListener('mousemove', onMouseMove)
  document.addEventListener('mouseup', onMouseUp)
  return cleanup
}

export default function NovelWorkbenchShell({ left, center, right, className = '', twoCol = false }) {
  const [leftWidth, setLeftWidth] = useState(readWorkbenchLeftWidth)
  const [rightWidth, setRightWidth] = useState(readWorkbenchRightWidth)
  const workbenchRef = useRef(null)
  const splitRef = useRef(null)
  const leftWidthRef = useRef(leftWidth)
  const rightWidthRef = useRef(rightWidth)
  const resizeCleanupRef = useRef(null)

  useEffect(() => () => {
    resizeCleanupRef.current?.()
    resizeCleanupRef.current = null
  }, [])

  useEffect(() => {
    leftWidthRef.current = leftWidth
  }, [leftWidth])

  useEffect(() => {
    rightWidthRef.current = rightWidth
  }, [rightWidth])

  const clampLeftWidth = useCallback((next, rootWidth) => {
    const reserved = rightWidthRef.current + WORKBENCH_RESIZER_SIZE * 2 + WORKBENCH_CENTER_MIN
    const maxByCenter = rootWidth - reserved
    const maxByRatio = Math.round(rootWidth * 0.45)
    const maxW = Math.min(WORKBENCH_LEFT_WIDTH_MAX, maxByRatio, maxByCenter)
    return Math.max(WORKBENCH_LEFT_WIDTH_MIN, Math.min(maxW, next))
  }, [])

  const handleLeftResizeStart = useCallback((e) => {
    if (e.button !== 0) return
    e.preventDefault()
    const root = workbenchRef.current
    if (!root) return

    resizeCleanupRef.current?.()
    resizeCleanupRef.current = startPanelResize({
      onMove: (ev) => {
        const rect = root.getBoundingClientRect()
        const next = Math.round(ev.clientX - rect.left)
        const clamped = clampLeftWidth(next, rect.width)
        leftWidthRef.current = clamped
        setLeftWidth(clamped)
      },
      onEnd: () => {
        resizeCleanupRef.current = null
        try {
          localStorage.setItem(WORKBENCH_LEFT_WIDTH_KEY, String(leftWidthRef.current))
        } catch {
          /* ignore */
        }
      },
    })
  }, [clampLeftWidth])

  const handleRightResizeStart = useCallback((e) => {
    if (e.button !== 0) return
    e.preventDefault()
    const split = splitRef.current
    if (!split) return

    resizeCleanupRef.current?.()
    resizeCleanupRef.current = startPanelResize({
      onMove: (ev) => {
        const rect = split.getBoundingClientRect()
        const maxW = Math.min(rect.width * 0.62, rect.width - WORKBENCH_CENTER_MIN - WORKBENCH_RESIZER_SIZE)
        const next = Math.round(rect.right - ev.clientX)
        const clamped = Math.max(WORKBENCH_RIGHT_WIDTH_MIN, Math.min(maxW, next))
        rightWidthRef.current = clamped
        setRightWidth(clamped)
      },
      onEnd: () => {
        resizeCleanupRef.current = null
        try {
          localStorage.setItem(WORKBENCH_RIGHT_WIDTH_KEY, String(rightWidthRef.current))
        } catch {
          /* ignore */
        }
      },
    })
  }, [])

  const cls = ['novel-workbench']
  if (twoCol) cls.push('novel-workbench--two-col')
  if (className) cls.push(className)

  return (
    <div
      ref={workbenchRef}
      className={cls.join(' ')}
      style={{
        '--workbench-left-width': `${leftWidth}px`,
        '--workbench-right-width': `${rightWidth}px`,
      }}
    >
      {!twoCol && (
        <>
          <aside className="novel-workbench__left" aria-label="结构导航">
            {left}
          </aside>
          <div
            className="novel-workbench__resizer novel-workbench__resizer--left"
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整导航区与主工作区宽度"
            tabIndex={0}
            onMouseDown={handleLeftResizeStart}
          />
        </>
      )}
      <div className="novel-workbench__main-split" ref={splitRef}>
        <main className="novel-workbench__center" aria-label="主工作区">
          {center}
        </main>
        <div
          className="novel-workbench__resizer novel-workbench__resizer--right"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整正文区与聊天区宽度"
          tabIndex={0}
          onMouseDown={handleRightResizeStart}
        />
        <aside className="novel-workbench__right" aria-label="AI 辅助">
          {right}
        </aside>
      </div>
    </div>
  )
}
