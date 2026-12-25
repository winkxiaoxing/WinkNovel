const MAX_TRACES = 100
const MAX_TRACE_FIELD_CHARS = 32 * 1024
const MAX_TRACE_DEPTH = 6
const MAX_TRACE_COLLECTION_ITEMS = 50
const TRACE_ENCODER = typeof TextEncoder === 'function' ? new TextEncoder() : null
const TRACE_DECODER = typeof TextDecoder === 'function' ? new TextDecoder() : null

function detachedSlice(text, length) {
  const sliced = text.slice(0, length)
  if (TRACE_ENCODER && TRACE_DECODER) {
    return TRACE_DECODER.decode(TRACE_ENCODER.encode(sliced))
  }
  // JSON conversion only touches the bounded preview and prevents engines
  // from retaining the original large string through a sliced-string view.
  try { return JSON.parse(JSON.stringify(sliced)) } catch { return sliced }
}

function safeJson(value) {
  const seen = new WeakSet()
  let remaining = MAX_TRACE_FIELD_CHARS
  let truncated = false

  const clippedString = (input) => {
    const text = String(input)
    if (text.length <= remaining) {
      remaining -= text.length
      return text
    }
    const take = Math.max(0, remaining)
    remaining = 0
    truncated = true
    return {
      truncated: true,
      originalChars: text.length,
      preview: detachedSlice(text, take),
    }
  }

  const visit = (input, depth) => {
    if (input == null || typeof input === 'boolean' || typeof input === 'number') return input
    if (typeof input === 'string') return clippedString(input)
    if (typeof input === 'bigint' || typeof input === 'symbol' || typeof input === 'function') {
      return clippedString(input)
    }
    if (depth >= MAX_TRACE_DEPTH) {
      truncated = true
      return '[MaxDepth]'
    }
    if (seen.has(input)) {
      truncated = true
      return '[Circular]'
    }
    if (input instanceof Date) return clippedString(input.toISOString())

    seen.add(input)
    try {
      if (Array.isArray(input)) {
        const output = []
        const count = Math.min(input.length, MAX_TRACE_COLLECTION_ITEMS)
        for (let index = 0; index < count && remaining > 0; index += 1) {
          output.push(visit(input[index], depth + 1))
        }
        if (count < input.length || output.length < count) {
          truncated = true
          output.push(`…(${input.length - output.length} items omitted)`)
        }
        return output
      }

      const output = {}
      let visited = 0
      for (const key in input) {
        if (!Object.prototype.hasOwnProperty.call(input, key)) continue
        if (visited >= MAX_TRACE_COLLECTION_ITEMS || remaining <= 0) {
          truncated = true
          break
        }
        remaining = Math.max(0, remaining - key.length)
        output[key] = visit(input[key], depth + 1)
        visited += 1
      }
      return output
    } catch {
      truncated = true
      return clippedString(input)
    } finally {
      seen.delete(input)
    }
  }

  const result = visit(value, 0)
  if (!truncated) return result
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    result._traceTruncated = true
    return result
  }
  return { truncated: true, preview: result }
}

function nowIso() {
  try { return new Date().toISOString() } catch { return String(Date.now()) }
}

function genId() {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

const state = {
  order: [],        // newest first: [id...]
  byId: new Map(),  // id -> trace
  listeners: new Set(),
}

function emit() {
  for (const fn of state.listeners) {
    try { fn() } catch { /* listener errors must not block other subscribers */ }
  }
}

export function subscribeTraces(listener) {
  state.listeners.add(listener)
  return () => state.listeners.delete(listener)
}

export function getTracesSnapshot() {
  return state.order.map(id => state.byId.get(id)).filter(Boolean)
}

export function clearTraces() {
  state.order = []
  state.byId = new Map()
  emit()
}

export function removeTraceById(id) {
  const tid = id == null ? '' : String(id)
  if (!tid) return
  if (!state.byId.has(tid)) return
  state.byId.delete(tid)
  state.order = state.order.filter((x) => x !== tid)
  emit()
}

export function traceStart({ kind = 'axios', method, url, baseURL, params, data }) {
  const id = genId()
  const trace = {
    id,
    kind,
    ts: nowIso(),
    method: String(method || 'GET').toUpperCase(),
    url: String(url || ''),
    baseURL: baseURL ? String(baseURL) : '',
    params: params == null ? null : safeJson(params),
    request: data == null ? null : safeJson(data),
    status: 'pending', // pending|success|error
    httpStatus: null,
    durationMs: null,
    response: null,
    error: null,
    meta: {},
  }

  state.byId.set(id, trace)
  state.order.unshift(id)
  if (state.order.length > MAX_TRACES) {
    const drop = state.order.pop()
    if (drop) state.byId.delete(drop)
  }
  emit()
  return id
}

export function traceUpdate(id, patch) {
  const prev = state.byId.get(id)
  if (!prev) return
  const next = { ...prev, ...patch }
  state.byId.set(id, next)
  emit()
}

export function traceSuccess(id, { httpStatus, durationMs, response, meta } = {}) {
  traceUpdate(id, {
    status: 'success',
    httpStatus: httpStatus ?? null,
    durationMs: typeof durationMs === 'number' ? durationMs : null,
    response: response == null ? null : safeJson(response),
    error: null,
    meta: meta ? { ...(state.byId.get(id)?.meta || {}), ...safeJson(meta) } : (state.byId.get(id)?.meta || {}),
  })
}

export function traceError(id, { httpStatus, durationMs, response, error, meta } = {}) {
  traceUpdate(id, {
    status: 'error',
    httpStatus: httpStatus ?? null,
    durationMs: typeof durationMs === 'number' ? durationMs : null,
    response: response == null ? null : safeJson(response),
    error: error ? String(error) : 'Request failed',
    meta: meta ? { ...(state.byId.get(id)?.meta || {}), ...safeJson(meta) } : (state.byId.get(id)?.meta || {}),
  })
}

export function getTraceById(id) {
  return state.byId.get(id) || null
}

/**
 * 从后端 /api/trace/recent 等合并一条已持久化的 trace。
 * 使用服务端 id 去重，避免切换页面重复插入。
 */
export function upsertServerTrace(raw) {
  const id = raw && raw.id != null ? String(raw.id) : ''
  if (!id) return

  const trace = {
    id,
    kind: raw.kind || 'persisted',
    ts: raw.ts || nowIso(),
    method: String(raw.method || 'GET').toUpperCase(),
    url: String(raw.url || ''),
    baseURL: raw.baseURL ? String(raw.baseURL) : '',
    params: raw.params == null ? null : safeJson(raw.params),
    request: raw.request == null ? null : safeJson(raw.request),
    response: raw.response == null ? null : safeJson(raw.response),
    status: raw.status === 'error' ? 'error' : raw.status === 'pending' ? 'pending' : 'success',
    httpStatus: raw.httpStatus ?? null,
    durationMs: typeof raw.durationMs === 'number' ? raw.durationMs : null,
    error: raw.error == null ? null : String(raw.error),
    meta: raw.meta && typeof raw.meta === 'object' ? { ...raw.meta } : {},
  }

  const existed = state.byId.has(id)
  state.byId.set(id, trace)
  if (!existed) {
    state.order.unshift(id)
    if (state.order.length > MAX_TRACES) {
      const drop = state.order.pop()
      if (drop) state.byId.delete(drop)
    }
  }
  emit()
}
