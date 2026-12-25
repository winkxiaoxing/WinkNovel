import { useCallback, useEffect, useRef } from 'react'

const BOTTOM_THRESHOLD = 56

/** 聊天区：仅在用户已滚到底部时自动跟随最新输出 */
export function usePinnedChatScroll(logRef) {
  const pinnedRef = useRef(true)

  useEffect(() => {
    const el = logRef?.current
    if (!el) return undefined
    const onScroll = () => {
      pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_THRESHOLD
    }
    onScroll()
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [logRef])

  const scrollIfPinned = useCallback(() => {
    const el = logRef?.current
    if (!el || !pinnedRef.current) return
    el.scrollTop = el.scrollHeight
  }, [logRef])

  const forceScrollToBottom = useCallback(() => {
    const el = logRef?.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    pinnedRef.current = true
  }, [logRef])

  return { scrollIfPinned, forceScrollToBottom, pinnedRef }
}
