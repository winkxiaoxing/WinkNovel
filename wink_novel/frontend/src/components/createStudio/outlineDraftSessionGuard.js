/** 防止 React StrictMode / 并发 bootstrap 重复创建 outline draft session */

const inflight = new Map()

export function runOncePerKey(key, fn) {
  const k = String(key || '').trim() || '__default__'
  const existing = inflight.get(k)
  if (existing) return existing
  const p = Promise.resolve()
    .then(fn)
    .finally(() => {
      inflight.delete(k)
    })
  inflight.set(k, p)
  return p
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 列表为空时短暂重试，避免后端刚启动时误判「无草案」而新建重复 session。
 */
export async function listWithRetry(listFn, { retries = 2, delayMs = 400 } = {}) {
  let last = []
  for (let i = 0; i <= retries; i += 1) {
    try {
      const result = await listFn()
      if (Array.isArray(result) && result.length > 0) return result
      last = Array.isArray(result) ? result : []
    } catch {
      last = []
    }
    if (i < retries) await sleep(delayMs)
  }
  return last
}

/**
 * 优先恢复 localStorage / props 中的 draft_id；若不在列表中则向服务端校验是否仍存在。
 */
export async function pickRecoverableDraftId({ candidates = [], validIds = [], verifySession }) {
  const valid = new Set(
    (Array.isArray(validIds) ? validIds : [])
      .map((x) => String(x || '').trim())
      .filter(Boolean),
  )
  for (const raw of candidates) {
    const id = String(raw || '').trim()
    if (id && valid.has(id)) return id
  }
  if (typeof verifySession === 'function') {
    for (const raw of candidates) {
      const id = String(raw || '').trim()
      if (!id) continue
      try {
        await verifySession(id)
        return id
      } catch (e) {
        if (e?.response?.status !== 404) throw e
      }
    }
  }
  const firstListed = (Array.isArray(validIds) ? validIds : [])
    .map((x) => String(x || '').trim())
    .find(Boolean)
  return firstListed || ''
}
