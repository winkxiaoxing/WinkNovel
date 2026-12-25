import { useCallback, useEffect, useRef, useState } from 'react'
import {
  approveChapterPlan,
  formatApiErrorMessage,
  getChapterPlanChat,
  sseChapterPlanChat,
} from '../api'

function parseChapterNum(label) {
  const m = String(label || '').match(/第\s*(\d+)\s*章/)
  return m ? parseInt(m[1], 10) : null
}

function planStatus(ch, writtenSet) {
  const n = parseChapterNum(ch?.章节号)
  if (n != null && writtenSet.has(n)) return 'written'
  const st = String(ch?.规划状态 || '').trim().toLowerCase()
  if (st === 'approved') return 'approved'
  if (st === 'written') return 'written'
  return 'draft'
}

function statusLabel(st) {
  if (st === 'written') return '已写'
  if (st === 'approved') return '已确认'
  return '草稿'
}

function findOutlineForWindow(blockOutlines, volKey, windowLabel) {
  const wm = String(windowLabel || '').match(/第\s*(\d+)\s*[-至~～]\s*(\d+)\s*章/)
  if (!wm) return null
  const ws = parseInt(wm[1], 10)
  const we = parseInt(wm[2], 10)
  const safeVol = String(volKey || '').replace(/[/\\|:：]+/g, '·').trim()
  let best = null
  let bestSpan = 1e9
  Object.entries(blockOutlines || {}).forEach(([key, bo]) => {
    if (!bo || typeof bo !== 'object') return
    if (safeVol && !String(key).includes(safeVol)) return
    const pm = String(bo.段落 || key).match(/第\s*(\d+)\s*[-至~～]\s*(\d+)\s*章/)
    if (!pm) return
    const os = parseInt(pm[1], 10)
    const oe = parseInt(pm[2], 10)
    if (os <= ws && oe >= we) {
      const span = oe - os
      if (span < bestSpan) {
        bestSpan = span
        best = bo
      }
    }
  })
  return best
}

function cardsForWindow(blockOutline, winStart, winEnd) {
  const list = Array.isArray(blockOutline?.章节列表) ? blockOutline.章节列表 : []
  const byNum = new Map()
  list.forEach((ch) => {
    const n = parseChapterNum(ch?.章节号)
    if (n != null) byNum.set(n, ch)
  })
  const out = []
  for (let i = winStart; i <= winEnd; i += 1) {
    out.push(byNum.get(i) || { 章节号: `第${i}章`, 本章剧情: '' })
  }
  return out
}

const SCOPE_HINT = {
  volume: '卷故事',
  block: '块故事',
  chapter: '章节剧情',
}

export default function BlockChapterPlanPanel({
  novelName,
  volKey,
  volumeOutline = {},
  blocks = [],
  blockOutlines = {},
  writtenChapters = [],
  onBlockOutlineUpdate,
  onVolumeOutlineUpdate,
  onOutlineUpdate,
}) {
  const [planOpen, setPlanOpen] = useState(false)
  const [blockIndex, setBlockIndex] = useState(0)
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [windowLabel, setWindowLabel] = useState('')
  const [winStart, setWinStart] = useState(1)
  const [winEnd, setWinEnd] = useState(10)
  const [localOutline, setLocalOutline] = useState(null)
  const [lastScope, setLastScope] = useState('')
  const logRef = useRef(null)

  const block = blocks[blockIndex] || blocks[0] || {}
  const writtenSet = new Set((writtenChapters || []).map(Number))

  const loadChat = useCallback(async () => {
    if (!novelName || !volKey) return
    try {
      const r = await getChapterPlanChat(novelName, volKey, blockIndex)
      setMessages(r.data?.messages || [])
      if (r.data?.window_label) setWindowLabel(r.data.window_label)
      if (r.data?.win_start) setWinStart(r.data.win_start)
      if (r.data?.win_end) setWinEnd(r.data.win_end)
    } catch {
      /* ignore */
    }
  }, [novelName, volKey, blockIndex])

  useEffect(() => {
    if (planOpen) loadChat()
  }, [planOpen, loadChat, blockIndex])

  useEffect(() => {
    if (!windowLabel) {
      setLocalOutline(null)
      return
    }
    setLocalOutline(findOutlineForWindow(blockOutlines, volKey, windowLabel))
  }, [blockOutlines, windowLabel, volKey])

  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight
    }
  }, [messages, busy])

  const cards = cardsForWindow(localOutline, winStart, winEnd)
  const plannedCount = cards.filter((c) => String(c.本章剧情 || '').trim()).length

  const handleSend = async () => {
    const text = input.trim()
    if (!text || busy) return
    setError('')
    setInput('')
    const nextMessages = [...messages, { role: 'user', content: text }, { role: 'assistant', content: '' }]
    setMessages(nextMessages)
    setBusy(true)
    try {
      let hasDisplayDelta = false
      const stream = sseChapterPlanChat(
        novelName,
        {
          vol_key: volKey,
          block_index: blockIndex,
          message: text,
          window_label: windowLabel,
          history: messages.slice(-12),
        },
        (event) => {
          if (event.type === 'display_delta' && event.delta) {
            hasDisplayDelta = true
            setMessages((prev) => {
              const copy = [...prev]
              const last = copy[copy.length - 1]
              if (last?.role === 'assistant') {
                copy[copy.length - 1] = { ...last, content: `${last.content || ''}${event.delta}` }
              }
              return copy
            })
            return
          }
          if (event.type === 'delta' && event.delta) {
            if (hasDisplayDelta) return
            setMessages((prev) => {
              const copy = [...prev]
              const last = copy[copy.length - 1]
              if (last?.role === 'assistant') {
                copy[copy.length - 1] = { ...last, content: (last.content || '') + event.delta }
              }
              return copy
            })
          }
          if (event.type === 'chating' || event.type === 'work') {
            const msg = event.message?.message || ''
            if (msg) {
              setMessages((prev) => {
                const copy = [...prev]
                const last = copy[copy.length - 1]
                if (last?.role === 'assistant') {
                  copy[copy.length - 1] = { ...last, content: msg }
                }
                return copy
              })
            }
            if (event.type === 'work') {
              const scope = event.scope || 'chapter'
              setLastScope(scope)
              if (scope === 'volume' && event.outline) {
                onOutlineUpdate?.(event.outline)
              }
              if (scope === 'block' && event.volume_outline) {
                onVolumeOutlineUpdate?.(volKey, event.volume_outline)
              }
              if (scope === 'chapter' && event.block_outline) {
                setLocalOutline(event.block_outline)
                if (event.window_label) setWindowLabel(event.window_label)
                onBlockOutlineUpdate?.(event.block_outline, event.storage_key)
              }
              if (event.cascade_warning) {
                setError(event.cascade_warning)
              }
            }
          }
          if (event.type === 'error') {
            setError(event.message || '对话失败')
          }
        },
        (err) => setError(err?.message || '连接失败'),
      )
      await stream.promise
    } catch (e) {
      setError(e?.message || '发送失败')
    } finally {
      setBusy(false)
    }
  }

  const handleApprove = async () => {
    setBusy(true)
    setError('')
    try {
      const r = await approveChapterPlan(novelName, {
        vol_key: volKey,
        block_index: blockIndex,
        window_label: windowLabel,
      })
      if (r.data?.block_outline) {
        setLocalOutline(r.data.block_outline)
        onBlockOutlineUpdate?.(r.data.block_outline, r.data.storage_key)
      }
    } catch (e) {
      setError(formatApiErrorMessage(e, '确认失败'))
    } finally {
      setBusy(false)
    }
  }

  const volStory = String(volumeOutline?.本卷故事 || '').slice(0, 120)

  return (
    <div className="block-chapter-plan block-chapter-plan--volume">
      <button
        type="button"
        className="block-chapter-plan-toggle"
        onClick={() => setPlanOpen((v) => !v)}
      >
        <span>剧情规划</span>
        <span className="block-chapter-plan-meta">
          对话式 · 卷 / 块 / 章
          {lastScope ? ` · 上次：${SCOPE_HINT[lastScope] || lastScope}` : ''}
        </span>
        <span className="block-chapter-plan-arrow">{planOpen ? '▲' : '▼'}</span>
      </button>

      {planOpen && (
        <div className="block-chapter-plan-body">
          <p className="block-chapter-plan-intro">
            像「脑洞共创」一样自由聊天：可改<strong>本卷故事</strong>、某<strong>块故事</strong>，或<strong>章节剧情</strong>。
            使用本书已配置的<strong>块纲 Agent</strong> 模型。
          </p>
          {error ? <p className="block-chapter-plan-error">{error}</p> : null}

          <div className="block-chapter-plan-toolbar">
            <label className="block-plan-focus-label">
              章节规划焦点块
              <select
                value={blockIndex}
                disabled={busy}
                onChange={(e) => setBlockIndex(parseInt(e.target.value, 10) || 0)}
              >
                {blocks.map((b, i) => (
                  <option key={i} value={i}>
                    {b.块标题 || b.对应章节 || `块${i + 1}`}
                  </option>
                ))}
              </select>
            </label>
            {windowLabel ? (
              <span className="block-plan-window-tag">{windowLabel} · {plannedCount} 章已规划</span>
            ) : null}
          </div>

          <div className="block-chapter-plan-split">
            <div className="block-chapter-plan-chat">
              <div className="continue-chat-log block-plan-chat-log outline-chat-log" ref={logRef}>
                {messages.length === 0 && (
                  <p className="continue-chat-empty">
                    示例：「把本卷故事节奏放慢」 / 「块2改成…」 / 「规划{windowLabel || '第1-10章'}」
                  </p>
                )}
                {messages.map((m, i) => (
                  <div key={i} className={`continue-chat-bubble is-${m.role}`}>
                    <span className="continue-chat-role">{m.role === 'user' ? '你' : 'AI'}</span>
                    <div className="continue-chat-content">{m.content}</div>
                  </div>
                ))}
                {busy && messages[messages.length - 1]?.role === 'assistant' && !messages[messages.length - 1]?.content && (
                  <p className="continue-chat-empty">正在思考…</p>
                )}
              </div>
              <div className="continue-chat-compose block-plan-compose">
                <textarea
                  rows={3}
                  placeholder="输入想法… Enter 发送，Shift+Enter 换行"
                  value={input}
                  disabled={busy}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      handleSend()
                    }
                  }}
                />
                <div className="block-plan-compose-actions">
                  <button type="button" className="btn-secondary" disabled={busy || plannedCount === 0} onClick={handleApprove}>
                    确认本章窗口
                  </button>
                  <button type="button" className="btn-primary" disabled={busy || !input.trim()} onClick={handleSend}>
                    {busy ? '处理中…' : '发送'}
                  </button>
                </div>
              </div>
            </div>

            <div className="block-chapter-plan-preview">
              <div className="block-chapter-plan-preview-section">
                <div className="block-chapter-plan-cards-head"><strong>本卷故事</strong></div>
                <p className="block-chapter-plan-preview-text">{volStory || '（见大纲卷结构）'}</p>
              </div>
              <div className="block-chapter-plan-preview-section">
                <div className="block-chapter-plan-cards-head">
                  <strong>当前块 · {block.对应章节 || ''}</strong>
                </div>
                <p className="block-chapter-plan-preview-text">
                  {String(block.块故事 || '').slice(0, 280) || '（暂无块故事）'}
                </p>
              </div>
              <div className="block-chapter-plan-cards">
                <div className="block-chapter-plan-cards-head">
                  <strong>章节卡 · {windowLabel || '—'}</strong>
                </div>
                <div className="block-chapter-plan-card-list">
                  {cards.map((ch) => {
                    const st = planStatus(ch, writtenSet)
                    return (
                      <div key={ch.章节号} className={`block-chapter-plan-card ${st}`}>
                        <div className="block-chapter-plan-card-head">
                          <span>{ch.章节号}</span>
                          <span className={`block-plan-status is-${st}`}>{statusLabel(st)}</span>
                        </div>
                        <p className="block-chapter-plan-card-plot">
                          {String(ch.本章剧情 || '').trim() || '（尚未规划）'}
                        </p>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
