import { useCallback, useEffect, useRef, useState } from 'react'

const BODY_CLASS = 'wf-panel-resizing'
const STORAGE_KEY = 'winknovel:wfPanelRatios:v1'

const DEFAULTS = {
  library: 0.2,
  inspector: 0.26,
  bottom: 0.17,
}

function loadRatios() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const data = raw ? JSON.parse(raw) : null
    if (!data || typeof data !== 'object') return { ...DEFAULTS }
    return {
      library: clamp(data.library, 0.14, 0.32, DEFAULTS.library),
      inspector: clamp(data.inspector, 0.18, 0.38, DEFAULTS.inspector),
      bottom: clamp(data.bottom, 0.1, 0.38, DEFAULTS.bottom),
    }
  } catch {
    return { ...DEFAULTS }
  }
}

function clamp(v, min, max, fallback) {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function saveRatios(ratios) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ratios))
  } catch {
    // ignore
  }
}

export function useWorkflowPanels({ disabled = false } = {}) {
  const rootRef = useRef(null)
  const ratiosRef = useRef(loadRatios())
  const resizeCleanupRef = useRef(null)
  const [ratios, setRatios] = useState(ratiosRef.current)

  useEffect(() => {
    ratiosRef.current = ratios
  }, [ratios])

  useEffect(() => () => {
    resizeCleanupRef.current?.()
    resizeCleanupRef.current = null
  }, [])

  const beginResize = useCallback((mode, e) => {
    if (disabled || e.button !== 0) return
    e.preventDefault()
    const root = rootRef.current
    if (!root) return

    const onMove = (ev) => {
      const rect = root.getBoundingClientRect()
      const next = { ...ratiosRef.current }

      if (mode === 'library') {
        const libW = ev.clientX - rect.left
        next.library = clamp(libW / rect.width, 0.14, 0.32, next.library)
        const maxInspector = 0.9 - next.library
        next.inspector = Math.min(next.inspector, maxInspector)
      }

      if (mode === 'inspector') {
        const inspW = rect.right - ev.clientX
        next.inspector = clamp(inspW / rect.width, 0.18, 0.38, next.inspector)
        const maxLibrary = 0.9 - next.inspector
        next.library = Math.min(next.library, maxLibrary)
      }

      if (mode === 'bottom') {
        const center = root.querySelector('.wf-workbench-center-col')
        const centerRect = center?.getBoundingClientRect()
        if (!centerRect) return
        const fromBottom = centerRect.bottom - ev.clientY
        next.bottom = clamp(fromBottom / centerRect.height, 0.1, 0.42, next.bottom)
      }

      ratiosRef.current = next
      setRatios(next)
    }

    let active = true
    const cleanup = (commit = false) => {
      if (!active) return
      active = false
      document.body.classList.remove(BODY_CLASS)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      if (commit) saveRatios(ratiosRef.current)
      resizeCleanupRef.current = null
    }
    const onUp = () => cleanup(true)

    resizeCleanupRef.current?.()
    resizeCleanupRef.current = cleanup
    document.body.classList.add(BODY_CLASS)
    document.body.style.cursor = mode === 'bottom' ? 'row-resize' : 'col-resize'
    document.body.style.userSelect = 'none'
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }, [disabled])

  const canvasRatio = Math.max(0.45, 1 - ratios.bottom)

  /** 固定五列：左栏 | 左拖拽 | 画布(1fr) | 右拖拽 | 右栏；收起侧栏时该列宽为 0，画布吸收空间 */
  const buildMainGrid = useCallback((showLibrary = true, showInspector = true) => {
    if (disabled) return undefined
    const libCol = showLibrary ? `${(ratios.library * 100).toFixed(3)}%` : '0px'
    const inspCol = showInspector ? `${(ratios.inspector * 100).toFixed(3)}%` : '0px'
    const libResizer = showLibrary ? '8px' : '0px'
    const inspResizer = showInspector ? '8px' : '0px'
    return {
      gridTemplateColumns: `${libCol} ${libResizer} minmax(0, 1fr) ${inspResizer} ${inspCol}`,
    }
  }, [disabled, ratios.inspector, ratios.library])

  const centerGridStyle = disabled
    ? undefined
    : {
      gridTemplateRows: `minmax(0, ${canvasRatio}fr) 8px minmax(0, ${ratios.bottom}fr)`,
    }

  return {
    rootRef,
    buildMainGrid,
    centerGridStyle,
    bottomRatio: ratios.bottom,
    onResizeLibrary: (e) => beginResize('library', e),
    onResizeInspector: (e) => beginResize('inspector', e),
    onResizeBottom: (e) => beginResize('bottom', e),
    disabled,
  }
}
