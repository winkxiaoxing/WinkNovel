import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import JSZip from 'jszip'
import {
  SERIES_EXPORT_HEIGHT,
  SERIES_EXPORT_WIDTH,
  captureSeriesPng,
  tipExportFolderName,
  tipsInNumberRange,
} from './writingTipExport'
import {
  WRITING_TIP_CATEGORIES,
  WRITING_TIPS,
  getFeaturedWritingTipId,
  getWritingTipById,
  setFeaturedWritingTipId,
  subscribeFeaturedWritingTip,
} from '../data/writingTips'
import { safeStorageGet, safeStorageSet } from '../safeStorage'
import WritingTipIllustration from './WritingTipIllustration'
import './writing-tips.css'

const TIPS_RAIL_COLLAPSED_KEY = 'winknovel:writingTipsRailCollapsed:v1'
const TIPS_SHARE_MODE_KEY = 'winknovel:writingTipsShareMode:v1'
const TIPS_SERIES_SLIDE_KEY = 'winknovel:writingTipsSeriesSlide:v1'

const SERIES_RATIO_LABEL = '3:4'
const SERIES_SIZE_LABEL = '1080×1440'
const EXPORT_WIDTH = SERIES_EXPORT_WIDTH
const EXPORT_HEIGHT = SERIES_EXPORT_HEIGHT
const TIP_NUMBER_MIN = Math.min(...WRITING_TIPS.map((item) => Number(item.number)))
const TIP_NUMBER_MAX = Math.max(...WRITING_TIPS.map((item) => Number(item.number)))

const VIEW_MODES = [
  { id: 'read', label: '精读' },
  { id: 'series', label: '系列卡' },
]

const SERIES_SLIDES = [
  { id: 'cover', label: '①封面', short: '封面', kind: 'cover' },
  { id: 'answer', label: '②解答', short: '解答', kind: 'answer' },
]

function normalizeViewMode(saved) {
  if (saved === 'quote' || saved === 'letter') return 'series'
  return VIEW_MODES.some((item) => item.id === saved) ? saved : 'read'
}

function matchesQuery(tip, query) {
  const keyword = query.trim().toLocaleLowerCase('zh-CN')
  if (!keyword) return true
  const haystack = [
    tip.title,
    tip.category,
    tip.genreLabel,
    tip.quote,
    tip.homeIntro,
    ...(tip.paragraphs || []),
    ...(tip.points || []).flatMap((point) => [point.title, point.detail]),
  ].join(' ').toLocaleLowerCase('zh-CN')
  return haystack.includes(keyword)
}

function tipHookLine(tip) {
  if (tip?.quote) return tip.quote
  return tip.titleLine1
    ? `${tip.titleLine1}${tip.titleLine2 ? `，${tip.titleLine2}` : ''}`
    : tip.title
}

function isLyricTip(tip) {
  return tip?.format === 'lyric'
}

function seriesKickerLabel(tip) {
  if (isLyricTip(tip)) return '如何写：'
  return '本期问题'
}

function seriesSignLabel(tip) {
  if (isLyricTip(tip)) return '- 美文 · 风月入笺 -'
  return `- ${tip.category} · 写作干货 -`
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

function paddedTipNumber(value) {
  return String(value).padStart(3, '0')
}

async function waitForNextPaint() {
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
}

function ViewModeSwitcher({ mode, onChange }) {
  return (
    <div className="writing-tips-share-switch" role="tablist" aria-label="展示样式">
      {VIEW_MODES.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={mode === item.id}
          className={mode === item.id ? 'is-active' : undefined}
          onClick={() => onChange(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

function SeriesSlideNav({ slideId, onChange }) {
  return (
    <div className="writing-tip-series-nav" role="tablist" aria-label="系列卡片页">
      {SERIES_SLIDES.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={slideId === item.id}
          className={slideId === item.id ? 'is-active' : undefined}
          onClick={() => onChange(item.id)}
          title={item.label}
        >
          {item.short}
        </button>
      ))}
    </div>
  )
}

function BatchExportDialog({
  open,
  from,
  to,
  filteredTips,
  exporting,
  progress,
  onFromChange,
  onToChange,
  onClose,
  onConfirm,
}) {
  useEffect(() => {
    if (!open || exporting) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, exporting, onClose])

  if (!open) return null
  const selected = tipsInNumberRange(WRITING_TIPS, from, to)
  const count = selected.length

  return (
    <div className="writing-tip-batch" role="presentation">
      <button
        type="button"
        className="writing-tip-batch-backdrop"
        aria-label="关闭批量导出"
        disabled={exporting}
        onClick={onClose}
      />
      <div className="writing-tip-batch-dialog" role="dialog" aria-modal="true" aria-labelledby="writing-tip-batch-title">
        <p className="writing-tip-batch-kicker">系列卡</p>
        <h2 id="writing-tip-batch-title">批量导出</h2>
        <p className="writing-tip-batch-copy">按期号选择范围。每条干货一个文件夹，内含封面和解答两张图。</p>

        <div className="writing-tip-batch-range">
          <label>
            <span>起始期号</span>
            <input
              type="number"
              min={TIP_NUMBER_MIN}
              max={TIP_NUMBER_MAX}
              value={from}
              disabled={exporting}
              onChange={(event) => onFromChange(event.target.value)}
            />
          </label>
          <span className="writing-tip-batch-range-sep" aria-hidden="true">至</span>
          <label>
            <span>结束期号</span>
            <input
              type="number"
              min={TIP_NUMBER_MIN}
              max={TIP_NUMBER_MAX}
              value={to}
              disabled={exporting}
              onChange={(event) => onToChange(event.target.value)}
            />
          </label>
        </div>

        <div className="writing-tip-batch-presets">
          <button
            type="button"
            disabled={exporting || filteredTips.length === 0}
            onClick={() => {
              onFromChange(String(filteredTips[0].number))
              onToChange(String(filteredTips[filteredTips.length - 1].number))
            }}
          >
            当前列表 · {filteredTips.length}
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={() => {
              onFromChange(String(TIP_NUMBER_MIN))
              onToChange(String(TIP_NUMBER_MAX))
            }}
          >
            全部 · {WRITING_TIPS.length}
          </button>
        </div>

        <p className="writing-tip-batch-summary">
          {exporting && progress
            ? `正在导出 ${progress.current} / ${progress.total} · ${progress.title}`
            : count > 0
              ? `将导出 ${count} 条，共 ${count * SERIES_SLIDES.length} 张图`
              : '这个范围内没有干货，请调整期号'}
        </p>

        <div className="writing-tip-batch-actions">
          <button type="button" onClick={onClose} disabled={exporting}>取消</button>
          <button type="button" className="is-primary" onClick={onConfirm} disabled={exporting || count === 0}>
            {exporting ? '导出中…' : '开始导出'}
          </button>
        </div>
      </div>
    </div>
  )
}

function SeriesFrame({ children, tone = 'paper', frameRef, exportMode = false, style }) {
  return (
    <div
      ref={frameRef}
      className={`writing-tip-series-frame writing-tip-series-frame--${tone}${exportMode ? ' is-export' : ''}`}
      data-ratio={SERIES_RATIO_LABEL}
      data-size={SERIES_SIZE_LABEL}
      style={style}
    >
      {children}
    </div>
  )
}

function CoverSlide({ tip, titleId, frameRef, exportMode }) {
  return (
    <SeriesFrame tone="paper" frameRef={frameRef} exportMode={exportMode}>
      <div className={`writing-tip-series-cover${isLyricTip(tip) ? ' writing-tip-series-cover--lyric' : ''}`}>
        <p className="writing-tip-series-kicker">{seriesKickerLabel(tip)}</p>
        <h1 id={titleId} className={`writing-tip-series-hook${isLyricTip(tip) ? ' writing-tip-series-hook--lyric' : ''}`}>
          “{tipHookLine(tip)}”
        </h1>
        <p className="writing-tip-series-sign">{seriesSignLabel(tip)}</p>
      </div>
    </SeriesFrame>
  )
}

function AnswerSlide({ tip, titleId, frameRef, exportMode }) {
  if (isLyricTip(tip)) {
    const paragraphs = tip.paragraphs || []
    return (
      <SeriesFrame tone="paper" frameRef={frameRef} exportMode={exportMode}>
        <div className="writing-tip-series-answer writing-tip-series-answer--lyric">
          <h1 id={titleId} className="writing-tip-series-lyric-title">
            {tipHookLine(tip)}
          </h1>
          {(tip.homeIntro || tip.summary) ? (
            <p className="writing-tip-series-lyric-deck">{tip.homeIntro || tip.summary}</p>
          ) : null}
          <div className="writing-tip-series-lyric-body">
            {paragraphs.map((paragraph, index) => (
              <p key={`${tip.id}-p-${index}`}>{paragraph}</p>
            ))}
          </div>
          <div className="writing-tip-series-illustration writing-tip-series-illustration--lyric">
            <WritingTipIllustration tip={tip} eager={exportMode} />
          </div>
          <p className="writing-tip-series-sign writing-tip-series-sign--lyric-foot">
            {seriesSignLabel(tip)}
          </p>
        </div>
      </SeriesFrame>
    )
  }

  const intro = tip.homeIntro || tip.summary
  const points = (tip.points || []).slice(0, 4)

  return (
    <SeriesFrame tone="paper" frameRef={frameRef} exportMode={exportMode}>
      <div className="writing-tip-series-answer">
        <header className="writing-tip-series-answer-head">
          <p className="writing-tip-series-sign writing-tip-series-sign--top">- 见字如晤 -</p>
          <h1 id={titleId} className="writing-tip-series-answer-title">{tip.title}</h1>
        </header>

        {intro ? (
          <div className="writing-tip-series-answer-verdict">
            <span>核心判断</span>
            <p>{intro}</p>
          </div>
        ) : null}

        <div className="writing-tip-series-illustration">
          <WritingTipIllustration tip={tip} eager={exportMode} />
        </div>

        {points.length > 0 ? (
          <ol className="writing-tip-series-answer-points">
            {points.map((point, index) => (
              <li key={`${tip.id}-${point.title}-${index}`}>
                <span className="writing-tip-series-answer-num">{String(index + 1).padStart(2, '0')}</span>
                <div>
                  <strong>{point.title}</strong>
                  <p>{point.detail}</p>
                </div>
              </li>
            ))}
          </ol>
        ) : null}

        <footer className="writing-tip-series-answer-foot">
          {tip.checklist ? (
            <p className="writing-tip-series-closing">“{tip.checklist}”</p>
          ) : null}
          <p className="writing-tip-series-sign">{seriesSignLabel(tip)}</p>
        </footer>
      </div>
    </SeriesFrame>
  )
}

function SlideBySpec({ tip, spec, titleId, frameRef, exportMode }) {
  if (spec.kind === 'answer') {
    return <AnswerSlide tip={tip} titleId={titleId} frameRef={frameRef} exportMode={exportMode} />
  }
  return <CoverSlide tip={tip} titleId={titleId} frameRef={frameRef} exportMode={exportMode} />
}

function ScaledSeriesCapture({ children }) {
  const shellRef = useRef(null)
  const [scale, setScale] = useState(0.45)

  useEffect(() => {
    const shell = shellRef.current
    if (!shell) return undefined
    const update = () => {
      const width = shell.clientWidth || EXPORT_WIDTH * 0.45
      setScale(Math.max(0.2, Math.min(1, width / EXPORT_WIDTH)))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(shell)
    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={shellRef}
      className="writing-tip-series-capture"
      style={{ height: `${EXPORT_HEIGHT * scale}px` }}
    >
      <div
        className="writing-tip-series-capture-inner"
        style={{ transform: `scale(${scale})` }}
      >
        {children}
      </div>
    </div>
  )
}

function TipSeriesDeck({ tip, slideId, onSlideChange, exporting, exportLabel, onExport, onBatchOpen }) {
  const slideIndex = SERIES_SLIDES.findIndex((item) => item.id === slideId)
  const safeIndex = slideIndex >= 0 ? slideIndex : 0
  const current = SERIES_SLIDES[safeIndex]

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'ArrowLeft' && safeIndex > 0) {
        onSlideChange(SERIES_SLIDES[safeIndex - 1].id)
      }
      if (event.key === 'ArrowRight' && safeIndex < SERIES_SLIDES.length - 1) {
        onSlideChange(SERIES_SLIDES[safeIndex + 1].id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [safeIndex, onSlideChange])

  return (
    <div className="writing-tip-stage writing-tip-stage--series" aria-label="系列卡片预览">
      <div className="writing-tip-series-top">
        <SeriesSlideNav slideId={current.id} onChange={onSlideChange} />
        <div className="writing-tip-series-actions">
          <button
            type="button"
            className="writing-tip-series-action"
            onClick={onBatchOpen}
            disabled={exporting}
          >
            批量导出
          </button>
          <button
            type="button"
            className="writing-tip-series-action is-primary"
            onClick={onExport}
            disabled={exporting}
          >
            {exporting ? exportLabel : '一键导出两张'}
          </button>
        </div>
      </div>

      <div className="writing-tip-series-stage-row">
        <button
          type="button"
          className="writing-tip-series-arrow"
          disabled={safeIndex === 0}
          onClick={() => onSlideChange(SERIES_SLIDES[safeIndex - 1].id)}
          aria-label="上一张"
        >
          ‹
        </button>

        <ScaledSeriesCapture>
          <SlideBySpec tip={tip} spec={current} titleId="writing-tip-title" />
        </ScaledSeriesCapture>

        <button
          type="button"
          className="writing-tip-series-arrow"
          disabled={safeIndex === SERIES_SLIDES.length - 1}
          onClick={() => onSlideChange(SERIES_SLIDES[safeIndex + 1].id)}
          aria-label="下一张"
        >
          ›
        </button>
      </div>

      <div className="writing-tip-series-meta">
        <span>{safeIndex + 1} / {SERIES_SLIDES.length}</span>
        <span>统一画幅 {SERIES_RATIO_LABEL} · {SERIES_SIZE_LABEL}@2x</span>
        <span>封面 + 解答</span>
      </div>
    </div>
  )
}

function SeriesExportRack({ tip, frameRefs }) {
  return (
    <div className="writing-tip-export-rack" aria-hidden="true">
      {SERIES_SLIDES.map((spec, index) => (
        <SlideBySpec
          key={`export-${spec.id}`}
          tip={tip}
          spec={spec}
          frameRef={(node) => {
            frameRefs.current[index] = node
          }}
          exportMode
        />
      ))}
    </div>
  )
}

export default function WritingTipsView({ seriesEmbed = false }) {
  const activeItemRef = useRef(null)
  const exportFrameRefs = useRef([])
  const [category, setCategory] = useState('全部')
  const [query, setQuery] = useState('')
  const [railCollapsed, setRailCollapsed] = useState(() => (
    seriesEmbed ? true : safeStorageGet(TIPS_RAIL_COLLAPSED_KEY, '0') === '1'
  ))
  const [viewMode, setViewMode] = useState(() => (
    seriesEmbed ? 'read' : normalizeViewMode(safeStorageGet(TIPS_SHARE_MODE_KEY, 'read'))
  ))
  const [seriesSlide, setSeriesSlide] = useState(() => {
    const saved = safeStorageGet(TIPS_SERIES_SLIDE_KEY, 'cover')
    return SERIES_SLIDES.some((item) => item.id === saved) ? saved : 'cover'
  })
  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState(null)
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchFrom, setBatchFrom] = useState(String(TIP_NUMBER_MIN))
  const [batchTo, setBatchTo] = useState(String(TIP_NUMBER_MAX))
  const [rackTipId, setRackTipId] = useState(null)
  const [featuredId, setFeaturedId] = useState(() => getFeaturedWritingTipId())
  const [activeId, setActiveId] = useState(() => getFeaturedWritingTipId() || WRITING_TIPS[0]?.id)

  useEffect(() => subscribeFeaturedWritingTip(setFeaturedId), [])

  const filteredTips = useMemo(() => WRITING_TIPS.filter((item) => (
    (category === '全部' || item.category === category) && matchesQuery(item, query)
  )), [category, query])

  useEffect(() => {
    if (filteredTips.length > 0 && !filteredTips.some((item) => item.id === activeId)) {
      setActiveId(filteredTips[0].id)
    }
  }, [filteredTips, activeId])

  const tip = getWritingTipById(activeId) || filteredTips[0] || WRITING_TIPS[0]
  const rackTip = getWritingTipById(rackTipId) || tip
  const tipId = tip?.id
  const isShareView = viewMode === 'series'

  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: 'nearest' })
  }, [tipId, category, query])

  useEffect(() => {
    setSeriesSlide('cover')
    safeStorageSet(TIPS_SERIES_SLIDE_KEY, 'cover')
  }, [tipId])

  const setRailVisibility = useCallback((collapsed) => {
    setRailCollapsed(collapsed)
    safeStorageSet(TIPS_RAIL_COLLAPSED_KEY, collapsed ? '1' : '0')
  }, [])

  const changeViewMode = useCallback((mode) => {
    if (seriesEmbed) return
    setViewMode(mode)
    safeStorageSet(TIPS_SHARE_MODE_KEY, mode)
    if (mode === 'series') {
      setRailCollapsed(true)
      safeStorageSet(TIPS_RAIL_COLLAPSED_KEY, '1')
    }
  }, [seriesEmbed])

  const changeSeriesSlide = useCallback((slideId) => {
    setSeriesSlide(slideId)
    safeStorageSet(TIPS_SERIES_SLIDE_KEY, slideId)
  }, [])

  const captureCurrentRack = useCallback(async (zipFolder, item) => {
    const no = paddedTipNumber(item.number)
    for (let i = 0; i < SERIES_SLIDES.length; i += 1) {
      const node = exportFrameRefs.current[i]
      if (!node) continue
      const dataUrl = await captureSeriesPng(node)
      if (!dataUrl) continue
      zipFolder.file(`${no}-${i + 1}-${SERIES_SLIDES[i].short}.png`, dataUrl.split(',')[1], { base64: true })
    }
  }, [])

  const withExportRack = useCallback(async (work) => {
    const rack = document.querySelector('.writing-tip-export-rack')
    rack?.classList.add('is-capturing')
    try {
      await waitForNextPaint()
      if (document.fonts?.ready) await document.fonts.ready
      await work()
    } finally {
      rack?.classList.remove('is-capturing')
      flushSync(() => setRackTipId(null))
    }
  }, [])

  const exportSeriesZip = useCallback(async () => {
    if (!tip || exporting) return
    setExporting(true)
    setExportProgress({ current: 1, total: 1, title: tip.title })
    try {
      await withExportRack(async () => {
        const zip = new JSZip()
        const folder = zip.folder(tipExportFolderName(tip)) || zip
        await captureCurrentRack(folder, tip)
        downloadBlob(await zip.generateAsync({ type: 'blob' }), `wink-tip-${paddedTipNumber(tip.number)}-douyin-2.zip`)
      })
    } catch (error) {
      console.error('export series failed', error)
      window.alert('导出失败，请重试一次。若仍失败，可先刷新页面再导出。')
    } finally {
      setExporting(false)
      setExportProgress(null)
    }
  }, [captureCurrentRack, exporting, tip, withExportRack])

  const openBatchExport = useCallback(() => {
    if (exporting) return
    const first = filteredTips[0] || tip
    const last = filteredTips[filteredTips.length - 1] || tip
    setBatchFrom(String(first?.number ?? TIP_NUMBER_MIN))
    setBatchTo(String(last?.number ?? TIP_NUMBER_MAX))
    setBatchOpen(true)
  }, [exporting, filteredTips, tip])

  const exportBatchZip = useCallback(async () => {
    if (exporting) return
    const selected = tipsInNumberRange(WRITING_TIPS, batchFrom, batchTo)
    if (selected.length === 0) return
    setExporting(true)
    setExportProgress({ current: 0, total: selected.length, title: selected[0].title })
    const failed = []
    try {
      await withExportRack(async () => {
        const zip = new JSZip()
        for (let index = 0; index < selected.length; index += 1) {
          const item = selected[index]
          flushSync(() => {
            setExportProgress({ current: index + 1, total: selected.length, title: item.title })
            setRackTipId(item.id)
          })
          await waitForNextPaint()
          try {
            await captureCurrentRack(zip.folder(tipExportFolderName(item)) || zip, item)
          } catch (error) {
            console.error('export tip failed', item.id, error)
            failed.push(paddedTipNumber(item.number))
          }
          await new Promise((resolve) => window.setTimeout(resolve, 20))
        }
        const fromNo = paddedTipNumber(Math.min(Number(batchFrom), Number(batchTo)))
        const toNo = paddedTipNumber(Math.max(Number(batchFrom), Number(batchTo)))
        downloadBlob(await zip.generateAsync({ type: 'blob' }), `wink-tips-${fromNo}-${toNo}.zip`)
      })
      setBatchOpen(false)
      if (failed.length > 0) {
        window.alert(`压缩包已下载，但有 ${failed.length} 条失败：${failed.join('、')}`)
      }
    } catch (error) {
      console.error('export batch failed', error)
      window.alert('批量导出失败，请重试一次。若仍失败，可先刷新页面再导出。')
    } finally {
      setExporting(false)
      setExportProgress(null)
    }
  }, [batchFrom, batchTo, captureCurrentRack, exporting, withExportRack])

  if (!tip) return null

  const isFeatured = tip.id === featuredId

  return (
    <div className={`writing-tips-page${railCollapsed ? ' is-rail-collapsed' : ''}${isShareView ? ' is-share-view' : ''}${seriesEmbed ? ' is-series-embed' : ''}`}>
      {!railCollapsed ? (
        <aside className="writing-tips-rail" aria-label="干货目录">
        <div className="writing-tips-rail-head">
          <div>
            <p className="writing-tips-rail-kicker">写作内容库</p>
            <h2>干货 + 美文</h2>
          </div>
          <div className="writing-tips-rail-actions">
            <span className="writing-tips-result-count">{filteredTips.length} 条</span>
            <button
              type="button"
              className="writing-tips-rail-toggle"
              onClick={() => setRailVisibility(true)}
              aria-label="折叠干货目录"
              title="折叠目录"
            >
              ‹
            </button>
          </div>
        </div>

        <label className="writing-tips-search">
          <span aria-hidden="true">⌕</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索标题或写作问题"
            aria-label="搜索写作干货"
          />
          {query ? (
            <button type="button" onClick={() => setQuery('')} aria-label="清空搜索">×</button>
          ) : null}
        </label>

        <div className="writing-tips-categories" role="tablist" aria-label="干货分类">
          {WRITING_TIP_CATEGORIES.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={category === item}
              className={`writing-tips-category${category === item ? ' is-active' : ''}`}
              onClick={() => setCategory(item)}
            >
              {item}
            </button>
          ))}
        </div>

        {filteredTips.length > 0 ? (
          <ul className="writing-tips-index">
            {filteredTips.map((item) => (
              <li key={item.id}>
                <button
                  ref={item.id === tip.id ? activeItemRef : undefined}
                  type="button"
                  className={`writing-tips-index-item${item.id === tip.id ? ' is-active' : ''}${item.id === featuredId ? ' is-featured' : ''}`}
                  onClick={() => setActiveId(item.id)}
                  aria-current={item.id === tip.id ? 'true' : undefined}
                >
                  <span className="writing-tips-index-num">{String(item.number).padStart(2, '0')}</span>
                  <span className="writing-tips-index-copy">
                    <span className="writing-tips-index-title">{item.title}</span>
                    <span className="writing-tips-index-meta">
                      {item.category}
                      {item.id === featuredId ? <em>首页展示中</em> : null}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="writing-tips-empty">
            <strong>没有找到相关干货</strong>
            <span>换个关键词试试</span>
          </div>
        )}
        </aside>
      ) : null}

      <article
        className={`writing-tip-article${isShareView ? ' is-share' : ''}`}
        aria-labelledby="writing-tip-title"
        key={`${tip.id}-${viewMode}`}
      >
        {seriesEmbed ? null : (
        <div className={`writing-tip-toolbar${isShareView ? ' is-share' : ''}`}>
          <div className="writing-tip-toolbar-left">
            {railCollapsed ? (
              <button
                type="button"
                className="writing-tips-expand-btn"
                onClick={() => setRailVisibility(false)}
                aria-label="展开干货目录"
                aria-expanded="false"
              >
                <span aria-hidden="true">☰</span>
                目录
              </button>
            ) : null}
            <ViewModeSwitcher mode={viewMode} onChange={changeViewMode} />
          </div>
          <button
            type="button"
            className={`writing-tip-feature-btn${isFeatured ? ' is-active' : ''}`}
            onClick={() => {
              setFeaturedWritingTipId(tip.id)
              setFeaturedId(tip.id)
            }}
            disabled={isFeatured}
          >
            {isFeatured ? '✓ 首页展示中' : '设为首页展示'}
          </button>
        </div>
        )}

        {viewMode === 'series' && !seriesEmbed ? (
          <>
            <TipSeriesDeck
              tip={tip}
              slideId={seriesSlide}
              onSlideChange={changeSeriesSlide}
              exporting={exporting}
              exportLabel={exportProgress ? `导出中 ${exportProgress.current}/${exportProgress.total}` : '导出中…'}
              onExport={exportSeriesZip}
              onBatchOpen={openBatchExport}
            />
            <SeriesExportRack key={rackTip.id} tip={rackTip} frameRefs={exportFrameRefs} />
            <BatchExportDialog
              open={batchOpen}
              from={batchFrom}
              to={batchTo}
              filteredTips={filteredTips}
              exporting={exporting}
              progress={exportProgress}
              onFromChange={setBatchFrom}
              onToChange={setBatchTo}
              onClose={() => !exporting && setBatchOpen(false)}
              onConfirm={exportBatchZip}
            />
          </>
        ) : isLyricTip(tip) ? (
          <div className="writing-tip-reading writing-tip-reading--lyric">
            <header className="writing-tip-article-hero writing-tip-article-hero--lyric">
              <div className="writing-tip-article-tags">
                <span className="writing-tip-article-eyebrow">{tip.genreLabel || tip.category}</span>
                <span className="writing-tip-article-no">第 {String(tip.number).padStart(3, '0')} 期</span>
              </div>
              <p className="writing-tip-lyric-quote">“{tipHookLine(tip)}”</p>
              <h1 id="writing-tip-title">{tip.title}</h1>
              <p className="writing-tip-lyric-deck">{tip.homeIntro || tip.summary}</p>
            </header>

            <WritingTipIllustration tip={tip} />

            <section className="writing-tip-lyric-prose" aria-labelledby="writing-tip-lyric-prose-title">
              <div className="writing-tip-lyric-section-heading">
                <span>正文示范</span>
                <h2 id="writing-tip-lyric-prose-title">请把自己放进去读</h2>
              </div>
              <div className="writing-tip-lyric-body">
                {(tip.paragraphs || []).map((paragraph, index) => (
                  <p key={`${tip.id}-read-p-${index}`}>{paragraph}</p>
                ))}
              </div>
            </section>

            {tip.checklist ? (
              <footer className="writing-tip-lyric-check">
                <span>写完自检</span>
                <strong>{tip.checklist}</strong>
              </footer>
            ) : null}
            <p className="writing-tip-lyric-sign">{seriesSignLabel(tip)}</p>
          </div>
        ) : (
          <div className="writing-tip-reading">
            <header className="writing-tip-article-hero">
              <div className="writing-tip-article-tags">
                <span className="writing-tip-article-eyebrow">{tip.category}</span>
                <span className="writing-tip-article-no">第 {String(tip.number).padStart(3, '0')} 期</span>
              </div>

              <p className="writing-tip-question-label">本期问题</p>
              <h1 id="writing-tip-title">{tip.title}</h1>
              <div className="writing-tip-core-answer">
                <span>核心判断</span>
                <p>{tip.homeIntro || tip.summary}</p>
              </div>
            </header>

            <WritingTipIllustration tip={tip} />

            <section className="writing-tip-methods" aria-label="具体方法">
              <div className="writing-tip-section-heading">
                <div>
                  <p>具体怎么改</p>
                  <h2>{(tip.points || []).length} 个可以直接落笔的方法</h2>
                </div>
                <span>按顺序检查效果更好</span>
              </div>

              <ol className="writing-tip-method-list">
                {(tip.points || []).map((point, index) => {
                  const no = String(index + 1).padStart(2, '0')
                  return (
                    <li key={`${tip.id}-${point.title}-${index}`}>
                      <span className="writing-tip-method-index" aria-hidden="true">{no}</span>
                      <div className="writing-tip-method-copy">
                        <h3>{point.title}</h3>
                        <p>{point.detail}</p>
                      </div>
                    </li>
                  )
                })}
              </ol>
            </section>

            {tip.checklist ? (
              <footer className="writing-tip-checklist">
                <span>写完自检</span>
                <strong>{tip.checklist}</strong>
              </footer>
            ) : null}
          </div>
        )}
      </article>
    </div>
  )
}
