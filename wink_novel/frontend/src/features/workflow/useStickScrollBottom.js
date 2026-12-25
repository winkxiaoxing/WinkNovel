import { useEffect, useLayoutEffect, useRef } from 'react'

/**
 * Keep a scroll container pinned to the bottom as content grows.
 * Releases when the user scrolls up; re-pins when they return near the bottom.
 */
export default function useStickScrollBottom(deps = [], { smooth = true, threshold = 72 } = {}) {
  const ref = useRef(null)
  const stickRef = useRef(true)

  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const onScroll = () => {
      stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < threshold
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [threshold])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !stickRef.current) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    // Caller supplies content-change deps; smooth is included for mode flips.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, smooth])

  return ref
}
