import { useCallback, useRef, useState } from 'react'

const MAX_RUN_EVENTS = 1200
const MAX_NODE_OUTPUT = 8000

function eventNodeIds(ev) {
  if (!ev) return []
  if (Array.isArray(ev.parallel_nodes)) {
    return ev.parallel_nodes.map((id) => String(id || '').trim()).filter(Boolean)
  }
  const raw = String(ev.workflow_node || '').trim()
  if (!raw) return []
  return raw.split(',').map((id) => id.trim()).filter(Boolean)
}

function trimNodeOutput(text) {
  const s = String(text || '')
  return s.length > MAX_NODE_OUTPUT ? s.slice(s.length - MAX_NODE_OUTPUT) : s
}

export function useWorkflowRun() {
  const [events, setEvents] = useState([])
  const [running, setRunning] = useState(false)
  const [activeNodeId, setActiveNodeId] = useState('')
  const [activeNodeIds, setActiveNodeIds] = useState([])
  const [doneNodeIds, setDoneNodeIds] = useState([])
  const [errorNodeId, setErrorNodeId] = useState('')
  const [lastErrorMessage, setLastErrorMessage] = useState('')
  const [tokenCount, setTokenCount] = useState(0)
  const [outputText, setOutputText] = useState('')
  const [nodeRunMap, setNodeRunMap] = useState({})
  const abortRef = useRef(null)
  const lastNodeIdRef = useRef('')
  const activeNodeIdRef = useRef('')

  const reset = useCallback(() => {
    setEvents([])
    setRunning(false)
    setActiveNodeId('')
    setActiveNodeIds([])
    setDoneNodeIds([])
    setErrorNodeId('')
    setLastErrorMessage('')
    setTokenCount(0)
    setOutputText('')
    setNodeRunMap({})
    abortRef.current = null
    lastNodeIdRef.current = ''
    activeNodeIdRef.current = ''
  }, [])

  const ingestEvent = useCallback((ev) => {
    if (!ev) return
    setEvents((prev) => {
      const next = [...prev, ev]
      return next.length > MAX_RUN_EVENTS ? next.slice(next.length - MAX_RUN_EVENTS) : next
    })
    if (ev.type === 'delta' && ev.delta) {
      setOutputText((prev) => prev + String(ev.delta))
    }
    let nodeIds = eventNodeIds(ev)
    // 无 workflow_node 的流式片段：优先归到最近出现节点，再兜底当前 active
    if (
      !nodeIds.length
      && (ev.type === 'delta' || ev.type === 'progress' || ev.type === 'step_done' || ev.type === 'error')
    ) {
      const inferred = String(lastNodeIdRef.current || activeNodeIdRef.current || '').trim()
      if (inferred) nodeIds = [inferred]
    }
    if (ev.prompt_tokens || ev.completion_tokens || ev.total_tokens) {
      const total = Number(ev.total_tokens)
        || (Number(ev.prompt_tokens) || 0) + (Number(ev.completion_tokens) || 0)
      if (total > 0) setTokenCount((prev) => Math.max(prev, total))
    }
    if (nodeIds.length) {
      const primaryNodeId = nodeIds[0]
      lastNodeIdRef.current = primaryNodeId
      const now = ev.ts || new Date().toISOString()
      if (ev.type === 'progress' || ev.type === 'delta') {
        activeNodeIdRef.current = primaryNodeId
        setActiveNodeId(primaryNodeId)
        setActiveNodeIds((prev) => {
          const next = new Set(prev)
          const before = next.size
          nodeIds.forEach((id) => next.add(id))
          if (next.size === before && nodeIds.every((id) => next.has(id))) return prev
          return [...next]
        })
      } else if (ev.type === 'step_done') {
        activeNodeIdRef.current = primaryNodeId
        setActiveNodeId(primaryNodeId)
        setActiveNodeIds((prev) => prev.filter((id) => !nodeIds.includes(id)))
        setDoneNodeIds((prev) => {
          const next = new Set(prev)
          nodeIds.forEach((id) => next.add(id))
          return [...next]
        })
      } else if (ev.type === 'error') {
        setErrorNodeId(primaryNodeId)
        setActiveNodeIds((prev) => prev.filter((id) => !nodeIds.includes(id)))
        activeNodeIdRef.current = ''
        setActiveNodeId('')
        setLastErrorMessage(String(ev.message || ev.error || '').trim())
      }
      setNodeRunMap((prev) => {
        const next = { ...prev }
        for (const nodeId of nodeIds) {
          const current = next[nodeId] || {
            status: 'waiting',
            output: '',
            message: '',
            error: '',
            deltaCount: 0,
            startedAt: '',
            finishedAt: '',
          }
          let status = current.status
          let output = current.output || ''
          let message = current.message || ''
          let error = current.error || ''
          let deltaCount = current.deltaCount || 0
          let startedAt = current.startedAt || ''
          let finishedAt = current.finishedAt || ''
          if (ev.type === 'progress') {
            status = 'active'
            message = String(ev.message || message || '')
            if (!startedAt) startedAt = now
          } else if (ev.type === 'delta') {
            status = 'active'
            output = trimNodeOutput(output + String(ev.delta || ''))
            deltaCount += 1
            if (!startedAt) startedAt = now
          } else if (ev.type === 'step_done') {
            status = 'done'
            message = String(ev.message || message || '')
            // 优先落地 output_preview；避免只有「章节写作完成」状态句顶替正文
            if (ev.output_preview) {
              const preview = String(ev.output_preview || '')
              if (!output || preview.length >= output.length) output = preview
            }
            finishedAt = now
            if (!startedAt) startedAt = now
          } else if (ev.type === 'error') {
            status = 'error'
            error = String(ev.message || ev.error || '').trim()
            message = error || message
            finishedAt = now
          }
          next[nodeId] = {
            ...current,
            status,
            output,
            message,
            error,
            deltaCount,
            startedAt,
            finishedAt,
            lastEventType: ev.type || '',
          }
        }
        return next
      })
    }
    if (ev.type === 'done') {
      // 结束忙碌高亮，但保留 doneNodeIds / nodeRunMap，便于回看与跨章间隙
      setRunning(false)
      activeNodeIdRef.current = ''
      setActiveNodeId('')
      setActiveNodeIds([])
    }
    if (ev.type === 'error' && !nodeIds.length) {
      setRunning(false)
      activeNodeIdRef.current = ''
      setActiveNodeId('')
      setActiveNodeIds([])
      setLastErrorMessage(String(ev.message || ev.error || '').trim())
    }
  }, [])

  const start = useCallback(() => {
    setEvents([])
    setRunning(true)
    setActiveNodeId('')
    setActiveNodeIds([])
    setDoneNodeIds([])
    setErrorNodeId('')
    setLastErrorMessage('')
    setTokenCount(0)
    setOutputText('')
    setNodeRunMap({})
    lastNodeIdRef.current = ''
    activeNodeIdRef.current = ''
  }, [])

  const stop = useCallback(() => {
    setRunning(false)
    activeNodeIdRef.current = ''
    setActiveNodeId('')
    setActiveNodeIds([])
    if (typeof abortRef.current === 'function') {
      abortRef.current()
      abortRef.current = null
    }
  }, [])

  return {
    events,
    running,
    activeNodeId,
    activeNodeIds,
    doneNodeIds,
    errorNodeId,
    lastErrorMessage,
    outputText,
    tokenCount,
    nodeRunMap,
    abortRef,
    reset,
    ingestEvent,
    start,
    stop,
  }
}
