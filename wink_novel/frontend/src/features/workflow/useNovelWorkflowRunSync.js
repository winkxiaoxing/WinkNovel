import { useEffect, useMemo, useRef } from 'react'
import { useWorkflowRun } from './useWorkflowRun'
import { isNovelWorkflowLogEvent, sliceWorkflowGenerationRun } from './workflowNovelMode'

function eventSignature(ev) {
  return [
    ev?.ts || '',
    ev?.type || '',
    ev?.step || '',
    ev?.workflow_node || '',
    Array.isArray(ev?.parallel_nodes) ? ev.parallel_nodes.join(',') : '',
    String(ev?.message || '').slice(0, 48),
    // 不含 slice 相对 index：横幅截断后窗口平移时仍能去重
    ev?.delta ? `${String(ev.delta).length}:${String(ev.delta).slice(-32)}` : '',
  ].join('|')
}

function sessionKeyFromEvent(ev) {
  if (!ev) return ''
  return `${ev.ts || ''}|${ev.step || ''}|${ev.message || ''}|${ev.workflow_id || ''}`
}

/**
 * 将小说页轮询日志同步进 useWorkflowRun，供写作期运行可视化复用工作室状态机。
 */
export function useNovelWorkflowRunSync({ enabled = false, running = false, logs = [], sessionNonce = 0 }) {
  const run = useWorkflowRun()
  const {
    start,
    stop,
    reset,
    ingestEvent,
    running: runRunning,
    events,
    activeNodeId,
    activeNodeIds,
    doneNodeIds,
    errorNodeId,
    lastErrorMessage,
    outputText,
    tokenCount,
    nodeRunMap,
  } = run

  const sessionKeyRef = useRef('')
  const ingestedRef = useRef(new Set())
  const wasEnabledRef = useRef(enabled)
  const sessionNonceRef = useRef(sessionNonce)
  const pendingFreshStartRef = useRef(null)

  const relevantLogs = useMemo(
    () => (Array.isArray(logs) ? logs.filter(isNovelWorkflowLogEvent) : []),
    [logs],
  )

  useEffect(() => {
    if (!enabled) {
      if (wasEnabledRef.current) {
        sessionKeyRef.current = ''
        ingestedRef.current = new Set()
        pendingFreshStartRef.current = null
        reset()
      }
      wasEnabledRef.current = false
      return
    }
    wasEnabledRef.current = true

    const { slice, startEvent, hasBanner } = sliceWorkflowGenerationRun(relevantLogs)
    const bannerKey = sessionKeyFromEvent(startEvent)
    // 有横幅时以横幅为会话键；横幅被截断时保持已锁定的会话键，绝不改用滑动窗口头
    const nextSessionKey = hasBanner
      ? bannerKey
      : (sessionKeyRef.current || '')

    if (sessionNonce !== sessionNonceRef.current) {
      sessionNonceRef.current = sessionNonce
      // 新请求刚发起时仍保留上一轮结果；只有服务端出现新的 start 会话后才清空。
      // 这样前置校验取消或启动失败都不会让运行记录提前刷新。
      pendingFreshStartRef.current = sessionKeyRef.current || bannerKey || ''
      return
    }

    if (pendingFreshStartRef.current != null) {
      if (!running || !bannerKey || bannerKey === pendingFreshStartRef.current) return
      pendingFreshStartRef.current = null
    }

    const sessionChanged = Boolean(
      hasBanner
      && nextSessionKey
      && nextSessionKey !== sessionKeyRef.current,
    )
    if (running && (sessionChanged || (!sessionKeyRef.current && slice.length && hasBanner))) {
      start()
      sessionKeyRef.current = nextSessionKey || `run-${Date.now()}`
      ingestedRef.current = new Set()
      slice.forEach((ev, index) => {
        const sig = eventSignature(ev)
        ingestedRef.current.add(sig)
        ingestEvent(ev)
      })
      return
    }

    // 横幅尚未到达但已在跑：先增量吞事件，等横幅出现再正式开会话
    if (running && !sessionKeyRef.current && slice.length && !hasBanner) {
      slice.forEach((ev) => {
        const sig = eventSignature(ev)
        if (ingestedRef.current.has(sig)) return
        ingestedRef.current.add(sig)
        ingestEvent(ev)
      })
      return
    }

    if (sessionKeyRef.current || running) {
      slice.forEach((ev) => {
        const sig = eventSignature(ev)
        if (ingestedRef.current.has(sig)) return
        ingestedRef.current.add(sig)
        ingestEvent(ev)
      })
    }

    if (!running && runRunning) {
      stop()
    }
  }, [enabled, running, relevantLogs, sessionNonce, start, stop, reset, ingestEvent, runRunning])

  const hasRunData = events.length > 0 || Object.keys(nodeRunMap).length > 0

  return {
    events,
    running: runRunning,
    activeNodeId,
    activeNodeIds,
    doneNodeIds,
    errorNodeId,
    lastErrorMessage,
    outputText,
    tokenCount,
    nodeRunMap,
    hasRunData,
  }
}
