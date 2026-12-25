import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  clearChapterPlan,
  clearChapterPlanChat,
  deletePlanStructure,
  formatApiErrorMessage,
  getChapterPlanChat,
  patchChapterPlanField,
  sseChapterPlanChat,
} from '../api'
import { buildChatMarkdownHtml } from '../refineUtils'
import { parseChapterRange } from '../chapterRangeUtils'
import { RefineConfirmModal } from './RefineModal'
import { VoEditField } from './OutlineShared'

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

/** 读取块纲：优先最宽覆盖区间（与后端落盘一致） */
function findBlockOutlineWide(blockOutlines, volKey, rangeLabel) {
  const br = parseChapterRange(rangeLabel)
  if (!br) return null
  const [ws, we] = br
  const safeVol = String(volKey || '').replace(/[/\\|:：]+/g, '·').trim()
  let best = null
  let bestSpan = -1
  Object.entries(blockOutlines || {}).forEach(([key, bo]) => {
    if (!bo || typeof bo !== 'object') return
    if (safeVol && !String(key).includes(safeVol)) return
    const r = parseChapterRange(bo.段落 || key)
    if (!r) return
    const [os, oe] = r
    if (os <= ws && oe >= we) {
      const span = oe - os
      if (span > bestSpan) {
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

function computePlanStatus({
  volStory,
  block,
  blockOutlines,
  volKey,
  blockRangeLabel,
  writtenChapters = [],
}) {
  const br = parseChapterRange(blockRangeLabel)
  const writtenSet = new Set((writtenChapters || []).map(Number))
  const hasVolStory = Boolean(String(volStory || '').trim())
  const hasBlockStory = Boolean(String(block?.块故事 || '').trim())

  let total = 0
  let planned = 0
  let firstGap = null
  if (br) {
    const [bs, be] = br
    total = be - bs + 1
    const outline = findBlockOutlineWide(blockOutlines, volKey, blockRangeLabel)
    const cards = cardsForWindow(outline, bs, be)
    for (let i = bs; i <= be; i += 1) {
      const ch = cards.find((c) => parseChapterNum(c.章节号) === i)
      const plot = String(ch?.本章剧情 || '').trim()
      if (plot) planned += 1
      else if (!writtenSet.has(i) && firstGap == null) firstGap = i
    }
  }

  const suggestions = []
  if (!hasVolStory) {
    suggestions.push('分析一下本卷还缺什么，帮我完善本卷故事')
  } else if (!hasBlockStory) {
    suggestions.push('当前块的块故事怎么写更合适？帮我梳理一下')
  } else if (firstGap != null) {
    const end = br ? Math.min(br[1], firstGap + 2) : firstGap + 2
    const label = end === firstGap ? `第${firstGap}章` : `第${firstGap}-${end}章`
    suggestions.push(`帮我规划${label}的剧情`)
  } else if (planned > 0 && planned < total) {
    suggestions.push('分析当前块还有哪些章需要补规划')
  } else {
    suggestions.push('复盘一下当前块剧情有没有逻辑漏洞')
  }
  suggestions.push('分析一下当前规划进度，建议下一步做什么')
  if (hasVolStory) suggestions.push('本卷故事节奏有没有问题？')
  if (hasBlockStory) suggestions.push('当前块故事和章节规划是否一致？')

  return {
    hasVolStory,
    hasBlockStory,
    total,
    planned,
    firstGap,
    suggestions: [...new Set(suggestions)].slice(0, 4),
    summary: !hasVolStory
      ? '本卷故事尚未填写，建议先从卷级目标聊起。'
      : !hasBlockStory
        ? '块故事还是空的，先把块级主线定下来再拆章。'
        : firstGap != null
          ? `已规划 ${planned}/${total} 章，建议从第 ${firstGap} 章继续。`
          : planned >= total && total > 0
            ? `本块 ${total} 章均已规划，可复盘或确认后开写。`
            : '告诉我你想改卷故事、块故事还是具体章节。',
  }
}

const ANALYZE_PROMPT = '请根据当前规划状态，分析进度、指出关键缺口，并给出具体的下一步建议。'

const GENERIC_PLOT_PLAN_MESSAGES = new Set([
  '',
  '剧情规划已更新',
  '规划内容已更新',
  '已更新',
  '规划内容已写入，详见上方章节卡或卷纲。',
  '规划内容已写入，详见右侧章节列表。',
])

const GENERIC_PLOT_PLAN_PREFIXES = [
  '我先从当前规划状态帮你分析',
  '规划内容已写入',
  '我暂时没能解析出完整回复',
]

function isGenericPlotPlanFallback(text) {
  const s = String(text || '').trim()
  if (!s) return true
  if (GENERIC_PLOT_PLAN_MESSAGES.has(s)) return true
  return GENERIC_PLOT_PLAN_PREFIXES.some((p) => s.startsWith(p))
}

function looksLikeRawPlotPlanJson(text) {
  const s = String(text || '').trim()
  return s.startsWith('{') || s.startsWith('```')
}

function extractMessageFromPlotPlanJson(raw) {
  if (!raw || typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  try {
    const parsed = JSON.parse(trimmed)
    const msg = parsed?.message
    if (typeof msg === 'string' && msg.trim()) return msg.trim()
    if (msg?.message && String(msg.message).trim()) return String(msg.message).trim()
    if (typeof msg === 'object' && msg) {
      let best = ''
      const walk = (obj, depth = 0) => {
        if (depth > 5 || !obj) return
        if (typeof obj === 'string') {
          const t = obj.trim()
          if (t.length > best.length && t.length >= 8 && !isGenericPlotPlanFallback(t)) best = t
          return
        }
        if (Array.isArray(obj)) {
          obj.slice(0, 20).forEach((x) => walk(x, depth + 1))
          return
        }
        if (typeof obj === 'object') {
          Object.entries(obj).forEach(([k, v]) => {
            if (['block_outline', 'outline_patch', 'volume_outline_patch', '章节列表'].includes(k)) return
            walk(v, depth + 1)
          })
        }
      }
      walk(msg)
      if (best) return best
    }
    for (const key of ['reply', 'analysis', 'content', 'text']) {
      const v = parsed?.[key]
      if (typeof v === 'string' && v.trim()) return v.trim()
    }
  } catch {
    const patterns = [
      /"message"\s*:\s*\{\s*"message"\s*:\s*"((?:\\.|[^"\\])*)"/s,
      /"message"\s*:\s*"((?:\\.|[^"\\])*)"/s,
    ]
    for (const pattern of patterns) {
      const m = trimmed.match(pattern)
      if (!m) continue
      try {
        const decoded = JSON.parse(`"${m[1]}"`)
        if (String(decoded).trim()) return String(decoded).trim()
      } catch {
        if (m[1].trim()) return m[1].trim()
      }
    }
  }
  const brace = trimmed.indexOf('{')
  if (brace > 0) {
    const prefix = trimmed.slice(0, brace).trim()
    if (prefix.length >= 8) return prefix
  }
  // 流式输出中 JSON 尚未闭合
  const partialPatterns = [
    /"message"\s*:\s*\{\s*"message"\s*:\s*"((?:\\.|[^"\\])*)$/s,
    /"message"\s*:\s*"((?:\\.|[^"\\])*)$/s,
  ]
  for (const pattern of partialPatterns) {
    const m = trimmed.match(pattern)
    if (!m?.[1]) continue
    try {
      const decoded = JSON.parse(`"${m[1]}"`)
      if (String(decoded).trim()) return String(decoded).trim()
    } catch {
      const raw = m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"')
      if (raw.trim()) return raw.trim()
    }
  }
  return ''
}

/** 流式阶段：从尚未完整的 JSON 中提取可读文本 */
function resolveStreamingPlotPlanDisplay(raw) {
  const text = String(raw || '')
  if (!text.trim()) return ''

  const fromJson = extractMessageFromPlotPlanJson(text)
  const fromProse = proseFromFailedJson(text)
  const candidate = fromJson.length >= fromProse.length ? fromJson : fromProse

  if (candidate.length >= 2 && !isGenericPlotPlanFallback(candidate)) {
    return candidate
  }

  const plain = text.trim()
  if (plain && !looksLikeRawPlotPlanJson(plain)) {
    return plain
  }

  return ''
}

function proseFromFailedJson(raw) {
  const text = String(raw || '').trim()
  if (!text.startsWith('{') && !text.startsWith('```')) return ''
  const lines = []
  for (const line of text.split('\n')) {
    let t = line.trim()
    if (!t || t === '{' || t === '}' || t === '},') continue
    if (/^"?(type|scope|block_index)"?\s*:/.test(t)) continue
    if (/^"(block_outline|outline_patch|volume_outline_patch)"\s*:/.test(t)) break
    t = t.replace(/^"[^"]+"\s*:\s*"?/, '').replace(/",?$/, '')
    t = t.replace(/\\n/g, '\n').replace(/\\"/g, '"')
    if (t.length >= 4 && !t.startsWith('{')) lines.push(t)
  }
  const joined = lines.join('\n').trim()
  return joined.length >= 20 ? joined : ''
}

function resolvePlotPlanAssistantText(streamed, finalMsg, streamText = '') {
  const sources = [streamed, streamText].filter(Boolean)
  let extracted = ''
  for (const src of sources) {
    const fromJson = extractMessageFromPlotPlanJson(src)
    const fromProse = proseFromFailedJson(src)
    const candidate = fromJson.length >= fromProse.length ? fromJson : fromProse
    if (candidate.length > extracted.length) extracted = candidate
  }

  const final = String(finalMsg || '').trim()

  if (extracted.length >= 20) {
    if (isGenericPlotPlanFallback(final) || extracted.length > final.length) {
      return extracted
    }
  }

  if (final && !isGenericPlotPlanFallback(final)) return final

  const streamPlain = String(streamed || '').trim()
  if (streamPlain && !looksLikeRawPlotPlanJson(streamPlain) && streamPlain.length >= 20) {
    return streamPlain
  }

  return extracted || final || '（回复解析失败，请重试或换一种问法）'
}

function PlotChatMarkdown({ text, streaming = false }) {
  const raw = String(text || '').trim()
  const html = useMemo(() => {
    if (streaming) return ''
    return buildChatMarkdownHtml(text)
  }, [text, streaming])

  if (streaming) {
    if (!raw) return null
    return (
      <div className="q-chat-content plot-chat-markdown agent-msg__streaming-plain">
        {raw}
      </div>
    )
  }

  if (!html) return null
  return (
    <div
      className="q-chat-content plot-chat-markdown markdown-body"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

function PlotMetaEditRow({ label, value, placeholder, onCommit }) {
  if (!onCommit) return null
  return (
    <div className="vol-detail-row plot-plan-meta-row">
      <span className="vol-detail-label">{label}</span>
      <span className="plot-plan-editable-story plot-plan-meta-value">
        <VoEditField
          value={String(value ?? '').trim()}
          placeholder={placeholder}
          trigger="click"
          onCommit={onCommit}
        />
      </span>
    </div>
  )
}

function PlotPlanBriefHeader({
  volKey,
  volStruct,
  block,
  blockRangeLabel,
  activeRange,
  windowLabel,
  onSaveVolField,
  onSaveBlockField,
}) {
  const volStory = String(
    volStruct?.本卷故事 || volStruct?.本卷目标 || volStruct?.核心目标 || '',
  ).trim()
  const volLevel = String(volStruct?.主角等级变化 || '').trim()
  const volStatus = String(volStruct?.主角处境变化 || '').trim()
  const volHanger = String(volStruct?.卷末期待位 || '').trim()
  const blockStory = String(block?.块故事 || '').trim()
  const blockPower = String(block?.主角修为锚点 || '').trim()
  const blockTurn = String(block?.转线类型 || '').trim()

  return (
    <section className="plot-plan-brief-header" aria-label="本卷与当前块">
      <div className="vol-outline-goal plot-plan-vol-story">
        <span className="vol-outline-label">本卷故事 · {volKey}</span>
        <div className="plot-plan-meta-block">
          <PlotMetaEditRow
            label="本卷故事"
            value={volStory}
            placeholder="（点击填写本卷故事）"
            onCommit={(v) => onSaveVolField('本卷故事', v)}
          />
          <PlotMetaEditRow
            label="等级"
            value={volLevel}
            placeholder="（点击填写主角等级变化）"
            onCommit={(v) => onSaveVolField('主角等级变化', v)}
          />
          <PlotMetaEditRow
            label="处境"
            value={volStatus}
            placeholder="（点击填写主角处境变化）"
            onCommit={(v) => onSaveVolField('主角处境变化', v)}
          />
          <PlotMetaEditRow
            label="卷末承接"
            value={volHanger}
            placeholder="（点击填写卷末期待位）"
            onCommit={(v) => onSaveVolField('卷末期待位', v)}
          />
        </div>
      </div>

      <div className="vol-seg-item plot-plan-block-panel">
        <div className="vol-seg-header plot-plan-block-head">
          <span className="plot-plan-block-plan-label">本块剧情规划·</span>
          <div className="plot-plan-block-head-left">
            {block.块标题 && blockRangeLabel && block.块标题 !== blockRangeLabel ? (
              <span className="vol-seg-block-title">{block.块标题}</span>
            ) : null}
            {activeRange ? (
              <span className="plot-plan-window-tag plot-plan-window-tag--inline">
                对话窗口：第{activeRange[0]}{activeRange[0] !== activeRange[1] ? `-${activeRange[1]}` : ''}章
              </span>
            ) : windowLabel ? (
              <span className="plot-plan-window-tag plot-plan-window-tag--inline">{windowLabel}</span>
            ) : null}
          </div>
        </div>

        <div className="plot-plan-meta-block">
          <PlotMetaEditRow
            label="块故事"
            value={blockStory}
            placeholder="（点击填写块故事）"
            onCommit={(v) => onSaveBlockField('块故事', v)}
          />
          <PlotMetaEditRow
            label="修为锚点"
            value={blockPower}
            placeholder="（点击填写主角修为锚点）"
            onCommit={(v) => onSaveBlockField('主角修为锚点', v)}
          />
          <PlotMetaEditRow
            label="转线类型"
            value={blockTurn}
            placeholder="（点击填写转线类型）"
            onCommit={(v) => onSaveBlockField('转线类型', v)}
          />
        </div>
      </div>
    </section>
  )
}

function cardsSignature(cards) {
  return (cards || [])
    .map((c) => `${parseChapterNum(c.章节号)}:${String(c.本章剧情 || '').trim()}`)
    .join('|')
}

function PlotPlanChapterSidebar({
  cards,
  writtenSet,
  activeRange,
  plannedInBlock,
  busy,
  updating,
  onDeleteChapter,
  onSaveChapterPlot,
}) {
  return (
    <aside className="plot-plan-chapter-sidebar" aria-label="章节剧情列表">
      <header className="plot-plan-chapter-section-head">
        <span className="vol-seg-section-label">章节剧情</span>
        <span className="plot-plan-chapter-count">
          {plannedInBlock}/{cards.length || 0} 章已规划
        </span>
      </header>
      {updating ? (
        <div className="plot-plan-sidebar-updating" role="status" aria-live="polite">
          <span className="plot-plan-sidebar-updating-dots" aria-hidden="true">
            <i /><i /><i />
          </span>
          正在更新中…
        </div>
      ) : null}
      <div className="plot-plan-chapter-scroll">
        {cards.length === 0 ? (
          <p className="plot-plan-empty-hint">暂无章节范围</p>
        ) : (
          cards.map((ch) => {
            const st = planStatus(ch, writtenSet)
            const n = parseChapterNum(ch.章节号)
            const active = activeRange && n != null && n >= activeRange[0] && n <= activeRange[1]
            const plot = String(ch.本章剧情 || '').trim()
            const canDelete = Boolean(plot) && st !== 'written'
            const canEdit = st !== 'written' && n != null
            return (
              <article
                key={ch.章节号}
                className={`vol-block-chapter-plan-item plot-plan-chapter-item ${st}${active ? ' active-window' : ''}${active && updating ? ' is-updating' : ''}`}
              >
                <div className="plot-plan-chapter-item-head">
                  <strong>{ch.章节号}</strong>
                  <div className="plot-plan-chapter-item-actions">
                    {canDelete ? (
                      <button
                        type="button"
                        className="plot-plan-chapter-delete"
                        disabled={busy}
                        onClick={() => onDeleteChapter(n, ch.章节号)}
                        aria-label={`删除${ch.章节号}规划`}
                      >
                        删除
                      </button>
                    ) : null}
                    <span>{statusLabel(st)}</span>
                  </div>
                </div>
                <p className="plot-plan-editable-story">
                  {canEdit ? (
                    <VoEditField
                      value={plot}
                      placeholder="尚未规划（点击填写）"
                      trigger="click"
                      onCommit={(text) => onSaveChapterPlot(n, text)}
                    />
                  ) : (
                    plot || '尚未规划'
                  )}
                </p>
              </article>
            )
          })
        )}
      </div>
    </aside>
  )
}

export default function PlotPlanStudio({
  open = false,
  embedded = false,
  onClose,
  novelName,
  volumeOutlines = {},
  outlineVolumes = {},
  blockOutlines = {},
  writtenChapters = [],
  initialVolKey = '',
  initialBlockIndex = 0,
  onBlockOutlineUpdate,
  onVolumeOutlineUpdate,
  onOutlineUpdate,
  onRequestConfirm,
}) {
  const volKeys = useMemo(
    () => Object.keys(volumeOutlines || {}).filter(Boolean),
    [volumeOutlines],
  )
  const [volKey, setVolKey] = useState(initialVolKey || volKeys[0] || '')
  const [blockIndex, setBlockIndex] = useState(initialBlockIndex || 0)
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [windowLabel, setWindowLabel] = useState('')
  const [winStart, setWinStart] = useState(1)
  const [winEnd, setWinEnd] = useState(3)
  const [sidebarUpdating, setSidebarUpdating] = useState(false)
  const [confirmDialog, setConfirmDialog] = useState(null)
  const bottomRef = useRef(null)
  const inputRef = useRef(null)
  const pendingCardsSigRef = useRef(null)
  const chatLoadRequestRef = useRef(0)
  const activeChatStreamRef = useRef(null)

  useEffect(() => {
    if (!open) {
      chatLoadRequestRef.current += 1
      try { activeChatStreamRef.current?.() } catch { /* noop */ }
      activeChatStreamRef.current = null
      setBusy(false)
    }
  }, [open])

  useEffect(() => () => {
    try { activeChatStreamRef.current?.() } catch { /* noop */ }
    activeChatStreamRef.current = null
  }, [])

  const closeConfirmDialog = useCallback((result) => {
    setConfirmDialog((prev) => {
      prev?.resolve?.(result)
      return null
    })
  }, [])

  const localRequestConfirm = useCallback(({
    title = '确认',
    message = '',
    confirmLabel = '确定',
    cancelLabel = '取消',
    danger = false,
  } = {}) => new Promise((resolve) => {
    setConfirmDialog({
      title,
      message,
      confirmLabel,
      cancelLabel,
      danger,
      resolve,
    })
  }), [])

  const requestConfirm = onRequestConfirm || localRequestConfirm

  const confirmModal = (
    <RefineConfirmModal
      open={!!confirmDialog}
      title={confirmDialog?.title ?? ''}
      message={confirmDialog?.message ?? ''}
      confirmLabel={confirmDialog?.confirmLabel ?? '确定'}
      cancelLabel={confirmDialog?.cancelLabel ?? '取消'}
      danger={!!confirmDialog?.danger}
      onConfirm={() => closeConfirmDialog(true)}
      onClose={() => closeConfirmDialog(false)}
    />
  )

  useEffect(() => {
    if (!open) {
      setConfirmDialog((prev) => {
        if (prev) prev.resolve?.(false)
        return null
      })
    }
  }, [open])

  useEffect(() => {
    if (!open || embedded) return undefined
    const prevHtml = document.documentElement.style.overflow
    const prevBody = document.body.style.overflow
    document.documentElement.style.overflow = 'hidden'
    document.body.style.overflow = 'hidden'
    return () => {
      document.documentElement.style.overflow = prevHtml
      document.body.style.overflow = prevBody
    }
  }, [open, embedded])

  useEffect(() => {
    if (open && initialVolKey && volKeys.includes(initialVolKey)) {
      setVolKey(initialVolKey)
    }
  }, [open, initialVolKey, volKeys])

  useEffect(() => {
    if (open && !volKey && volKeys.length) setVolKey(volKeys[0])
  }, [open, volKey, volKeys])

  const vo = useMemo(() => volumeOutlines[volKey] || {}, [volumeOutlines, volKey])
  const blocks = useMemo(
    () => (Array.isArray(vo.卷剧情块) ? vo.卷剧情块 : []),
    [vo],
  )
  const block = useMemo(
    () => blocks[blockIndex] || blocks[0] || {},
    [blocks, blockIndex],
  )
  useEffect(() => {
    if (!open) return
    const preferred = volKey === initialVolKey
      ? Number(initialBlockIndex) || 0
      : 0
    const next = blocks.length
      ? Math.max(0, Math.min(preferred, blocks.length - 1))
      : 0
    setBlockIndex(next)
  }, [open, volKey, initialVolKey, initialBlockIndex, blocks.length])
  const writtenSet = useMemo(
    () => new Set((writtenChapters || []).map(Number)),
    [writtenChapters],
  )
  const blockRangeLabel = String(block.对应章节 || '').trim()
  const blockTitle = String(block.块标题 || blockRangeLabel || `块${blockIndex + 1}`).trim()

  const volStruct = outlineVolumes?.[volKey] || {}
  const volStory = String(
    volStruct.本卷故事 || volStruct.本卷目标 || volStruct.核心目标 || '',
  ).trim()

  const blockOutline = useMemo(
    () => (blockRangeLabel ? findBlockOutlineWide(blockOutlines, volKey, blockRangeLabel) : null),
    [blockOutlines, volKey, blockRangeLabel],
  )

  const loadChat = useCallback(async () => {
    if (!open || !novelName || !volKey) return
    const requestId = ++chatLoadRequestRef.current
    setMessages([])
    setError('')
    try {
      const r = await getChapterPlanChat(novelName, volKey, blockIndex)
      if (requestId !== chatLoadRequestRef.current) return
      setMessages(r.data?.messages || [])
      if (r.data?.window_label) setWindowLabel(r.data.window_label)
      if (r.data?.win_start) setWinStart(r.data.win_start)
      if (r.data?.win_end) setWinEnd(r.data.win_end)
    } catch (loadError) {
      if (requestId === chatLoadRequestRef.current) {
        setError(formatApiErrorMessage(loadError, '加载规划对话失败'))
      }
    }
  }, [open, novelName, volKey, blockIndex])

  useEffect(() => {
    if (open) loadChat()
  }, [open, loadChat])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, busy, open])

  const blockRange = parseChapterRange(blockRangeLabel)
  const activeRange = parseChapterRange(windowLabel)
  const allCards = blockRange
    ? cardsForWindow(blockOutline, blockRange[0], blockRange[1])
    : cardsForWindow(blockOutline, winStart, winEnd)
  const plannedInBlock = allCards.filter((c) => String(c.本章剧情 || '').trim()).length
  const cardsSig = useMemo(() => cardsSignature(allCards), [allCards])
  const cardsSigRef = useRef(cardsSig)
  cardsSigRef.current = cardsSig
  const writtenInBlockCount = blockRange
    ? allCards.filter((c) => {
      const n = parseChapterNum(c.章节号)
      return n != null && writtenSet.has(n) && String(c.本章剧情 || '').trim()
    }).length
    : 0

  const planStatusInfo = useMemo(
    () => computePlanStatus({
      volStory,
      block,
      blockOutlines,
      volKey,
      blockRangeLabel,
      writtenChapters,
    }),
    [volStory, block, blockOutlines, volKey, blockRangeLabel, writtenChapters],
  )

  const startSidebarUpdating = useCallback(() => {
    pendingCardsSigRef.current = cardsSigRef.current
    setSidebarUpdating(true)
  }, [])

  const stopSidebarUpdating = useCallback(() => {
    setSidebarUpdating(false)
    pendingCardsSigRef.current = null
  }, [])

  // 章节内容落盘后结束动画
  useEffect(() => {
    if (!sidebarUpdating || pendingCardsSigRef.current == null) return
    if (cardsSig !== pendingCardsSigRef.current) {
      stopSidebarUpdating()
    }
  }, [sidebarUpdating, cardsSig, stopSidebarUpdating])

  useEffect(() => {
    if (!sidebarUpdating) return undefined
    const t = setTimeout(() => stopSidebarUpdating(), 8000)
    return () => clearTimeout(t)
  }, [sidebarUpdating, stopSidebarUpdating])

  const applyWindowFromEvent = (event) => {
    if (event.window_label) setWindowLabel(event.window_label)
    if (event.win_start != null) setWinStart(event.win_start)
    if (event.win_end != null) setWinEnd(event.win_end)
  }

  const patchField = async (scope, value, opts = {}) => {
    const { chapterNum = null, field = '' } = opts
    if (busy || !novelName || !volKey) return
    setBusy(true)
    setError('')
    try {
      const body = {
        vol_key: volKey,
        block_index: blockIndex,
        scope,
        value: String(value ?? '').trim(),
      }
      if (field) body.field = field
      if (chapterNum != null) body.chapter_num = chapterNum
      const r = await patchChapterPlanField(novelName, body)
      const data = r.data || {}
      if (scope === 'volume' && data.outline) {
        onOutlineUpdate?.(data.outline)
      }
      if (scope === 'block' && data.volume_outline) {
        onVolumeOutlineUpdate?.(volKey, data.volume_outline)
      }
      if (scope === 'chapter' && data.block_outline) {
        onBlockOutlineUpdate?.(data.block_outline, data.storage_key)
      }
    } catch (e) {
      setError(formatApiErrorMessage(e, '保存失败'))
    } finally {
      setBusy(false)
    }
  }

  const saveVolField = async (field, value) => {
    if (busy || !novelName || !volKey) return
    setBusy(true)
    setError('')
    try {
      const r = await patchChapterPlanField(novelName, {
        vol_key: volKey,
        block_index: blockIndex,
        scope: 'volume',
        field,
        value: String(value ?? '').trim(),
      })
      if (r.data?.outline) onOutlineUpdate?.(r.data.outline)
    } catch (e) {
      setError(formatApiErrorMessage(e, '保存失败'))
    } finally {
      setBusy(false)
    }
  }

  const saveBlockField = (field, value) => patchField('block', value, { field })
  const handleSaveChapterPlot = (chapterNum, text) => patchField('chapter', text, { chapterNum })

  const handleClearChat = async () => {
    if (busy || messages.length === 0) return
    const ok = await requestConfirm({
      title: '清空对话',
      message: '确定清空当前块的对话记录？规划内容（卷/块/章故事）不会受影响。',
      confirmLabel: '清空',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    setError('')
    try {
      await clearChapterPlanChat(novelName, volKey, blockIndex)
      setMessages([])
    } catch (e) {
      setError(formatApiErrorMessage(e, '清空对话失败'))
    } finally {
      setBusy(false)
    }
  }

  const handleSend = async (textOverride) => {
    const text = String(textOverride ?? input).trim()
    if (!text || busy) return
    setError('')
    if (!textOverride) setInput('')
    startSidebarUpdating()
    setMessages((prev) => [...prev, { role: 'user', content: text }, { role: 'assistant', content: '' }])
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
          if (event.type === 'plan_window') {
            applyWindowFromEvent(event)
            startSidebarUpdating()
          }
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
            setMessages((prev) => {
              const copy = [...prev]
              const last = copy[copy.length - 1]
              if (last?.role === 'assistant') {
                const display = resolvePlotPlanAssistantText(
                  last.content,
                  event.message?.message || '',
                  event.stream_text || '',
                )
                copy[copy.length - 1] = { ...last, content: display }
              }
              return copy
            })
            if (event.type === 'chating') {
              stopSidebarUpdating()
            }
            if (event.type === 'work') {
              applyWindowFromEvent(event)
              const scope = event.scope || 'chapter'
              if (scope === 'volume' && event.outline) {
                onOutlineUpdate?.(event.outline)
                stopSidebarUpdating()
              }
              if (event.volume_outline) {
                onVolumeOutlineUpdate?.(volKey, event.volume_outline)
                stopSidebarUpdating()
              }
              if (scope === 'chapter' && event.block_outline) {
                startSidebarUpdating()
                onBlockOutlineUpdate?.(event.block_outline, event.storage_key)
              }
              if (event.cascade_warning) {
                setError(event.cascade_warning)
              }
            }
          }
          if (event.type === 'error') {
            stopSidebarUpdating()
            setMessages((prev) => {
              const copy = [...prev]
              if (copy.length && copy[copy.length - 1]?.role === 'assistant' && !copy[copy.length - 1]?.content) {
                copy.pop()
              }
              return copy
            })
            setError(event.message || '对话失败')
          }
        },
        (err) => {
          stopSidebarUpdating()
          setError(err?.message || '连接失败')
        },
      )
      activeChatStreamRef.current = stream
      await stream.promise
      if (activeChatStreamRef.current === stream) {
        activeChatStreamRef.current = null
      }
    } catch (e) {
      stopSidebarUpdating()
      setError(e?.message || '发送失败')
    } finally {
      setBusy(false)
      inputRef.current?.focus()
    }
  }

  const handleDeleteChapter = async (chapterNum, chapterLabel) => {
    if (chapterNum == null || busy) return
    const label = chapterLabel || `第${chapterNum}章`
    const ok = await requestConfirm({
      title: '删除章节规划',
      message: `确定删除 ${label} 的章节规划？`,
      confirmLabel: '删除',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    setError('')
    try {
      const r = await deletePlanStructure(novelName, {
        scope: 'chapter',
        vol_key: volKey,
        block_index: blockIndex,
        chapter_num: chapterNum,
      })
      if (r.data?.block_outline) {
        onBlockOutlineUpdate?.(r.data.block_outline, r.data.storage_key)
      }
    } catch (e) {
      setError(formatApiErrorMessage(e, '删除失败'))
    } finally {
      setBusy(false)
    }
  }

  const handleClear = async (clearAllInBlock = false) => {
    const label = clearAllInBlock ? blockRangeLabel : (windowLabel || blockRangeLabel)
    let tip = clearAllInBlock
      ? `确定清空本块（${blockRangeLabel || '当前块'}）的未写章节规划？`
      : `确定清空 ${label || '当前窗口'} 的章节规划？`
    if (clearAllInBlock && writtenInBlockCount > 0) {
      tip += `\n\n已写正文的 ${writtenInBlockCount} 章规划将保留，不会被清空。`
    }
    const ok = await requestConfirm({
      title: clearAllInBlock ? '清空本块' : '清空章节规划',
      message: tip,
      confirmLabel: '清空',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    setError('')
    try {
      const r = await clearChapterPlan(novelName, {
        vol_key: volKey,
        block_index: blockIndex,
        window_label: windowLabel || blockRangeLabel,
        clear_all_in_block: clearAllInBlock,
      })
      if (r.data?.block_outline) {
        onBlockOutlineUpdate?.(r.data.block_outline, r.data.storage_key)
      } else {
        onBlockOutlineUpdate?.(null, '')
      }
      if (r.data?.skipped_written > 0) {
        setError(`已跳过 ${r.data.skipped_written} 章已写正文的规划`)
      }
    } catch (e) {
      setError(formatApiErrorMessage(e, '清空失败'))
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null

  if (!volKeys.length) {
    const emptyShell = (
      <div className={`plot-chat-shell${embedded ? ' plot-chat-shell--embedded' : ''} plot-chat-shell--empty`}>
        {!embedded && (
          <header className="plot-chat-topbar">
            <button type="button" className="plot-chat-back" onClick={onClose}>← 返回</button>
          </header>
        )}
        <p className="empty-hint">暂无卷纲数据。请先在「大纲」中完善卷结构，即可在写正文前做剧情规划。</p>
      </div>
    )
    return embedded ? (
      <>
        <div className="plot-chat-embedded">{emptyShell}</div>
        {!onRequestConfirm && confirmModal}
      </>
    ) : (
      <>
        <div className="plot-chat-overlay" role="dialog" aria-modal="true" aria-label="剧情规划">{emptyShell}</div>
        {!onRequestConfirm && confirmModal}
      </>
    )
  }

  const showWelcome = messages.length === 0 && !busy

  const shell = (
    <div className={`plot-chat-shell${embedded ? ' plot-chat-shell--embedded' : ''}`}>
      <header className="plot-chat-topbar">
        {embedded ? (
          <button type="button" className="plot-chat-close" onClick={onClose} aria-label="收起规划">
            退出
          </button>
        ) : (
          <button type="button" className="plot-chat-back" onClick={onClose}>
            ← 返回卷纲
          </button>
        )}

        <div className="plot-chat-scope">
          <div className="plot-chat-vol-pills" role="tablist" aria-label="选择卷">
            {volKeys.map((vk) => (
              <button
                key={vk}
                type="button"
                role="tab"
                aria-selected={volKey === vk}
                className={`plot-chat-pill${volKey === vk ? ' active' : ''}`}
                disabled={busy}
                onClick={() => setVolKey(vk)}
              >
                {vk}
              </button>
            ))}
          </div>
          {blocks.length > 0 && (
            <label className="plot-chat-block-picker">
              <span className="plot-chat-block-label">故事块切换：</span>
              <select
                className="plot-chat-block-select"
                value={blockIndex}
                disabled={busy}
                onChange={(e) => setBlockIndex(parseInt(e.target.value, 10) || 0)}
                aria-label="故事块"
              >
                {blocks.map((b, i) => (
                  <option key={i} value={i}>
                    {b.块标题 || b.对应章节 || `块${i + 1}`}
                  </option>
                ))}
              </select>
            </label>
          )}
          <span className="plot-chat-scope-hint">
            卷故事和块故事可以让 AI 分析生成之后手动填入
          </span>
        </div>

        <div className="plot-chat-topbar-actions">
          <button
            type="button"
            className="plot-chat-clear-btn"
            disabled={busy || messages.length === 0}
            title="清空当前块的对话记录"
            onClick={handleClearChat}
          >
            清空对话
          </button>
          <button
            type="button"
            className="plot-chat-clear-btn"
            disabled={busy || plannedInBlock === 0}
            title="清空本块未写章节的规划（已写正文保留）"
            onClick={() => handleClear(true)}
          >
            清空本块
          </button>
        </div>
      </header>

      <PlotPlanBriefHeader
        volKey={volKey}
        volStruct={volStruct}
        block={block}
        blockTitle={blockTitle}
        blockRangeLabel={blockRangeLabel}
        activeRange={activeRange}
        windowLabel={windowLabel}
        onSaveVolField={saveVolField}
        onSaveBlockField={saveBlockField}
      />

      <div className="plot-plan-workspace">
        <div className="plot-chat-body plot-chat-body--embedded">
          <main className="plot-chat-main">
          <div className="plot-chat-thread">
            {showWelcome && (
              <div className="plot-chat-welcome">
                <div className="plot-chat-welcome-avatar">✦</div>
                <div className="plot-chat-welcome-text">
                  <h2>剧情规划助手</h2>
                  <p>
                    上方本卷/块故事与右侧章节剧情均可<strong>点击编辑</strong>；左侧与 AI 对话规划。
                  </p>
                  <p className="plot-chat-welcome-status">{planStatusInfo.summary}</p>
                </div>
              </div>
            )}

            {messages.map((m, i) => {
              const isLastAssistant = (
                i === messages.length - 1 && m.role === 'assistant'
              )
              const isStreaming = busy && isLastAssistant
              const displayContent = m.role === 'assistant'
                ? (isStreaming
                  ? resolveStreamingPlotPlanDisplay(m.content)
                  : resolvePlotPlanAssistantText(m.content, m.content, m.content))
                : m.content
              const isPendingAssistant = isStreaming && !displayContent
              return (
                <div key={i} className={`q-chat-row ${m.role === 'user' ? 'user' : 'assistant'}`}>
                  <div className="q-chat-bubble">
                    <div className="q-chat-role">{m.role === 'user' ? '你' : 'AI'}</div>
                    {isPendingAssistant ? (
                      <div className="q-chat-typing" aria-label="正在思考">
                        <i /><i /><i />
                      </div>
                    ) : m.role === 'assistant' ? (
                      <PlotChatMarkdown text={displayContent} streaming={isStreaming} />
                    ) : (
                      <div className="q-chat-content">{displayContent}</div>
                    )}
                  </div>
                </div>
              )
            })}

            <div ref={bottomRef} />
          </div>

          <footer className="plot-chat-composer">
            {error ? (
              <div className="plot-chat-error" role="alert">{error}</div>
            ) : null}

            {(showWelcome || !busy) && (
              <div className="plot-chat-suggestions">
                {showWelcome && (
                  <button
                    type="button"
                    className="plot-chat-suggestion plot-chat-suggestion--primary"
                    disabled={busy}
                    onClick={() => handleSend(ANALYZE_PROMPT)}
                  >
                    分析当前进度
                  </button>
                )}
                {planStatusInfo.suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className="plot-chat-suggestion"
                    disabled={busy}
                    onClick={() => handleSend(s)}
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}

            <div className="plot-chat-input-bar">
              <textarea
                ref={inputRef}
                rows={1}
                placeholder="说说你的想法，或让我分析当前进度…"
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
              <button
                type="button"
                className="plot-chat-send"
                disabled={busy || !input.trim()}
                onClick={() => handleSend()}
                aria-label="发送"
              >
                {busy ? '…' : '↑'}
              </button>
            </div>

            <div className="plot-chat-composer-meta">
              <span>Enter 发送 · Shift+Enter 换行</span>
            </div>
          </footer>
        </main>
        </div>

        <PlotPlanChapterSidebar
          cards={allCards}
          writtenSet={writtenSet}
          activeRange={activeRange}
          plannedInBlock={plannedInBlock}
          busy={busy}
          updating={sidebarUpdating}
          onDeleteChapter={handleDeleteChapter}
          onSaveChapterPlot={handleSaveChapterPlot}
        />
      </div>
    </div>
  )

  if (embedded) {
    return (
      <>
        <div className="plot-chat-embedded">{shell}</div>
        {!onRequestConfirm && confirmModal}
      </>
    )
  }

  return (
    <>
      <div className="plot-chat-overlay" role="dialog" aria-modal="true" aria-label="剧情规划">
        {shell}
      </div>
      {!onRequestConfirm && confirmModal}
    </>
  )
}

/** 卷纲页：展示某剧情块下已规划的章节卡 */
export function VolBlockChapterPlans({
  block,
  blockIndex = 0,
  volKey,
  blockOutlines = {},
  onOpenPlotPlan,
}) {
  const [open, setOpen] = useState(false)
  const rangeLabel = String(block?.对应章节 || '').trim()
  const outline = useMemo(
    () => (rangeLabel ? findBlockOutlineWide(blockOutlines, volKey, rangeLabel) : null),
    [blockOutlines, volKey, rangeLabel],
  )
  const cards = useMemo(() => {
    const list = Array.isArray(outline?.章节列表) ? outline.章节列表 : []
    return list
      .filter((c) => String(c?.本章剧情 || '').trim())
      .sort((a, b) => (parseChapterNum(a.章节号) || 0) - (parseChapterNum(b.章节号) || 0))
  }, [outline])

  if (!rangeLabel) return null

  return (
    <div className="vol-block-chapter-plans">
      <div className="vol-block-chapter-plans-head">
        <button
          type="button"
          className="vol-block-chapter-plans-toggle"
          onClick={() => setOpen((v) => !v)}
        >
          <span>章节剧情</span>
          <span className="vol-block-chapter-plans-count">
            {cards.length > 0 ? `${cards.length} 章已规划` : '尚未规划'}
          </span>
          <span className="vol-block-chapter-plans-arrow">{open ? '▲' : '▼'}</span>
        </button>
        {onOpenPlotPlan && (
          <button
            type="button"
            className="btn-ghost btn-small"
            onClick={() => onOpenPlotPlan(volKey, blockIndex)}
          >
            💬 对话修改
          </button>
        )}
      </div>
      {open && (
        <div className="vol-block-chapter-plans-list">
          {cards.length === 0 ? (
            <p className="vol-block-chapter-plans-empty">暂无章节规划，点击「对话修改」开始规划</p>
          ) : (
            cards.map((ch) => (
              <article key={ch.章节号} className="vol-block-chapter-plan-item">
                <strong>{ch.章节号}</strong>
                <p>{String(ch.本章剧情 || '').trim()}</p>
              </article>
            ))
          )}
        </div>
      )}
    </div>
  )
}
