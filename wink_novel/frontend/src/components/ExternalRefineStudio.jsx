import { useCallback, useEffect, useMemo, useRef, useState, useId } from 'react'
import {
  listRefineProjects,
  createRefineProject,
  deleteRefineProject,
  patchRefineProjectConfig,
  listRefineProjectChapters,
  createRefineProjectChapter,
  updateRefineProjectChapterTitle,
  deleteRefineProjectChapter,
  getChapter,
  saveChapter,
  getChapterRefine,
  deleteChapterRefine,
  formatApiErrorMessage,
  sseRefineChapter,
  getGlobalAgentModels,
  getGatewayInfo,
} from '../api'
import { getRefineProjectModelId, normalizeNovelAgentModels } from '../bookAgents'
import { buildCatalogMaps } from '../catalogUtils'
import { extractBodyFromWriterRaw, normalizeStreamRefineBody, WRITING_STYLE_OPTIONS } from '../refineUtils'
import RefinePromptPanel from './RefinePromptPanel'
import RefineModal, { RefineConfirmModal } from './RefineModal'
import { showAppError, showAppWarning } from '../appNotice'
import { useAppNotice } from './common/useAppNotice'

function countChars(text) {
  return String(text || '').replace(/\s/g, '').length
}

function RefineStudioHeader() {
  return (
    <header className="refine-studio-header">
      <div className="refine-studio-header-text">
        <h1 className="refine-studio-page-title">润色工作室</h1>
      </div>
    </header>
  )
}

function EmptyPlaceholder({ icon, title, hint, actionLabel, onAction }) {
  return (
    <div className="refine-empty">
      <span className="refine-empty-icon" aria-hidden>{icon}</span>
      <p className="refine-empty-title">{title}</p>
      {hint && <p className="refine-empty-hint">{hint}</p>}
      {actionLabel && onAction && (
        <button type="button" className="btn-small btn-primary refine-empty-action" onClick={onAction}>
          {actionLabel}
        </button>
      )}
    </div>
  )
}

export default function ExternalRefineStudio({ onOpenAiConfig, onOpenPrompts }) {
  const [projects, setProjects] = useState([])
  const [selectedProject, setSelectedProject] = useState(null)
  const [writingStyle, setWritingStyle] = useState('默认')
  const [chapters, setChapters] = useState([])
  const [selectedChapter, setSelectedChapter] = useState(null)
  const [chapterTitle, setChapterTitle] = useState('')
  const [editingText, setEditingText] = useState('')
  const [hasUnsavedChange, setHasUnsavedChange] = useState(false)
  const [loadingProjects, setLoadingProjects] = useState(false)
  const [loadingChapter, setLoadingChapter] = useState(false)
  const [savingContent, setSavingContent] = useState(false)
  const [saveMsg, setSaveMsg] = useState('')
  const [projectMsg, setProjectMsg] = useState('')

  const [refineMode, setRefineMode] = useState(false)
  const [refineText, setRefineText] = useState('')
  const [originalSnapshot, setOriginalSnapshot] = useState('')
  const [refineRunning, setRefineRunning] = useState(false)
  const [refineDone, setRefineDone] = useState(false)
  const [refineError, setRefineError] = useState('')
  useAppNotice(refineError, {
    id: 'external-refine-operation-error',
    title: '润色操作未完成',
  })
  const [refineRequirement, setRefineRequirement] = useState('')
  const [showPromptPanel, setShowPromptPanel] = useState(false)
  const [savingReplace, setSavingReplace] = useState(false)
  const [dialog, setDialog] = useState(null)
  const [formError, setFormError] = useState('')
  const [form, setForm] = useState({
    projectName: '',
    projectStyle: '默认',
    chapterNum: '',
    chapterTitle: '',
  })
  const [dialogSubmitting, setDialogSubmitting] = useState(false)

  const refineRawRef = useRef('')
  const pendingChapterRef = useRef(null)
  const refineTextareaRef = useRef(null)
  const [agentMaps, setAgentMaps] = useState({ global: {}, validModelIds: [] })

  const projectName = selectedProject?.name || ''
  const charCount = useMemo(() => countChars(editingText), [editingText])
  const refineModelReady = useMemo(() => {
    const refineModelId = getRefineProjectModelId({}, agentMaps.global)
    const validSet = new Set((agentMaps.validModelIds || []).map((id) => String(id || '').trim()).filter(Boolean))
    if (!refineModelId) return false
    if (validSet.size > 0 && !validSet.has(refineModelId)) return false
    return true
  }, [agentMaps])

  const loadProjects = useCallback(async () => {
    setLoadingProjects(true)
    try {
      const r = await listRefineProjects()
      setProjects((r?.data?.projects || []).filter((p) => p && p.name))
    } catch {
      setProjects([])
    } finally {
      setLoadingProjects(false)
    }
  }, [])

  const loadChapters = useCallback(async (name) => {
    if (!name) {
      setChapters([])
      return
    }
    try {
      const r = await listRefineProjectChapters(name)
      setChapters((r?.data?.chapters || []).filter((c) => c && Number.isFinite(Number(c.chapter_number))))
    } catch {
      setChapters([])
    }
  }, [])

  const loadAgentMaps = useCallback(async () => {
    try {
      const [g, gatewayRes] = await Promise.all([getGlobalAgentModels(), getGatewayInfo()])
      const { ids } = buildCatalogMaps(gatewayRes?.data || {})
      setAgentMaps({
        global: normalizeNovelAgentModels(g?.data?.agent_models || {}),
        validModelIds: ids,
      })
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    loadProjects()
    loadAgentMaps()
  }, [loadProjects, loadAgentMaps])

  const selectProject = async (proj) => {
    setSelectedProject(proj)
    setWritingStyle(proj?.writing_style || '默认')
    setSelectedChapter(null)
    setChapterTitle('')
    setEditingText('')
    setRefineRequirement('')
    setHasUnsavedChange(false)
    abortRefineUi()
    await loadChapters(proj?.name)
  }

  const abortRefineUi = () => {
    setRefineMode(false)
    setRefineText('')
    setOriginalSnapshot('')
    setRefineRunning(false)
    setRefineDone(false)
    setRefineError('')
    refineRawRef.current = ''
  }

  const closeDialog = useCallback(() => {
    setDialog(null)
    setFormError('')
    setDialogSubmitting(false)
    pendingChapterRef.current = null
  }, [])

  const projectNameInputId = useId()
  const projectStyleInputId = useId()
  const chapterNumInputId = useId()
  const chapterTitleInputId = useId()

  const openChapter = async (num) => {
    if (!projectName) return
    if (hasUnsavedChange) {
      pendingChapterRef.current = num
      setDialog('discardChanges')
      return
    }
    await loadChapterContent(num)
  }

  const loadChapterContent = async (num) => {
    setSelectedChapter(num)
    setLoadingChapter(true)
    abortRefineUi()
    setSaveMsg('')
    const ch = chapters.find((c) => c.chapter_number === num)
    setChapterTitle(ch?.title || ch?.display_title || '')
    setRefineRequirement('')
    try {
      const [contentRes, refineRes] = await Promise.all([
        getChapter(projectName, num),
        getChapterRefine(projectName, num).catch(() => ({ data: { content: '', exists: false } })),
      ])
      const content = typeof contentRes?.data?.content === 'string' ? contentRes.data.content : ''
      setEditingText(content)
      setHasUnsavedChange(false)
      const refined = refineRes?.data?.content || ''
      if (refined.trim() && refineRes?.data?.exists) {
        setRefineText(refined)
        setRefineDone(true)
      }
    } catch (e) {
      setEditingText('')
      showAppError(e, '章节加载失败', { title: '章节未加载' })
    } finally {
      setLoadingChapter(false)
    }
  }

  const openCreateProjectDialog = () => {
    setForm({ projectName: '', projectStyle: '默认', chapterNum: '', chapterTitle: '' })
    setFormError('')
    setDialog('createProject')
  }

  const submitCreateProject = async () => {
    const name = form.projectName.trim()
    if (!name) {
      setFormError('请填写项目名称')
      return
    }
    setDialogSubmitting(true)
    setFormError('')
    try {
      await createRefineProject(name, form.projectStyle || '默认')
      await loadProjects()
      const r = await listRefineProjects()
      const created = (r?.data?.projects || []).find((p) => p.name === name)
      if (created) await selectProject(created)
      setProjectMsg('已创建')
      setTimeout(() => setProjectMsg(''), 2000)
      closeDialog()
    } catch (e) {
      setFormError(formatApiErrorMessage(e, '创建失败'))
    } finally {
      setDialogSubmitting(false)
    }
  }

  const openCreateChapterDialog = () => {
    if (!projectName) {
      openCreateProjectDialog()
      return
    }
    setForm((f) => ({ ...f, chapterNum: '', chapterTitle: '' }))
    setFormError('')
    setDialog('createChapter')
  }

  const submitCreateChapter = async () => {
    const num = parseInt(String(form.chapterNum).trim(), 10)
    const title = form.chapterTitle.trim()
    if (!Number.isFinite(num) || num < 1) {
      setFormError('章节号须为正整数')
      return
    }
    if (!title) {
      setFormError('请填写章节名称')
      return
    }
    setDialogSubmitting(true)
    setFormError('')
    try {
      await createRefineProjectChapter(projectName, num, title)
      await loadChapters(projectName)
      closeDialog()
      await loadChapterContent(num)
    } catch (e) {
      setFormError(formatApiErrorMessage(e, '创建章节失败'))
    } finally {
      setDialogSubmitting(false)
    }
  }

  const openRenameChapterDialog = () => {
    if (!selectedChapter) return
    setForm((f) => ({ ...f, chapterTitle: chapterTitle }))
    setFormError('')
    setDialog('renameChapter')
  }

  const submitRenameChapter = async () => {
    const title = form.chapterTitle.trim()
    if (!title) {
      setFormError('请填写章节名称')
      return
    }
    setDialogSubmitting(true)
    try {
      await updateRefineProjectChapterTitle(projectName, selectedChapter, title)
      setChapterTitle(title)
      await loadChapters(projectName)
      closeDialog()
    } catch (e) {
      setFormError(formatApiErrorMessage(e, '重命名失败'))
    } finally {
      setDialogSubmitting(false)
    }
  }

  const confirmDeleteProject = async () => {
    if (!projectName) return
    setDialogSubmitting(true)
    try {
      await deleteRefineProject(projectName)
      setSelectedProject(null)
      setChapters([])
      setSelectedChapter(null)
      abortRefineUi()
      await loadProjects()
      closeDialog()
    } catch (e) {
      setFormError(formatApiErrorMessage(e, '删除失败'))
    } finally {
      setDialogSubmitting(false)
    }
  }

  const confirmDeleteChapter = async () => {
    if (!projectName || !selectedChapter) return
    setDialogSubmitting(true)
    try {
      await deleteRefineProjectChapter(projectName, selectedChapter)
      setSelectedChapter(null)
      setEditingText('')
      abortRefineUi()
      await loadChapters(projectName)
      closeDialog()
    } catch (e) {
      setFormError(formatApiErrorMessage(e, '删除失败'))
    } finally {
      setDialogSubmitting(false)
    }
  }

  const confirmDiscardChanges = async () => {
    const num = pendingChapterRef.current
    closeDialog()
    setHasUnsavedChange(false)
    if (num != null) await loadChapterContent(num)
  }

  const handleWritingStyleChange = async (style) => {
    setWritingStyle(style)
    if (!projectName) return
    try {
      await patchRefineProjectConfig(projectName, style)
      setSelectedProject((p) => (p ? { ...p, writing_style: style } : p))
    } catch (e) {
      showAppError(e, '保存风格失败', { title: '风格未保存' })
    }
  }


  const handleSaveContent = async () => {
    if (!projectName || !selectedChapter) return
    setSavingContent(true)
    setSaveMsg('')
    try {
      await saveChapter(projectName, selectedChapter, editingText)
      setHasUnsavedChange(false)
      await loadChapters(projectName)
      setSaveMsg('已保存')
      setTimeout(() => setSaveMsg(''), 2000)
    } catch (e) {
      showAppError(e, '章节保存失败，本地修改仍保留', { title: '章节未保存' })
    } finally {
      setSavingContent(false)
    }
  }

  const handleOpenRefine = () => {
    if (!selectedChapter || refineRunning) return
    if (!editingText.trim()) {
      showAppWarning('请先保存章节正文后再润色')
      return
    }
    if (hasUnsavedChange) {
      showAppWarning('请先保存未提交的修改后再润色')
      return
    }
    if (refineMode) {
      setRefineMode(false)
      return
    }
    setOriginalSnapshot(editingText)
    setRefineMode(true)
    setRefineError('')
  }

  const handleStartRefine = async (requirementOverride = null) => {
    if (!projectName || !selectedChapter || refineRunning) return
    if (!editingText.trim()) {
      showAppWarning('章节暂无正文，无法润色')
      return
    }
    if (hasUnsavedChange) {
      showAppWarning('请先保存正文后再润色')
      return
    }
    const refineModelId = getRefineProjectModelId({}, agentMaps.global)
    const validSet = new Set((agentMaps.validModelIds || []).map((id) => String(id || '').trim()).filter(Boolean))
    if (!refineModelId || (validSet.size > 0 && !validSet.has(refineModelId))) {
      setDialog('aiConfig')
      return
    }
    setRefineRunning(true)
    setRefineDone(false)
    setRefineError('')
    setRefineText('')
    refineRawRef.current = ''
    setOriginalSnapshot(editingText)
    setRefineMode(true)
    const requestRequirement = (
      requirementOverride == null ? refineRequirement : String(requirementOverride || '')
    )
    try {
      const stream = sseRefineChapter(
        projectName,
        selectedChapter,
        requestRequirement,
        (event) => {
          if (event?.type === 'delta' && event?.step === 'refine') {
            const piece = String(event?.delta || '')
            if (piece) {
              refineRawRef.current += piece
              const body = normalizeStreamRefineBody(event?.body) || extractBodyFromWriterRaw(refineRawRef.current)
              if (body) setRefineText(body)
            }
          }
          if (event?.type === 'error') {
            setRefineError(event?.message || '润色失败')
            setRefineRunning(false)
          }
          if (event?.type === 'done') {
            const body = normalizeStreamRefineBody(event?.body) || extractBodyFromWriterRaw(refineRawRef.current)
            if (body) setRefineText(body)
            setRefineDone(true)
            setRefineRunning(false)
          }
        },
        (err) => {
          setRefineError(err?.message || '润色失败')
          setRefineRunning(false)
        },
      )
      await stream.promise
    } catch (e) {
      setRefineError(e?.message || '润色失败')
      setRefineRunning(false)
    }
  }

  const handleSendRefine = async () => {
    if (refineRunning) return
    const requirement = String(refineRequirement || '')
    setRefineRequirement('')
    await handleStartRefine(requirement)
  }

  const handleReplaceWithRefine = async () => {
    if (!projectName || !selectedChapter || !refineText.trim()) return
    setSavingReplace(true)
    try {
      await saveChapter(projectName, selectedChapter, refineText)
      await deleteChapterRefine(projectName, selectedChapter).catch(() => {})
      setEditingText(refineText)
      setHasUnsavedChange(false)
      abortRefineUi()
      await loadChapters(projectName)
      setSaveMsg('已替换原文')
      setTimeout(() => setSaveMsg(''), 2000)
    } catch (e) {
      showAppError(e, '替换失败', { title: '润色稿未替换' })
    } finally {
      setSavingReplace(false)
    }
  }

  useEffect(() => {
    if (!refineMode || !refineRunning) return
    const el = refineTextareaRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [refineText, refineMode, refineRunning])

  const modalFooter = (onSubmit, submitLabel = '确定') => (
    <>
      <button type="button" className="btn-ghost" onClick={closeDialog} disabled={dialogSubmitting}>
        取消
      </button>
      <button type="button" className="btn-primary" onClick={onSubmit} disabled={dialogSubmitting}>
        {dialogSubmitting ? '处理中…' : submitLabel}
      </button>
    </>
  )

  const renderModals = () => (
    <>
      <RefineModal
        open={dialog === 'createProject'}
        title="新建外书项目"
        onClose={closeDialog}
        footer={modalFooter(submitCreateProject, '创建')}
      >
        <label className="refine-field" htmlFor={projectNameInputId}>
          <span className="refine-field-label">项目名称</span>
          <input
            id={projectNameInputId}
            className="config-input"
            value={form.projectName}
            onChange={(e) => setForm((f) => ({ ...f, projectName: e.target.value }))}
            placeholder="例如：某某小说润色"
            onKeyDown={(e) => e.key === 'Enter' && submitCreateProject()}
            autoComplete="off"
          />
        </label>
        <label className="refine-field" htmlFor={projectStyleInputId}>
          <span className="refine-field-label">写作风格</span>
          <select
            id={projectStyleInputId}
            className="config-input config-select"
            value={form.projectStyle}
            onChange={(e) => setForm((f) => ({ ...f, projectStyle: e.target.value }))}
          >
            {WRITING_STYLE_OPTIONS.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
        {formError && <p className="refine-field-error">{formError}</p>}
      </RefineModal>

      <RefineModal
        open={dialog === 'createChapter'}
        title="新建章节"
        onClose={closeDialog}
        footer={modalFooter(submitCreateChapter, '创建')}
      >
        <label className="refine-field" htmlFor={chapterNumInputId}>
          <span className="refine-field-label">章节号</span>
          <input
            id={chapterNumInputId}
            className="config-input"
            type="number"
            min={1}
            value={form.chapterNum}
            onChange={(e) => setForm((f) => ({ ...f, chapterNum: e.target.value }))}
            placeholder="正整数，如 1"
            autoComplete="off"
          />
        </label>
        <label className="refine-field" htmlFor={chapterTitleInputId}>
          <span className="refine-field-label">章节名称</span>
          <input
            id={chapterTitleInputId}
            className="config-input"
            value={form.chapterTitle}
            onChange={(e) => setForm((f) => ({ ...f, chapterTitle: e.target.value }))}
            placeholder="例如：初入宗门"
            onKeyDown={(e) => e.key === 'Enter' && submitCreateChapter()}
            autoComplete="off"
          />
        </label>
        {formError && <p className="refine-field-error">{formError}</p>}
      </RefineModal>

      <RefineModal
        open={dialog === 'renameChapter'}
        title="修改章节名称"
        onClose={closeDialog}
        footer={modalFooter(submitRenameChapter, '保存')}
      >
        <label className="refine-field">
          <span className="refine-field-label">章节名称</span>
          <input
            className="config-input"
            value={form.chapterTitle}
            onChange={(e) => setForm((f) => ({ ...f, chapterTitle: e.target.value }))}
            onKeyDown={(e) => e.key === 'Enter' && submitRenameChapter()}
          />
        </label>
        {formError && <p className="refine-field-error">{formError}</p>}
      </RefineModal>

      <RefineConfirmModal
        open={dialog === 'deleteProject'}
        title="删除项目"
        message={`确定删除「${projectName}」及全部章节？此操作不可恢复。`}
        confirmLabel="删除"
        danger
        onClose={closeDialog}
        onConfirm={confirmDeleteProject}
      />

      <RefineConfirmModal
        open={dialog === 'deleteChapter'}
        title="删除章节"
        message={`确定删除第 ${selectedChapter} 章？`}
        confirmLabel="删除"
        danger
        onClose={closeDialog}
        onConfirm={confirmDeleteChapter}
      />

      <RefineConfirmModal
        open={dialog === 'discardChanges'}
        title="未保存的修改"
        message="当前章节有未保存内容，切换后将丢失这些修改。"
        confirmLabel="放弃修改"
        danger
        onClose={closeDialog}
        onConfirm={confirmDiscardChanges}
      />

      <RefineConfirmModal
        open={dialog === 'aiConfig'}
        title="未配置润色模型"
        message="请先在 AI 配置中为 RefineAgent 选择有效模型，否则无法开始润色。"
        confirmLabel="前往配置"
        onClose={closeDialog}
        onConfirm={() => {
          closeDialog()
          onOpenAiConfig?.()
        }}
      />
    </>
  )

  const showRefineSplit = refineMode
  const sortedChapters = [...chapters].sort((a, b) => a.chapter_number - b.chapter_number)

  return (
    <div className="refine-studio">
      <RefineStudioHeader />

      {!refineModelReady && (
        <div className="refine-agent-banner" role="status">
          <span>润色模型未配置：请前往顶部「AI 配置」→「全局 Agent 配置」，选择全局 Agent 模型后保存。</span>
          {onOpenAiConfig && (
            <button type="button" className="btn-small btn-primary" onClick={onOpenAiConfig}>
              去配置
            </button>
          )}
        </div>
      )}

      <div className="refine-studio-body">
        <aside className="refine-nav-panel">
          <section className="refine-nav-section">
            <div className="refine-nav-section-head">
              <h2 className="refine-nav-section-title">外书项目</h2>
              <button type="button" className="refine-icon-btn" onClick={openCreateProjectDialog} title="新建项目">
                +
              </button>
            </div>
            {projectMsg && <p className="refine-nav-toast">{projectMsg}</p>}
            <div className="refine-nav-scroll">
              {loadingProjects ? (
                <p className="refine-nav-loading">加载中…</p>
              ) : projects.length === 0 ? (
                <EmptyPlaceholder
                  icon="📁"
                  title="暂无项目"
                  hint="创建外书项目后即可添加章节并润色"
                  actionLabel="新建外书"
                  onAction={openCreateProjectDialog}
                />
              ) : (
                <ul className="refine-nav-list refine-project-list">
                  {projects.map((p) => {
                    const active = selectedProject?.name === p.name
                    return (
                      <li key={p.name} className={`refine-project-row${active ? ' refine-project-row--active' : ''}`}>
                        <button
                          type="button"
                          className={`refine-nav-card${active ? ' is-active' : ''}`}
                          onClick={() => selectProject(p)}
                        >
                          <span className="refine-nav-card-icon" aria-hidden>📖</span>
                          <span className="refine-nav-card-body">
                            <span className="refine-nav-card-title">{p.name}</span>
                            <span className="refine-nav-card-meta">{p.chapter_count || 0} 章</span>
                          </span>
                        </button>
                        {active && (
                          <button
                            type="button"
                            className="refine-project-del"
                            title="删除当前项目"
                            onClick={(e) => {
                              e.stopPropagation()
                              setDialog('deleteProject')
                            }}
                          >
                            删除
                          </button>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </section>

          {selectedProject && (
            <section className="refine-nav-section refine-nav-section--chapters">
              <div className="refine-nav-section-head">
                <h2 className="refine-nav-section-title">章节</h2>
                <button
                  type="button"
                  className="refine-icon-btn"
                  onClick={openCreateChapterDialog}
                  title="新建章节"
                >
                  +
                </button>
              </div>
              <div className="refine-nav-scroll">
                {sortedChapters.length === 0 ? (
                  <EmptyPlaceholder
                    icon="📄"
                    title="暂无章节"
                    hint="添加章节后即可编辑正文"
                    actionLabel="新建章节"
                    onAction={openCreateChapterDialog}
                  />
                ) : (
                  <ul className="refine-nav-list">
                    {sortedChapters.map((c) => {
                      const active = selectedChapter === c.chapter_number
                      return (
                        <li key={c.chapter_number}>
                          <button
                            type="button"
                            className={`refine-chapter-card${active ? ' is-active' : ''}`}
                            onClick={() => openChapter(c.chapter_number)}
                          >
                            <span className="refine-chapter-num">{c.chapter_number}</span>
                            <span className="refine-chapter-card-body">
                              <span className="refine-chapter-card-title">{c.title || '未命名'}</span>
                              <span className="refine-chapter-card-badges">
                                {c.has_content && <span className="refine-status-dot refine-status-dot--draft" title="已有正文" />}
                                {c.has_refine && <span className="refine-status-dot refine-status-dot--done" title="已有润色稿" />}
                                {!c.has_content && !c.has_refine && (
                                  <span className="refine-chapter-card-empty">待编辑</span>
                                )}
                              </span>
                            </span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            </section>
          )}

          {selectedProject && (
            <footer className="refine-nav-footer">
              <label className="refine-nav-footer-label" htmlFor="refine-writing-style">写作风格</label>
              <select
                id="refine-writing-style"
                className="config-input config-select refine-style-select"
                value={writingStyle}
                onChange={(e) => handleWritingStyleChange(e.target.value)}
              >
                {WRITING_STYLE_OPTIONS.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </footer>
          )}
        </aside>

        <main className="refine-workspace">
          {!selectedChapter ? (
            <EmptyPlaceholder
              icon="✨"
              title={projectName ? '选择左侧章节' : '先选择或创建外书项目'}
              hint={projectName ? '在章节列表中点击一章，即可编辑正文或润色' : '暂无外书数据，请先创建外书项目'}
              actionLabel={!projectName ? '新建外书' : undefined}
              onAction={!projectName ? openCreateProjectDialog : undefined}
            />
          ) : loadingChapter ? (
            <div className="refine-workspace-loading">
              <span className="refine-spinner" aria-hidden />
              <span>加载章节…</span>
            </div>
          ) : (
            <>
              <div className="refine-workspace-toolbar">
                <div className="refine-workspace-heading">
                  <span className="refine-workspace-chap-num">第 {selectedChapter} 章</span>
                  {chapterTitle && (
                    <span className="refine-workspace-chap-title">{chapterTitle}</span>
                  )}
                  {hasUnsavedChange && <span className="refine-unsaved-badge">未保存</span>}
                </div>
                <div className="refine-toolbar-actions">
                  <div className="refine-toolbar-group">
                    <button type="button" className="btn-small btn-ghost" onClick={openRenameChapterDialog}>改名</button>
                    <button type="button" className="btn-small btn-ghost refine-btn-danger-text" onClick={() => setDialog('deleteChapter')}>删章</button>
                  </div>
                  <span className="refine-toolbar-divider" aria-hidden />
                  <div className="refine-toolbar-group">
                    {!showRefineSplit && (
                      <button
                        type="button"
                        className="btn-small btn-primary"
                        onClick={handleSaveContent}
                        disabled={savingContent || !hasUnsavedChange}
                      >
                        {savingContent ? '保存中…' : '保存正文'}
                      </button>
                    )}
                    <button
                      type="button"
                      className={`btn-small btn-refine${showRefineSplit ? ' is-active' : ''}`}
                      onClick={handleOpenRefine}
                      disabled={refineRunning || !editingText.trim()}
                    >
                      {refineRunning ? '润色中…' : showRefineSplit ? '退出润色' : '开始润色'}
                    </button>
                    <button
                      type="button"
                      className={`btn-small btn-refine-prompt${showPromptPanel ? ' is-active' : ''}`}
                      onClick={() => setShowPromptPanel((v) => !v)}
                    >
                      提示词
                    </button>
                    {showRefineSplit && refineDone && !refineRunning && refineText.trim() && (
                      <button
                        type="button"
                        className="btn-small btn-primary"
                        onClick={handleReplaceWithRefine}
                        disabled={savingReplace}
                      >
                        {savingReplace ? '替换中…' : '采用润色稿'}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {saveMsg && (
                <div className="refine-workspace-alerts">
                  {saveMsg && <span className="refine-alert refine-alert--ok">{saveMsg}</span>}
                </div>
              )}

              <div className={`refine-workspace-editor${showPromptPanel ? ' refine-workspace-editor--with-prompt' : ''}`}>
                {showRefineSplit ? (
                  <div className="chapter-refine-split refine-workspace-split">
                    <div className="refine-panel refine-panel--original">
                      <div className="refine-panel-label">原文</div>
                      <textarea
                        className="content-editor refine-readonly"
                        value={originalSnapshot || editingText}
                        readOnly
                        rows={20}
                      />
                    </div>
                    <div className="refine-panel refine-panel--refined">
                      <div className="refine-panel-head">
                        <span className="refine-panel-label">润色后</span>
                        {refineRunning && (
                          <span className="refine-panel-status">
                            <span className="refine-spinner refine-spinner--sm" aria-hidden />
                            生成中
                          </span>
                        )}
                      </div>
                      <textarea
                        ref={refineTextareaRef}
                        className="content-editor refine-readonly"
                        value={refineText}
                        readOnly
                        rows={20}
                        placeholder="点击「开始润色」后，结果将在此流式显示…"
                      />
                      <div className="refine-refine-requirement">
                        <div className="refine-refine-chat-row">
                          <textarea
                            id="refine-requirement-input"
                            className="refine-refine-requirement-input"
                            value={refineRequirement}
                            onChange={(e) => setRefineRequirement(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault()
                                handleSendRefine()
                              }
                            }}
                            disabled={refineRunning}
                            rows={3}
                            placeholder="输入本次润色要求（可选），点击发送后开始润色…"
                          />
                          <button
                            type="button"
                            className="btn-small btn-primary refine-refine-send-btn"
                            onClick={handleSendRefine}
                            disabled={refineRunning}
                          >
                            发送
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <textarea
                    className="content-editor refine-workspace-textarea"
                    value={editingText}
                    onChange={(e) => {
                      setEditingText(e.target.value)
                      setHasUnsavedChange(true)
                    }}
                    placeholder="在此输入或粘贴章节正文。保存后可进入「润色对比」。"
                  />
                )}
                {showPromptPanel && (
                  <RefinePromptPanel
                    novelName={projectName || undefined}
                    onOpenPromptEditor={onOpenPrompts ? () => onOpenPrompts() : undefined}
                    compact
                  />
                )}
              </div>

              <footer className="refine-workspace-footer">
                <span>字数（不含空白）{charCount.toLocaleString()}</span>
                {projectName && <span className="refine-footer-project">{projectName}</span>}
              </footer>
            </>
          )}
        </main>
      </div>
      {renderModals()}
    </div>
  )
}
