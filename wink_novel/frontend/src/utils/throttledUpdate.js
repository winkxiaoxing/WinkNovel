/** 将高频回调合并到下一帧，并保证最长等待时间，避免流式输出长时间不刷新 */
export function createRafBatcher(maxWaitMs = 48) {
  let scheduled = false
  let pending = null
  let timer = null

  const runFlush = () => {
    if (!scheduled && pending === null) return
    scheduled = false
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    const run = pending
    pending = null
    run?.()
  }

  return (fn) => {
    pending = fn
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(runFlush)
    if (timer === null) {
      timer = setTimeout(runFlush, maxWaitMs)
    }
  }
}
