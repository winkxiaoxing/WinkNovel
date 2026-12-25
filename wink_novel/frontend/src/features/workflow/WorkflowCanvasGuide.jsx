import { useCallback, useEffect, useState } from 'react'
import { COPY } from './workflowCopy'

const CONNECT_HINT_KEY = 'wf_seen_connect_hint_session'
const CONNECT_BANNER_KEY = 'wf_seen_connect_banner_session'

function readSessionFlag(key) {
  try {
    return sessionStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

function writeSessionFlag(key) {
  try {
    sessionStorage.setItem(key, '1')
  } catch {
    // noop
  }
}

function pointerCoords(event) {
  if (!event) return null
  if (typeof event.clientX === 'number' && typeof event.clientY === 'number') {
    return { x: event.clientX, y: event.clientY }
  }
  const touch = event.touches?.[0] || event.changedTouches?.[0]
  if (touch) return { x: touch.clientX, y: touch.clientY }
  return null
}

export function WorkflowCanvasEmptyGuide({ visible }) {
  if (!visible) return null
  return (
    <div className="wf-canvas-empty-guide" role="status">
      <div className="wf-canvas-empty-guide-icon" aria-hidden>✦</div>
      <p>{COPY.emptyCanvasTitle}</p>
      <span>{COPY.emptyCanvasHint}</span>
      <span className="wf-canvas-empty-guide-sub">{COPY.connectHint}</span>
    </div>
  )
}

export function WorkflowCanvasConnectBanner({ visible, onDismiss }) {
  if (!visible) return null
  return (
    <div className="wf-canvas-connect-banner" role="status">
      <div className="wf-canvas-connect-banner-body">
        <strong>连接节点</strong>
        <span>{COPY.connectHint}</span>
      </div>
      <button type="button" className="wf-canvas-connect-banner-close" onClick={onDismiss}>
        知道了
      </button>
    </div>
  )
}

export function WorkflowConnectHint({ visible, x = 0, y = 0, onDismiss }) {
  useEffect(() => {
    if (!visible) return undefined
    const t = setTimeout(onDismiss, 8000)
    return () => clearTimeout(t)
  }, [visible, onDismiss])

  if (!visible) return null
  return (
    <div
      className="wf-canvas-connect-hint"
      style={{ left: x, top: y }}
      role="tooltip"
    >
      <span>{COPY.connectHint}</span>
      <button type="button" className="wf-canvas-connect-hint-close" onClick={onDismiss}>知道了</button>
    </div>
  )
}

export function useConnectHint() {
  const [hint, setHint] = useState(null)
  const [bannerDismissed, setBannerDismissed] = useState(() => readSessionFlag(CONNECT_BANNER_KEY))

  const onConnectStart = useCallback((event) => {
    if (readSessionFlag(CONNECT_HINT_KEY)) return
    const pt = pointerCoords(event)
    if (!pt) return
    setHint({ x: pt.x + 12, y: pt.y + 12 })
  }, [])

  const dismissHint = useCallback(() => {
    setHint(null)
    writeSessionFlag(CONNECT_HINT_KEY)
  }, [])

  const dismissBanner = useCallback(() => {
    setBannerDismissed(true)
    writeSessionFlag(CONNECT_BANNER_KEY)
  }, [])

  const onConnect = useCallback(() => {
    dismissHint()
    dismissBanner()
  }, [dismissBanner, dismissHint])

  return {
    hint,
    bannerDismissed,
    onConnectStart,
    onConnect,
    dismissHint,
    dismissBanner,
  }
}
