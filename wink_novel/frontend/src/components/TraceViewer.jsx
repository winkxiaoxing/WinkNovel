import { useCallback, useEffect, useMemo, useState } from 'react'
import VirtualList from './common/VirtualList'
import { subscribeTraces, getTracesSnapshot, clearTraces, upsertServerTrace, removeTraceById } from '../traceStore'

const BASE = 'http://localhost:8000/api'

const AGENT_OPTIONS = [
  { value: '', label: '全部 Agent' },
  { value: 'brainstorm', label: '脑洞' },
  { value: 'outline', label: '大纲' },
  { value: 'volume_outline', label: '卷纲' },
  { value: 'block_outline', label: '块纲' },
  { value: 'writer', label: '正文' },
  { value: 'quality_check', label: '检验' },
  { value: 'state_update', label: '状态更新' },
]

function fmtMs(n) {
  if (typeof n !== 'number') return ''
  if (n < 1000) return `${Math.round(n)}ms`
  return `${(n / 1000).toFixed(2)}s`
}

function previewJson(obj, maxLen = 1400) {
  if (obj == null) return ''
  let s = ''
  try { s = JSON.stringify(obj, null, 2) } catch { s = String(obj) }
  if (s.length <= maxLen) return s
  return s.slice(0, maxLen) + '\n…(truncated)'
}

function estimateTokens(value) {
  if (value == null) return 0
  let s = ''
  try { s = typeof value === 'string' ? value : JSON.stringify(value) } catch { s = String(value) }
  if (!s) return 0
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length
  const non = Math.max(0, s.length - cjk)
  return Math.max(1, Math.round(cjk * 0.4 + non * 0.15))
}

function tryPrettyJson(text) {
  if (typeof text !== 'string') return null
  const s = text.trim()
  if (!s) return null
  try { return JSON.stringify(JSON.parse(s), null, 2) } catch { return null }
}

function parseTsMs(s) {
  if (s == null || s === '') return null
  const t = String(s).trim().replace(' ', 'T')
  const d = new Date(t)
  return Number.isNaN(d.getTime()) ? null : d.getTime()
}

function parseLocalInputMs(s) {
  if (!s || !String(s).trim()) return null
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d.getTime()
}

export default function TraceViewer() {
  const [version, setVersion] = useState(0)
  const [selectedId, setSelectedId] = useState(null)
  const [page, setPage] = useState('list') // list | detail
  const [query, setQuery] = useState('')
  const [agentFilter, setAgentFilter] = useState('')
  const [timeFrom, setTimeFrom] = useState('')
  const [timeTo, setTimeTo] = useState('')
  const [timeOrder, setTimeOrder] = useState('desc') // desc | asc
  const [clearing, setClearing] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [loadHint, setLoadHint] = useState('')
  const [hydrated, setHydrated] = useState(null)
  const [hydrating, setHydrating] = useState(false)
  const [hydrateError, setHydrateError] = useState('')
  const [deletingOne, setDeletingOne] = useState(false)
  const [deletingRowId, setDeletingRowId] = useState('')

  useEffect(() => subscribeTraces(() => setVersion(v => v + 1)), [])

  const loadRecent = useCallback(async () => {
    setRefreshing(true)
    setLoadHint('')
    try {
      const resp = await fetch(`${BASE}/trace/recent?limit=200`)
      const data = await resp.json().catch(() => ({}))
      if (!resp.ok) {
        setLoadHint(`加载失败：HTTP ${resp.status}`)
        return
      }
      if (Array.isArray(data?.traces)) {
        for (const t of data.traces) {
          upsertServerTrace(t)
        }
        const files = Array.isArray(data?.source_files) ? data.source_files : []
        const bn = data.source_basename || ''
        const n = data.traces.length
        if (n > 0) {
          if (files.length > 1) {
            setLoadHint(`已从 ${files.length} 个日期文件合并 ${n} 条（最新: ${bn || '—'}）`)
          } else {
            setLoadHint(bn ? `已从 ${bn} 合并 ${n} 条` : `已加载 ${n} 条`)
          }
        } else {
          if (files.length > 0) {
            setLoadHint(`当前无记录（已扫描 ${files.length} 个日期文件）`)
          } else {
            setLoadHint('当前无记录')
          }
        }
      } else {
        setLoadHint('返回格式异常')
      }
    } catch (e) {
      setLoadHint(`无法连接后端：${e?.message || String(e)}（请确认 API 在 ${BASE} 可用）`)
    } finally {
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    loadRecent()
  }, [loadRecent])

  const deleteTraceById = useCallback(async (tid) => {
    if (!tid) return false
    try {
      const resp = await fetch(`${BASE}/trace/record?trace_id=${encodeURIComponent(tid)}`, { method: 'DELETE' })
      const data = await resp.json().catch(() => ({}))
      if (!resp.ok) {
        setLoadHint(`删除失败：HTTP ${resp.status}`)
        return false
      }
      removeTraceById(tid)
      setHydrated(null)
      setSelectedId((prev) => (prev === tid ? null : prev))
      setLoadHint(`已删除 1 条记录（清理 blobs ${data?.deleted_blobs ?? 0} 个）`)
      return true
    } catch (e) {
      setLoadHint(`删除失败：${e?.message || String(e)}`)
      return false
    }
  }, [])

  const traces = useMemo(() => {
    const all = getTracesSnapshot(version)
    const q = query.trim().toLowerCase()
    const AGENTS = new Set(['brainstorm', 'outline', 'volume_outline', 'block_outline', 'writer', 'quality_check', 'state_update'])
    let byKind = all.filter(
      (t) =>
        t?.kind !== 'traceLoad' &&
        t?.method === 'AGENT' &&
        AGENTS.has(t?.meta?.agent)
    )
    if (agentFilter) {
      byKind = byKind.filter((t) => t?.meta?.agent === agentFilter)
    }
    const fromMs = parseLocalInputMs(timeFrom)
    const toMs = parseLocalInputMs(timeTo)
    if (fromMs != null) {
      byKind = byKind.filter((t) => {
        const x = parseTsMs(t.ts)
        return x == null || x >= fromMs
      })
    }
    if (toMs != null) {
      byKind = byKind.filter((t) => {
        const x = parseTsMs(t.ts)
        return x == null || x <= toMs
      })
    }
    const searched = !q ? byKind : byKind.filter(t => {
      const hay = `${t.method || ''} ${t.url || ''} ${t.status || ''} ${t.httpStatus ?? ''} ${t?.meta?.agent || ''} ${t?.kind || ''}`.toLowerCase()
      return hay.includes(q)
    })
    return [...searched].sort((a, b) => {
      const ta = parseTsMs(a?.ts)
      const tb = parseTsMs(b?.ts)
      if (ta != null && tb != null && ta !== tb) {
        return timeOrder === 'asc' ? ta - tb : tb - ta
      }
      if (ta != null && tb == null) return timeOrder === 'asc' ? -1 : 1
      if (ta == null && tb != null) return timeOrder === 'asc' ? 1 : -1
      const ida = String(a?.id || '')
      const idb = String(b?.id || '')
      return timeOrder === 'asc' ? ida.localeCompare(idb) : idb.localeCompare(ida)
    })
  }, [version, query, agentFilter, timeFrom, timeTo, timeOrder])

  const selected = useMemo(
    () => traces.find(t => t.id === selectedId) || traces[0] || null,
    [traces, selectedId]
  )

  const storeRowById = useMemo(() => {
    if (!selectedId) return null
    return getTracesSnapshot(version).find(t => t.id === selectedId) || null
  }, [version, selectedId])

  useEffect(() => {
    if (page === 'list' && selected && selected.id !== selectedId) setSelectedId(selected.id)
  }, [page, selected, selectedId])

  useEffect(() => {
    if (page !== 'detail' || !selectedId) {
      setHydrated(null)
      setHydrateError('')
      setHydrating(false)
      return
    }
    let cancelled = false
    setHydrating(true)
    setHydrateError('')
    setHydrated(null)
    fetch(`${BASE}/trace/record?trace_id=${encodeURIComponent(selectedId)}`)
      .then(async (resp) => {
        const data = await resp.json().catch(() => ({}))
        return { ok: resp.ok, status: resp.status, data }
      })
      .then(({ ok, status, data }) => {
        if (cancelled) return
        if (!ok) {
          setHydrateError(`加载详情失败：HTTP ${status}`)
          return
        }
        if (data?.trace && typeof data.trace === 'object') {
          setHydrated(data.trace)
        } else {
          setHydrateError('详情返回为空')
        }
      })
      .catch((e) => {
        if (!cancelled) setHydrateError(String(e?.message || e))
      })
      .finally(() => {
        if (!cancelled) setHydrating(false)
      })
    return () => { cancelled = true }
  }, [page, selectedId])

  if (page === 'detail') {
    const d = hydrated || storeRowById
    const agent = d?.meta?.agent || '—'
    const model = d?.meta?.model || ''
    const tokIn = d?.meta?.token_in_est
    const tokOut = d?.meta?.token_out_est
    const req = d?.request && typeof d.request === 'object' ? d.request : {}
    const systemPrompt = req.system_prompt
    const userText = req.user_text
    const prettyUserText = tryPrettyJson(userText)
    const messages = Array.isArray(req.messages) ? req.messages : null
    const payload = req.payload != null ? req.payload : null
    const fullText = d?.response?.full_text ?? d?.response?.text ?? ''
    const blobHint = []
    if (d?.meta?.request_blob) blobHint.push(`request → ${d.meta.request_blob}`)
    if (d?.meta?.response_blob) blobHint.push(`response → ${d.meta.response_blob}`)

    return (
      <div className="trace-page">
        <div className="trace-topbar">
          <div className="trace-topbar-left">
            <button type="button" className="btn-ghost btn-sm" onClick={() => { setPage('list'); setHydrated(null) }}>← 返回列表</button>
            <div className="trace-topbar-title">请求详情</div>
          </div>
        </div>

        {!d ? (
          <div className="trace-card">
            <div className="empty-hint" style={{ padding: '18px 12px' }}>未找到该条记录</div>
          </div>
        ) : (
          <div className="trace-detail-page">
            {hydrating ? (
              <div className="trace-hydrate-banner">正在从服务器加载完整请求/响应（含 blobs）…</div>
            ) : null}
            {hydrateError ? (
              <div className="error-banner trace-hydrate-banner">{hydrateError}</div>
            ) : null}
            {blobHint.length > 0 && !hydrating ? (
              <div className="trace-blob-hint">{blobHint.join(' · ')}</div>
            ) : null}

            <div className="trace-card trace-card--head">
              <div className="trace-detail-title">
                <span className={`trace-pill trace-pill--${d.status}`}>{d.status}</span>
                <span className="trace-detail-method">{agent}</span>
                <span className="trace-detail-url" title={d.url}>{d.url}</span>
                {d.kind ? <span className="trace-kind-tag">{d.kind}</span> : null}
              </div>
              <div className="trace-detail-meta">
                <span>模型: {model || '—'}</span>
                <span>输入Tok≈ {tokIn ?? '—'}</span>
                <span>输出Tok≈ {tokOut ?? '—'}</span>
                <span>耗时: {fmtMs(d.durationMs) || '—'}</span>
                <span className="trace-detail-ts" title={d.ts}>{d.ts}</span>
              </div>
              <div style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={deletingOne}
                  onClick={async () => {
                    const tid = d?.id
                    if (!tid) return
                    const ok = window.confirm('确认删除这条 Trace 记录吗？该记录对应的 blobs 也会一并删除。')
                    if (!ok) return
                    setDeletingOne(true)
                    try {
                      const done = await deleteTraceById(tid)
                      if (!done) return
                      setPage('list')
                    } finally {
                      setDeletingOne(false)
                    }
                  }}
                >
                  {deletingOne ? '删除中…' : '删除本条'}
                </button>
              </div>
            </div>

            <div className="trace-panels trace-panels--detail">
              {messages && messages.length > 0 ? (
                <section className="trace-panel">
                  <div className="trace-panel-title">模型 Messages（完整输入）</div>
                  <pre className="trace-v trace-v--tall">{previewJson(messages, 120000)}</pre>
                </section>
              ) : null}

              {payload != null && typeof payload === 'object' && Object.keys(payload).length > 0 ? (
                <section className="trace-panel">
                  <div className="trace-panel-title">业务 Payload</div>
                  <pre className="trace-v trace-v--tall">{previewJson(payload, 120000)}</pre>
                </section>
              ) : null}

              <section className="trace-panel">
                <div className="trace-panel-title">System Prompt</div>
                <pre className="trace-v trace-v--tall">{String(systemPrompt || '—')}</pre>
              </section>

              <section className="trace-panel">
                <div className="trace-panel-title">User 文本 / 注入</div>
                <pre className="trace-v trace-v--tall">{prettyUserText || String(userText || '—')}</pre>
              </section>

              <section className="trace-panel">
                <div className="trace-panel-title">模型 Response</div>
                {d.status === 'error' && (
                  <div className="error-banner" style={{ marginBottom: 10 }}>{d.error || 'Request failed'}</div>
                )}
                <pre className="trace-v trace-v--response">{previewJson(d.response, 120000) || '—'}</pre>
              </section>

              <section className="trace-panel">
                <div className="trace-panel-title">解析输出</div>
                <pre className="trace-v trace-v--response">{String(fullText || '—')}</pre>
              </section>
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="trace-page">
      <div className="trace-topbar">
        <div className="trace-topbar-left">
          <div className="trace-topbar-title">调用记录 (Trace)</div>
          <div className="trace-topbar-sub">
            {traces.length} 条
            {loadHint ? <span className="trace-load-hint">{loadHint}</span> : null}
          </div>
        </div>
        <div className="trace-actions">
          <input
            className="trace-search"
            placeholder="搜索 url / status / kind…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={refreshing}
            onClick={() => loadRecent()}
            title="重新从服务器拉取 Trace 列表"
          >
            {refreshing ? '刷新中…' : '刷新'}
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={clearing}
            onClick={async () => {
              setClearing(true)
              try {
                const resp = await fetch(`${BASE}/trace/clear?scope=all&clear_blobs=true`, { method: 'POST' })
                const _data = await resp.json().catch(() => ({}))
                if (resp.ok) {
                  setLoadHint(`已清空全部记录`)
                } else {
                  setLoadHint(`清空失败：HTTP ${resp.status}`)
                }
              } catch (e) {
                setLoadHint(`清空失败：${e?.message || String(e)}`)
              }
              clearTraces()
              setSelectedId(null)
              setClearing(false)
            }}
          >
            清空
          </button>
        </div>
      </div>

      <div className="trace-filters">
        <label className="trace-filter-field">
          <span className="trace-filter-label">Agent</span>
          <select
            className="trace-filter-select"
            value={agentFilter}
            onChange={(e) => setAgentFilter(e.target.value)}
          >
            {AGENT_OPTIONS.map((o) => (
              <option key={o.value || 'all'} value={o.value}>{o.label}</option>
            ))}
          </select>
        </label>
        <label className="trace-filter-field">
          <span className="trace-filter-label">时间从</span>
          <input
            type="datetime-local"
            className="trace-filter-datetime"
            value={timeFrom}
            onChange={(e) => setTimeFrom(e.target.value)}
          />
        </label>
        <label className="trace-filter-field">
          <span className="trace-filter-label">到</span>
          <input
            type="datetime-local"
            className="trace-filter-datetime"
            value={timeTo}
            onChange={(e) => setTimeTo(e.target.value)}
          />
        </label>
        <label className="trace-filter-field">
          <span className="trace-filter-label">时间排序</span>
          <select
            className="trace-filter-select"
            value={timeOrder}
            onChange={(e) => setTimeOrder(e.target.value)}
          >
            <option value="desc">倒序（最新在前）</option>
            <option value="asc">正序（最早在前）</option>
          </select>
        </label>
        {(agentFilter || timeFrom || timeTo) ? (
          <button
            type="button"
            className="btn-ghost btn-sm trace-filter-reset"
            onClick={() => { setAgentFilter(''); setTimeFrom(''); setTimeTo('') }}
          >
            清除筛选
          </button>
        ) : null}
      </div>

      <div className="trace-card">
        {traces.length === 0 ? (
          <div className="empty-hint" style={{ padding: '18px 12px' }}>
            <div>暂无符合筛选的 Agent 记录。</div>
            {/* <div style={{ marginTop: 8, opacity: 0.85 }}>
              若磁盘上已有 jsonl 但仍为空，请点击顶部「刷新」；跨天后列表会读取 Trace 目录下<strong>最新非空</strong>的 trace 文件。
            </div> */}
            {loadHint ? <div className="trace-load-hint trace-load-hint--block">{loadHint}</div> : null}
          </div>
        ) : (
          <div className="trace-items trace-items--full">
            <VirtualList
              className="trace-items-virtual"
              items={traces}
              estimateSize={56}
              style={{ maxHeight: 'calc(100vh - 280px)' }}
              header={(
                <div className="trace-table-head" role="row">
                  <div className="trace-col trace-col--agent">Agent</div>
                  <div className="trace-col trace-col--novel">小说</div>
                  <div className="trace-col trace-col--chap">章</div>
                  <div className="trace-col trace-col--tok">输入Tok≈</div>
                  <div className="trace-col trace-col--tok">输出Tok≈</div>
                  <div className="trace-col trace-col--dur">耗时</div>
                  <div className="trace-col trace-col--ts">时间</div>
                  <div className="trace-col trace-col--quick-delete">操作</div>
                </div>
              )}
              renderItem={(t) => {
              const badge =
                t.status === 'pending' ? '…' :
                t.status === 'success' ? 'OK' : 'ERR'
              const agent = (t?.meta?.agent || t?.request?.agent || t?.request?.agent_name || '—')
              const novel = t?.meta?.novel_name || t?.request?.novel_name || '—'
              const chap = t?.meta?.chapter_number || t?.request?.chapter_number
              const inTok = t?.meta?.token_in_est ?? (estimateTokens(t?.request) + estimateTokens(t?.params))
              const outTok = t?.meta?.token_out_est ?? estimateTokens(t?.response)
              return (
                <div
                  key={t.id}
                  className={`trace-item trace-item--table trace-item--${t.status}`}
                  onClick={() => { setSelectedId(t.id); setPage('detail') }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setSelectedId(t.id)
                      setPage('detail')
                    }
                  }}
                >
                  <div className="trace-col trace-col--agent" title={agent}>
                    <span className="trace-badge">{badge}</span>
                    <span className="trace-agent-name">{agent}</span>
                  </div>
                  <div className="trace-col trace-col--novel" title={novel}>{novel}</div>
                  <div className="trace-col trace-col--chap">{typeof chap === 'number' ? chap : (chap || '—')}</div>
                  <div className="trace-col trace-col--tok trace-col--tok-in">{inTok || '—'}</div>
                  <div className="trace-col trace-col--tok trace-col--tok-out">{outTok || '—'}</div>
                  <div className="trace-col trace-col--dur">{fmtMs(t.durationMs) || '—'}</div>
                  <div className="trace-col trace-col--ts" title={t.ts}>{t.ts}</div>
                  <div className="trace-col trace-col--quick-delete">
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      disabled={deletingRowId === t.id}
                      onClick={async (e) => {
                        e.stopPropagation()
                        const ok = window.confirm('确认删除这条记录吗？')
                        if (!ok) return
                        setDeletingRowId(t.id)
                        try {
                          await deleteTraceById(t.id)
                        } finally {
                          setDeletingRowId('')
                        }
                      }}
                    >
                      {deletingRowId === t.id ? '删除中…' : '删除'}
                    </button>
                  </div>
                </div>
              )
            }}
            />
          </div>
        )}
      </div>
    </div>
  )
}
