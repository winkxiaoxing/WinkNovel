import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { listWorkflowTemplatesCatalog, listWorkflowTemplateStats } from '../../api'
import { formatApiErrorMessage } from '../../api'
import { IconSpark } from './WorkflowIcons'
import WorkflowConfirmDialog from './WorkflowConfirmDialog'
import WorkflowViewHero from './WorkflowViewHero'
import WorkflowFloatingToast from './WorkflowFloatingToast'
import WorkflowTemplateCard, { pseudoInstallCount } from './WorkflowTemplateCard'
import WorkflowStructurePreviewModal from './WorkflowStructurePreviewModal'
import {
  workflowMatchesGenre,
} from './workflowFunctionMeta'
import {
  TEMPLATE_FUNCTIONS,
  TEMPLATE_GENRES,
  getTemplateMeta,
} from './workflowTemplateMeta'
import { normalizeWorkflowTemplateStats } from './workflowTemplateStats'
import { persistWorkflowWorkspaceSection } from './workflowWorkspaceSync'

const SORTS = [
  { id: 'featured', label: '推荐优先' },
  { id: 'installs', label: '最热使用' },
  { id: 'nodes', label: '流程最全' },
  { id: 'name', label: '名称' },
]

const DELETED_TEMPLATE_STORAGE_KEY = 'winknovel:wfDeletedCatalogTemplates:v1'

function TemplatesMoreModal({ open, onClose }) {
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  return createPortal(
    <div className="wf-modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="wf-modal wf-modal--templates-more"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-templates-more-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="wf-modal-head">
          <h3 id="wf-templates-more-title">获取更多模板</h3>
          <p className="wf-templates-more-soon">熬夜完善中，敬请期待</p>
        </header>
        <div className="wf-modal-body wf-templates-more-body">
          <p>
            这里将连接 WinkNovel 社区模板站：创作者可以上传、分享自己的工作流，
            也可以浏览、下载其他作者发布的流水线模板。
          </p>
          <p>
            官方模板之外，你会看到更多题材与玩法；后续支持按热度、评分与用途筛选，
            一键带回创作中心继续编辑。
          </p>
          <ul className="wf-templates-more-points">
            <li>上传并发布你的工作流模板</li>
            <li>发现、预览并下载社区模板</li>
            <li>与官方模板商店互补，形成完整创作资产库</li>
          </ul>
        </div>
        <footer className="wf-modal-foot">
          <button type="button" className="wf-btn-raised wf-btn-raised--sm" onClick={onClose}>
            知道了
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  )
}

function loadDeletedTemplateIds() {
  try {
    const raw = localStorage.getItem(DELETED_TEMPLATE_STORAGE_KEY)
    const ids = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(ids) ? ids.filter(Boolean) : [])
  } catch {
    return new Set()
  }
}

function saveDeletedTemplateIds(ids) {
  try {
    localStorage.setItem(DELETED_TEMPLATE_STORAGE_KEY, JSON.stringify([...ids]))
    let hiddenOfficial = {}
    try { hiddenOfficial = JSON.parse(localStorage.getItem('winknovel:wfHiddenOfficial:v1') || '{}') } catch { /* keep default */ }
    const chapterWriteModes = {}
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index) || ''
      if (!key.startsWith('wink.chapterWriteMode.')) continue
      chapterWriteModes[key.slice('wink.chapterWriteMode.'.length)] = localStorage.getItem(key) === 'workflow' ? 'workflow' : 'traditional'
    }
    persistWorkflowWorkspaceSection('preferences', {
      hidden_official: hiddenOfficial,
      deleted_catalog_templates: [...ids],
      chapter_write_modes: chapterWriteModes,
    }).catch(() => {})
  } catch {
    // workspace 同步模块会统一提示保存错误
  }
}

function TemplateSummary({ templates, templateStats, featuredCount }) {
  const totalNodes = templates.reduce((s, t) => s + (Number(t.node_count) || 0), 0)
  const totalInstalls = templates.reduce((s, t) => {
    const n = Number(templateStats[t.id]?.install_count) || 0
    return s + (n > 0 ? n : Number(pseudoInstallCount(t.id).replace(/,/g, '')) || 0)
  }, 0)

  return (
    <div className="wf-universe-summary" aria-label="模板商店概览">
      <div className="wf-universe-summary-item">
        <strong>{templates.length}</strong>
        <span>模板</span>
      </div>
      <div className="wf-universe-summary-item">
        <strong>{featuredCount}</strong>
        <span>推荐</span>
      </div>
      <div className="wf-universe-summary-item">
        <strong>{totalNodes}</strong>
        <span>节点</span>
      </div>
      <div className="wf-universe-summary-item wf-universe-summary-item--accent">
        <strong>{totalInstalls >= 1000 ? `${Math.round(totalInstalls / 1000)}k+` : totalInstalls}</strong>
        <span>总使用</span>
      </div>
    </div>
  )
}

export default function WorkflowTemplatesView({
  onDownload,
}) {
  const [catalog, setCatalog] = useState({ categories: [], templates: [] })
  const [genreTab, setGenreTab] = useState('all')
  const [query, _setQuery] = useState('')
  const [sort, setSort] = useState('featured')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [previewId, setPreviewId] = useState('')
  const [downloadedIds, setDownloadedIds] = useState(() => new Set())
  const [justDownloadedId, setJustDownloadedId] = useState('')
  const [downloadingId, setDownloadingId] = useState('')
  const [deletingId, setDeletingId] = useState('')
  const [deletedIds, setDeletedIds] = useState(() => loadDeletedTemplateIds())
  const [templateStats, setTemplateStats] = useState({})
  const [msg, setMsg] = useState('')
  const [confirm, setConfirm] = useState(null)
  const [moreOpen, setMoreOpen] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const [catalogRes, statsRes] = await Promise.allSettled([
        listWorkflowTemplatesCatalog(),
        listWorkflowTemplateStats(),
      ])
      if (catalogRes.status === 'fulfilled') {
        setCatalog({
          categories: catalogRes.value.data?.categories || [],
          templates: catalogRes.value.data?.templates || [],
        })
      } else {
        setLoadError(formatApiErrorMessage(catalogRes.reason, '模板目录加载失败'))
      }
      if (statsRes.status === 'fulfilled') {
        setTemplateStats(normalizeWorkflowTemplateStats(statsRes.value.data?.stats))
      }
    } catch (e) {
      setLoadError(formatApiErrorMessage(e, '模板目录加载失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const visibleTemplates = useMemo(
    () => (catalog.templates || []).filter((t) => !deletedIds.has(t.id)),
    [catalog.templates, deletedIds],
  )

  const featuredCount = useMemo(
    () => visibleTemplates.filter((t) => t.featured).length,
    [visibleTemplates],
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    let list = visibleTemplates.filter((t) => workflowMatchesGenre(t, genreTab))
    if (q) {
      list = list.filter((t) =>
        (t.name || '').toLowerCase().includes(q)
        || (t.description || '').toLowerCase().includes(q)
        || (t.scenario || '').toLowerCase().includes(q)
        || (t.id || '').toLowerCase().includes(q))
    }
    const sorted = [...list]
    if (sort === 'name') {
      sorted.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh'))
    } else if (sort === 'nodes') {
      sorted.sort((a, b) => (Number(b.node_count) || 0) - (Number(a.node_count) || 0))
    } else if (sort === 'installs') {
      sorted.sort((a, b) => {
        const ia = Number(templateStats[a.id]?.install_count) || Number(pseudoInstallCount(a.id).replace(/,/g, '')) || 0
        const ib = Number(templateStats[b.id]?.install_count) || Number(pseudoInstallCount(b.id).replace(/,/g, '')) || 0
        return ib - ia
      })
    } else {
      sorted.sort((a, b) => (b.featured ? 1 : 0) - (a.featured ? 1 : 0))
    }
    return sorted
  }, [visibleTemplates, genreTab, query, sort, templateStats])

  const handlePreview = (item) => {
    if (previewId === item.id) {
      setPreviewId('')
      return
    }
    setPreviewId(item.id)
  }

  const requestDownload = (item) => {
    if (downloadedIds.has(item.id)) {
      setMsg(`「${item.name}」已在您的工作流中`)
      return
    }
    setConfirm({
      type: 'download',
      item,
      title: '下载模板',
      message: `确定将「${item.name}」下载到我的工作流？\n下载后可自由编辑与保存。`,
      confirmLabel: '确认下载',
    })
  }

  const requestDelete = (item) => {
    setConfirm({
      type: 'delete',
      item,
      title: '删除模板',
      message: `确定删除「${item.name}」？\n删除后将不再出现在工作流模板列表。`,
      confirmLabel: '删除',
      danger: true,
    })
  }

  const runConfirm = async () => {
    if (!confirm?.item) return
    const { type, item } = confirm
    if (type === 'download') {
      setDownloadingId(item.id)
      await onDownload?.(item.id, { asDownload: true, notify: false })
      setDownloadedIds((prev) => new Set([...prev, item.id]))
      setJustDownloadedId(item.id)
      setMsg(`「${item.name}」已下载到我的工作流`)
    } else if (type === 'delete') {
      setDeletingId(item.id)
      const next = new Set(deletedIds)
      next.add(item.id)
      saveDeletedTemplateIds(next)
      setDeletedIds(next)
      if (previewId === item.id) setPreviewId('')
      setMsg(`已删除「${item.name}」`)
    }
  }

  const previewItem = useMemo(
    () => (previewId ? filtered.find((t) => t.id === previewId) || visibleTemplates.find((t) => t.id === previewId) : null),
    [previewId, filtered, visibleTemplates],
  )

  const decorate = (item) => {
    const meta = getTemplateMeta(item.id)
    return {
      ...item,
      _genreLabel: TEMPLATE_GENRES.find((g) => g.id === meta.genre)?.label,
      _functionLabels: (meta.functions || []).map(
        (fid) => TEMPLATE_FUNCTIONS.find((f) => f.id === fid)?.label,
      ).filter(Boolean),
    }
  }

  const renderCard = (item) => (
    <WorkflowTemplateCard
      key={item.id}
      item={decorate(item)}
      previewActive={previewId === item.id}
      downloaded={downloadedIds.has(item.id)}
      justDownloaded={justDownloadedId === item.id}
      downloading={downloadingId === item.id}
      stats={templateStats[item.id]}
      onDownload={requestDownload}
      onPreview={handlePreview}
      onDelete={requestDelete}
      deleting={deletingId === item.id}
    />
  )

  return (
    <div className="wf-view wf-view--templates wf-view--market">
      <div className="wf-view-body wf-view-body--market">
        <WorkflowViewHero
          variant="templates"
          title="工作流模板"
          meta={loading ? '加载中…' : `${filtered.length} 个官方模板 · ${featuredCount} 推荐`}
        />

        {!loading && (
          <TemplateSummary
            templates={visibleTemplates}
            templateStats={templateStats}
            featuredCount={featuredCount}
          />
        )}

        <div className="wf-universe-filters">
          <div className="wf-assets-toolbar-row">
            <nav className="wf-assets-source-tabs wf-category-tabs" role="tablist" aria-label="题材分类">
              {TEMPLATE_GENRES.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  role="tab"
                  aria-selected={genreTab === g.id}
                  className={`wf-asset-source-tab ${genreTab === g.id ? 'is-active' : ''}`}
                  onClick={() => setGenreTab(g.id)}
                >
                  {g.label}
                </button>
              ))}
            </nav>
            <nav className="wf-market-sort" role="tablist" aria-label="排序">
              {SORTS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={sort === s.id}
                  className={`wf-market-sort-btn ${sort === s.id ? 'is-active' : ''}`}
                  onClick={() => setSort(s.id)}
                >
                  {s.label}
                </button>
              ))}
            </nav>
          </div>
        </div>

        {loadError && !loading && (
          <div className="wf-inline-load-error">
            <span>{loadError}</span>
            <button type="button" className="wf-mini-btn" onClick={load}>重试</button>
          </div>
        )}

        {loading && <div className="wf-skeleton wf-skeleton--grid" />}

        {!loading && filtered.length === 0 && (
          <div className="wf-market-empty wf-market-empty--inline">
            <IconSpark size={20} />
            <span>该筛选条件下暂无模板</span>
          </div>
        )}

        {!loading && filtered.length > 0 && (
          <section className="wf-market-section">
            <div className="wf-asset-market-grid">{filtered.map(renderCard)}</div>
          </section>
        )}

        {!loading && (
          <div className="wf-templates-more">
            <button
              type="button"
              className="wf-templates-more-card"
              onClick={() => setMoreOpen(true)}
            >
              <span className="wf-templates-more-card-glow" aria-hidden />
              <span className="wf-templates-more-card-main">
                <span className="wf-templates-more-card-kicker">社区模板网站</span>
                <strong className="wf-templates-more-card-title">获取更多创作流水线</strong>
                <span className="wf-templates-more-card-desc">
                  上传、分享与下载来自创作者的工作流模板
                </span>
              </span>
              <span className="wf-templates-more-card-cta">
                <em>即将开放</em>
                <span className="wf-templates-more-card-arrow" aria-hidden>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                    <path d="M3.5 8h9M8.5 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
              </span>
            </button>
          </div>
        )}

        <WorkflowConfirmDialog
          open={!!confirm}
          title={confirm?.title}
          message={confirm?.message}
          confirmLabel={confirm?.confirmLabel}
          danger={!!confirm?.danger}
          elevated={!!previewId}
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            try {
              await runConfirm()
            } catch (e) {
              const type = confirm?.type
              setMsg(formatApiErrorMessage(e, type === 'download' ? '下载失败' : '删除失败'))
              throw e
            } finally {
              setDownloadingId('')
              setDeletingId('')
            }
          }}
        />
      </div>

      <TemplatesMoreModal open={moreOpen} onClose={() => setMoreOpen(false)} />

      <WorkflowStructurePreviewModal
        open={!!previewItem}
        item={previewItem ? decorate(previewItem) : null}
        downloaded={previewItem ? downloadedIds.has(previewItem.id) : false}
        downloading={previewItem ? downloadingId === previewItem.id : false}
        closeOnEscape={!confirm && !moreOpen}
        onClose={() => setPreviewId('')}
        onDownload={requestDownload}
      />

      <WorkflowFloatingToast message={msg} elevated={!!previewId} onClear={() => setMsg('')} />
    </div>
  )
}
