import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  createContinueProject,
  deleteContinueProject,
  deleteNovel,
  formatApiErrorMessage,
  listContinueProjects,
} from '../api'

const VIEW_MODE_KEY = 'bookshelf_view_mode'
const SHELF_TAB_KEY = 'bookshelf_shelf_tab'

const STATUS_LABEL = {
  created: '待生成大纲',
  outline_done: '大纲已完成',
  in_progress: '创作中',
  completed: '已完成',
  preparing: '准备中',
  ready: '可续写',
}

const CONTINUE_STATUS_LABEL = {
  preparing: '准备中',
  ready: '可续写',
  continuing: '续写中',
  in_progress: '续写中',
  completed: '已完成',
}

const COVER_PALETTES = {
  default: { from: '#1e293b', to: '#334155', glow: '#94a3b8', label: '原创' },
  continue: { from: '#7c2d12', to: '#c2410c', glow: '#fdba74', label: '续写' },
  xuanhuan: { from: '#312e81', to: '#6d28d9', glow: '#c4b5fd', label: '玄幻' },
  xiuxian: { from: '#064e3b', to: '#0f766e', glow: '#5eead4', label: '修仙' },
  xianxia: { from: '#1e3a8a', to: '#2563eb', glow: '#93c5fd', label: '仙侠' },
  urban: { from: '#374151', to: '#6b7280', glow: '#d1d5db', label: '都市' },
  scifi: { from: '#0c4a6e', to: '#0369a1', glow: '#7dd3fc', label: '科幻' },
  history: { from: '#78350f', to: '#b45309', glow: '#fcd34d', label: '历史' },
  romance: { from: '#831843', to: '#be185d', glow: '#f9a8d4', label: '言情' },
  mystery: { from: '#1f2937', to: '#475569', glow: '#cbd5e1', label: '悬疑' },
  zhutian: { from: '#134e4a', to: '#0e7490', glow: '#67e8f9', label: '诸天' },
}

function hashText(text = '') {
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = text.charCodeAt(i) + ((hash << 5) - hash)
  return Math.abs(hash)
}

function detectCoverGenre(name = '', type = '', theme = '', isContinue = false) {
  if (isContinue) return 'continue'
  const text = `${name}${type}${theme}`
  if (/诸天|万界|穿越|无限/.test(text)) return 'zhutian'
  if (/修仙|仙侠|灵气|功法|宗门|飞升/.test(text)) return 'xiuxian'
  if (/玄幻|斗气|魔法|异世/.test(text)) return 'xuanhuan'
  if (/都市|职场|娱乐|重生|商战/.test(text)) return 'urban'
  if (/科幻|星际|机甲|末世/.test(text)) return 'scifi'
  if (/历史|架空|王朝|三国/.test(text)) return 'history'
  if (/言情|甜宠|婚恋/.test(text)) return 'romance'
  if (/悬疑|推理|诡/.test(text)) return 'mystery'
  if (/仙侠/.test(text)) return 'xianxia'
  return 'default'
}

function getCoverTheme(name = '', type = '', theme = '', isContinue = false) {
  const genre = detectCoverGenre(name, type, theme, isContinue)
  const keys = Object.keys(COVER_PALETTES)
  const fallback = COVER_PALETTES[genre] || COVER_PALETTES.default
  const alt = COVER_PALETTES[keys[hashText(name) % keys.length]] || COVER_PALETTES.default
  return genre === 'default' ? alt : fallback
}

function BookCover({ name, type = '', theme = '', size = 'md', isContinue = false, hoverTip = '' }) {
  const palette = getCoverTheme(name, type, theme, isContinue)
  const genreLabel = isContinue ? '续写' : (type || palette.label)
  const initial = String(name || '书').trim().charAt(0) || '书'
  const tip = hoverTip || (isContinue ? '点击进入拆书续写' : '点击进入书籍创作')

  return (
    <div
      className={`book-cover book-cover--art book-cover--${size}`}
      style={{
        '--cover-from': palette.from,
        '--cover-to': palette.to,
        '--cover-glow': palette.glow,
      }}
      aria-hidden="true"
    >
      <div className="book-cover-spine" />
      <div className="book-cover-shine" />
      <div className="book-cover-noise" />
      <div className="book-cover-inner">
        <span className="book-cover-mark">{initial}</span>
        <span className="book-cover-title">{name}</span>
        {genreLabel && <span className="book-cover-genre">{genreLabel}</span>}
      </div>
      <div className="book-cover-hover-mask" aria-hidden="true">
        <span className="book-cover-hover-tip">{tip}</span>
      </div>
    </div>
  )
}

function parseCreatedAtMs(createdAt) {
  if (!createdAt) return 0
  const date = new Date(createdAt)
  const ms = date.getTime()
  return Number.isNaN(ms) ? 0 : ms
}

function sortNovelsByCreatedAt(novels) {
  return [...novels].sort((a, b) => parseCreatedAtMs(b.created_at) - parseCreatedAtMs(a.created_at))
}

function formatCreatedAt(createdAt) {
  if (!createdAt) return '未知'
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return createdAt
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

function formatWorldBackgroundPreview(raw) {
  if (!raw) return ''
  if (typeof raw === 'string') return raw
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const first = ['世界运行规则', '核心矛盾来源', '硬限制与代价', '认知层级']
      .map((k) => String(raw[k] ?? '').trim())
      .find(Boolean)
    if (first) return first
    try {
      return JSON.stringify(raw)
    } catch {
      return ''
    }
  }
  return String(raw)
}

function getNovelDisplayName(novel) {
  return String(novel?.display_name || novel?.name || '').trim() || '未命名'
}

function getNovelThemeLine(novel) {
  return formatWorldBackgroundPreview(novel?.world_background) || novel?.config?.theme || ''
}

function isContinueWorkspaceReady(novel) {
  return novel?.can_continue === true
}

function getContinueBookDisplay(novel) {
  const workspaceReady = isContinueWorkspaceReady(novel)
  const type = novel.config?.type || ''
  const theme = getNovelThemeLine(novel)
  const targetChaps = novel.config?.chapters || 0
  const completed = novel.completed_chapters ?? novel.synced_count ?? novel.chapter_count ?? 0
  const progress = targetChaps > 0 ? Math.round((completed / targetChaps) * 100) : 0
  const subtitle = workspaceReady
    ? ''
    : `准备 ${novel.readiness_done ?? 0}/${novel.readiness_total ?? 6} · 已导入 ${novel.chapter_count || 0} 章`
  return {
    workspaceReady,
    type,
    theme,
    targetChaps,
    completed,
    progress,
    subtitle,
    coverIsContinue: !workspaceReady,
    hoverTip: workspaceReady ? '点击进入续写创作' : '点击进入拆书续写准备',
  }
}

function readViewMode() {
  try {
    return localStorage.getItem(VIEW_MODE_KEY) === 'grid' ? 'grid' : 'list'
  } catch {
    return 'list'
  }
}

function readShelfTab() {
  try {
    return localStorage.getItem(SHELF_TAB_KEY) === 'continue' ? 'continue' : 'original'
  } catch {
    return 'original'
  }
}

function ListIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="3" width="12" height="2" rx="1" fill="currentColor" />
      <rect x="2" y="7" width="12" height="2" rx="1" fill="currentColor" />
      <rect x="2" y="11" width="12" height="2" rx="1" fill="currentColor" />
    </svg>
  )
}

function GridIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="5" height="5" rx="1.2" fill="currentColor" />
      <rect x="9" y="2" width="5" height="5" rx="1.2" fill="currentColor" />
      <rect x="2" y="9" width="5" height="5" rx="1.2" fill="currentColor" />
      <rect x="9" y="9" width="5" height="5" rx="1.2" fill="currentColor" />
    </svg>
  )
}

function ListBookRow({ novel, onSelect, onDelete, isContinue = false }) {
  const continueDisplay = isContinue ? getContinueBookDisplay(novel) : null
  const displayName = getNovelDisplayName(novel)
  const type = continueDisplay?.type ?? (novel.config?.type || '')
  const targetChaps = continueDisplay?.targetChaps ?? (novel.config?.chapters || 0)
  const theme = continueDisplay?.theme ?? getNovelThemeLine(novel)
  const completed = continueDisplay?.completed ?? (novel.completed_chapters || 0)
  const progress = continueDisplay?.progress
    ?? (targetChaps > 0 ? Math.round((completed / targetChaps) * 100) : 0)
  const workspaceReady = continueDisplay?.workspaceReady ?? false
  const continueStatus = workspaceReady ? novel.status : 'preparing'
  const statusLabel = isContinue
    ? (CONTINUE_STATUS_LABEL[continueStatus] || STATUS_LABEL[continueStatus] || continueStatus)
    : (STATUS_LABEL[novel.status] || novel.status)
  const themeLine = isContinue && !workspaceReady
    ? (continueDisplay?.subtitle || '\u00A0')
    : (theme || '\u00A0')

  return (
    <div className="book-row" onClick={() => onSelect(novel)}>
      <BookCover
        name={displayName}
        type={type}
        theme={theme}
        size="sm"
        isContinue={continueDisplay?.coverIsContinue ?? isContinue}
        hoverTip={continueDisplay?.hoverTip}
      />
      <div className="book-info">
        <div className="book-name">{displayName}</div>
        <div className="book-tags">
          <span className={`status-badge status-${novel.status}`}>{statusLabel}</span>
          {type && (!isContinue || workspaceReady) && (
            <span className="book-type-tag">{type}</span>
          )}
          {isContinue && !workspaceReady && (
            <span className="book-type-tag book-type-tag--continue">
              准备 {novel.readiness_done ?? 0}/{novel.readiness_total ?? 6}
            </span>
          )}
        </div>
        <div className="book-theme">{themeLine}</div>
        <div className="book-meta-row">创建时间：{formatCreatedAt(novel.created_at)}</div>
        {(!isContinue || workspaceReady) && (
          <div className="book-progress-row">
            {targetChaps > 0 ? (
              <>
                <div className="book-progress-bar">
                  <div className="book-progress-fill" style={{ width: `${progress}%` }} />
                </div>
                <span className="book-progress-text">
                  {completed} / {targetChaps} 章 · {progress}%
                </span>
              </>
            ) : (
              <span className="book-progress-text">{completed} 章</span>
            )}
          </div>
        )}
      </div>
      <div className="book-actions" onClick={(e) => e.stopPropagation()}>
        <button className="btn-danger-sm" onClick={(e) => onDelete(e, novel.name)}>删除</button>
      </div>
    </div>
  )
}

function GridBookCard({ novel, onSelect, onDelete, isContinue = false }) {
  const continueDisplay = isContinue ? getContinueBookDisplay(novel) : null
  const displayName = getNovelDisplayName(novel)
  const type = continueDisplay?.type ?? (novel.config?.type || '')
  const targetChaps = continueDisplay?.targetChaps ?? (novel.config?.chapters || 0)
  const theme = continueDisplay?.theme ?? getNovelThemeLine(novel)
  const completed = continueDisplay?.completed ?? (novel.completed_chapters || 0)
  const progress = continueDisplay?.progress
    ?? (targetChaps > 0 ? Math.round((completed / targetChaps) * 100) : 0)
  const workspaceReady = continueDisplay?.workspaceReady ?? false
  const statusLabel = isContinue
    ? (CONTINUE_STATUS_LABEL[novel.status] || STATUS_LABEL[novel.status] || novel.status)
    : (STATUS_LABEL[novel.status] || novel.status)
  const themeLine = isContinue && !workspaceReady
    ? (continueDisplay?.subtitle || '\u00A0')
    : theme

  return (
    <div
      className="book-card"
      onClick={() => onSelect(novel)}
      title={`创建时间：${formatCreatedAt(novel.created_at)}`}
    >
      <div className="book-card-cover-wrap">
        <BookCover
          name={displayName}
          type={type}
          theme={theme}
          size="lg"
          isContinue={continueDisplay?.coverIsContinue ?? isContinue}
          hoverTip={continueDisplay?.hoverTip}
        />
      </div>
      <div className="book-card-body">
        <div className="book-name">{displayName}</div>
        <div className="book-tags">
          <span className={`status-badge status-${novel.status}`}>{statusLabel}</span>
          {type && (!isContinue || workspaceReady) && (
            <span className="book-type-tag">{type}</span>
          )}
        </div>
        {themeLine ? (
          <div className="book-theme">{themeLine}</div>
        ) : (
          <div className="book-theme">{'\u00A0'}</div>
        )}
        <div className="book-meta-row">创建时间：{formatCreatedAt(novel.created_at)}</div>
        {(!isContinue || workspaceReady) && (
          <div className="book-progress-row">
            {targetChaps > 0 ? (
              <>
                <div className="book-progress-bar">
                  <div className="book-progress-fill" style={{ width: `${progress}%` }} />
                </div>
                <span className="book-progress-text">
                  {completed} / {targetChaps} 章 · {progress}%
                </span>
              </>
            ) : (
              <span className="book-progress-text">{completed} 章</span>
            )}
          </div>
        )}
      </div>
      <div className="book-actions" onClick={(e) => e.stopPropagation()}>
        <button className="btn-danger-sm" onClick={(e) => onDelete(e, novel.name)}>删除</button>
      </div>
    </div>
  )
}

export default function NovelList({
  novels,
  onSelect,
  onSelectContinue,
  onRefresh,
  initialShelfTab = 'original',
}) {
  const [viewMode, setViewMode] = useState(readViewMode)
  const [shelfTab, setShelfTab] = useState(() => initialShelfTab || readShelfTab())
  const [continueProjects, setContinueProjects] = useState([])
  const [createOpen, setCreateOpen] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createBusy, setCreateBusy] = useState(false)
  const [createError, setCreateError] = useState('')
  const [continueLoadError, setContinueLoadError] = useState('')

  const sortedNovels = useMemo(() => sortNovelsByCreatedAt(novels), [novels])
  const sortedContinue = useMemo(
    () => sortNovelsByCreatedAt(continueProjects),
    [continueProjects],
  )

  const loadContinue = useCallback(async () => {
    try {
      const r = await listContinueProjects()
      setContinueProjects(r?.data?.projects || [])
      setContinueLoadError('')
    } catch (e) {
      setContinueLoadError(formatApiErrorMessage(e, '续写书籍加载失败，请重试'))
    }
  }, [])

  useEffect(() => {
    loadContinue()
  }, [loadContinue])

  useEffect(() => {
    if (shelfTab === 'continue') loadContinue()
  }, [shelfTab, loadContinue])

  useEffect(() => {
    if (initialShelfTab) setShelfTab(initialShelfTab)
  }, [initialShelfTab])

  const handleShelfTabChange = (tab) => {
    setShelfTab(tab)
    try {
      localStorage.setItem(SHELF_TAB_KEY, tab)
    } catch { /* ignore */ }
  }

  const handleViewModeChange = (mode) => {
    setViewMode(mode)
    try {
      localStorage.setItem(VIEW_MODE_KEY, mode)
    } catch { /* ignore */ }
  }

  const handleDeleteOriginal = async (e, name) => {
    e.stopPropagation()
    if (!confirm(`确认删除《${name}》？此操作不可恢复。`)) return
    await deleteNovel(name)
    onRefresh?.()
  }

  const handleDeleteContinue = async (e, name) => {
    e.stopPropagation()
    if (!confirm(`确认删除续写项目《${name}》？此操作不可恢复。`)) return
    try {
      await deleteContinueProject(name)
      await loadContinue()
    } catch (error) {
      setContinueLoadError(formatApiErrorMessage(error, '删除失败，请重试'))
    }
  }

  const handleCreateContinue = async () => {
    const name = createName.trim()
    if (!name) {
      setCreateError('请输入书名')
      return
    }
    setCreateBusy(true)
    setCreateError('')
    try {
      await createContinueProject(name)
      setCreateOpen(false)
      setCreateName('')
      await loadContinue()
      onSelectContinue?.({ name, source: 'deconstruct_continue' })
    } catch (e) {
      setCreateError(formatApiErrorMessage(e, '创建失败'))
    } finally {
      setCreateBusy(false)
    }
  }

  const isContinue = shelfTab === 'continue'
  const displayList = isContinue ? sortedContinue : sortedNovels
  const isGrid = viewMode === 'grid'

  return (
    <div className="bookshelf">
      <div className="bookshelf-header">
        <div className="bookshelf-header-left">
          <div className="bookshelf-title">我的书架</div>
          <div className="bookshelf-shelf-tabs" role="tablist" aria-label="书架分栏">
            <button
              type="button"
              role="tab"
              aria-selected={shelfTab === 'original'}
              className={`bookshelf-shelf-tab${shelfTab === 'original' ? ' active' : ''}`}
              onClick={() => handleShelfTabChange('original')}
            >
              原创
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={shelfTab === 'continue'}
              className={`bookshelf-shelf-tab${shelfTab === 'continue' ? ' active' : ''}`}
              onClick={() => handleShelfTabChange('continue')}
            >
              续写
            </button>
          </div>
        </div>
        <div className="bookshelf-header-right">
          {isContinue && (
            <button type="button" className="btn-primary btn-small" onClick={() => setCreateOpen(true)}>
              + 新建续写书籍
            </button>
          )}
          <div className="bookshelf-view-toggle" role="group" aria-label="书架视图切换">
            <button
              type="button"
              className={`view-toggle-btn ${viewMode === 'list' ? 'active' : ''}`}
              onClick={() => handleViewModeChange('list')}
              title="列表视图"
              aria-label="列表视图"
              aria-pressed={viewMode === 'list'}
            >
              <ListIcon />
            </button>
            <button
              type="button"
              className={`view-toggle-btn ${viewMode === 'grid' ? 'active' : ''}`}
              onClick={() => handleViewModeChange('grid')}
              title="图标视图"
              aria-label="图标视图"
              aria-pressed={viewMode === 'grid'}
            >
              <GridIcon />
            </button>
          </div>
        </div>
      </div>

      {isContinue && continueLoadError && (
        <div className="continue-panel-error" role="alert">
          {continueLoadError}
          <button type="button" className="btn-small btn-ghost" onClick={loadContinue}>
            重试
          </button>
        </div>
      )}

      {createOpen && (
        <div className="continue-create-dialog-backdrop" onClick={() => !createBusy && setCreateOpen(false)}>
          <div className="continue-create-dialog" onClick={(e) => e.stopPropagation()} role="dialog">
            <h3>新建续写书籍</h3>
            <p className="continue-panel-hint">创建后将进入准备流程：导入章节 → 构建大纲 → 同步状态 → 续写。</p>
            <input
              type="text"
              className="continue-create-input"
              placeholder="书名"
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              disabled={createBusy}
            />
            {createError && <p className="continue-panel-error">{createError}</p>}
            <div className="continue-create-dialog-actions">
              <button type="button" className="btn-ghost" disabled={createBusy} onClick={() => setCreateOpen(false)}>
                取消
              </button>
              <button type="button" className="btn-primary" disabled={createBusy} onClick={handleCreateContinue}>
                {createBusy ? '创建中…' : '创建'}
              </button>
            </div>
          </div>
        </div>
      )}

      {displayList.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon">{isContinue ? '📝' : '📚'}</div>
          <p>{isContinue ? '还没有续写书籍' : '书架还是空的'}</p>
          <p className="empty-sub">
            {isContinue
              ? '点击「新建续写书籍」导入已有正文并开始续写'
              : '点击右上角「新建小说」开始你的创作'}
          </p>
          {isContinue && (
            <button type="button" className="btn-primary" onClick={() => setCreateOpen(true)}>
              + 新建续写书籍
            </button>
          )}
        </div>
      ) : (
        <div
          key={`${shelfTab}-${viewMode}`}
          className={`book-list ${isGrid ? 'book-list--grid' : 'book-list--list'}`}
        >
          {displayList.map((n) => (
            isGrid ? (
              <GridBookCard
                key={n.name}
                novel={n}
                isContinue={isContinue}
                onSelect={isContinue ? onSelectContinue : onSelect}
                onDelete={isContinue ? handleDeleteContinue : handleDeleteOriginal}
              />
            ) : (
              <ListBookRow
                key={n.name}
                novel={n}
                isContinue={isContinue}
                onSelect={isContinue ? onSelectContinue : onSelect}
                onDelete={isContinue ? handleDeleteContinue : handleDeleteOriginal}
              />
            )
          ))}
        </div>
      )}
    </div>
  )
}
