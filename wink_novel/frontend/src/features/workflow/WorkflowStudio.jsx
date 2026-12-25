import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { validateWorkflow, validateWorkflowDraft } from './workflowValidator'
import {
  deleteWorkflowTemplate,
  formatApiErrorMessage,
  getWorkflowTemplate,
  listWorkflowNodeTypes,
  listWorkflowTemplates,
  saveWorkflowTemplate,
  updateWorkflowTemplate,
} from '../../api'
import { syncNodeRegistryFromApi } from './nodeRegistry'
import WorkflowWorkbench from './WorkflowWorkbench'
import WorkflowMyWorkflowsView from './WorkflowMyWorkflowsView'
import WorkflowAssetsView from './WorkflowAssetsView'
import WorkflowTemplatesView from './WorkflowTemplatesView'
import WorkflowSaveAsModal from './WorkflowSaveAsModal'
import WorkflowCreateModal from './WorkflowCreateModal'
import WorkflowConfirmModal from './WorkflowConfirmModal'
import WorkflowAmbience from './WorkflowAmbience'
import WorkflowCommandPalette from './WorkflowCommandPalette'
import WorkflowFloatingToast from './WorkflowFloatingToast'
import WorkflowErrorBoundary from './WorkflowErrorBoundary'
import { makeDuplicateWorkflowId, sanitizeWorkflowId, workflowSnapshot, workflowFromSnapshot, ensureWorkflowLayout, parseWorkflowImportPackage, downloadWorkflowExport, downloadWorkflowsExport } from './workflowUtils'
import {
  createBlankWorkflow,
  ensureWorkflowBoundaryNodes,
  normalizeWorkflowGlobalInputs,
} from './workflowBoundaryNodes'
import { getRecentWorkflowIds, recordWorkflowOpen } from './workflowActivityStore'
import {
  clearWorkflowSession,
  loadWorkflowSession,
  saveWorkflowSession,
} from './workflowSessionStore'
import {
  clearWorkflowDraft,
  loadWorkflowDraft,
  saveWorkflowDraft,
} from './workflowDraftStore'
import {
  IconAssets,
  IconPlus,
  IconSpark,
  IconTemplates,
  IconWorkbench,
  IconWorkflows,
} from './WorkflowIcons'
import './workflow.css'
import './novelos-tokens.css'
import './novelos.css'
import { COPY } from './workflowCopy'
import {
  isSnippetEditWorkflow,
  snippetToEditableWorkflow,
  syncWorkflowToSnippet,
} from './workflowSnippetUtils'
import { getWorkflowSnippet } from './workflowSnippetsStore'
import { bootstrapWorkflowWorkspace, onWorkflowWorkspaceStatus } from './workflowWorkspaceSync'

const NAV_ITEMS = [
  { id: 'my', label: COPY.myStrategies, shortLabel: COPY.strategyLower, Icon: IconWorkflows },
  { id: 'workbench', label: COPY.creationCenter, shortLabel: '中心', Icon: IconWorkbench },
  { id: 'assets', label: COPY.components, shortLabel: '组件', Icon: IconAssets },
  { id: 'templates', label: COPY.templateStore, shortLabel: '商店', Icon: IconTemplates },
]

const BLANK_WORKFLOW = createBlankWorkflow()

export default function WorkflowStudio() {
  const [nav, setNav] = useState('workbench')
  const [templates, setTemplates] = useState({ presets: [], custom: [] })
  const [selectedId, setSelectedId] = useState('')
  const [workflow, setWorkflow] = useState(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [savedAt, setSavedAt] = useState('')
  const [validation, setValidation] = useState({ valid: true, errors: [] })
  const [saveAsOpen, setSaveAsOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [savePulse, setSavePulse] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [savedSnapshot, setSavedSnapshot] = useState('')
  const [canvasSessionKey, setCanvasSessionKey] = useState(0)
  const [confirmDialog, setConfirmDialog] = useState(null)
  const pendingAfterSaveRef = useRef(null)
  const isDirtyRef = useRef(false)
  const draftOfferedRef = useRef(new Set())

  const isPresetSelected = useMemo(
    () => (templates.presets || []).some((t) => t.id === selectedId),
    [templates.presets, selectedId],
  )

  const needsSaveAs = useMemo(() => {
    if (isSnippetEditWorkflow(workflow)) return false
    const tid = String(workflow?.id || selectedId || '').trim()
    return tid === 'custom_blank' || !(templates.custom || []).some((t) => t.id === tid)
  }, [workflow, selectedId, templates.custom])

  const isDirty = useMemo(() => {
    if (!workflow) return false
    return workflowSnapshot(workflow) !== savedSnapshot
  }, [workflow, savedSnapshot])

  useEffect(() => {
    isDirtyRef.current = isDirty
  }, [isDirty])

  useEffect(() => onWorkflowWorkspaceStatus((status) => {
    if (status.status === 'error' || status.status === 'conflict' || status.status === 'migrated') {
      setMsg(status.message || '')
    }
  }), [])

  const askUnsavedConfirm = useCallback((options) => new Promise((resolve) => {
    setConfirmDialog({
      title: options.title || COPY.unsavedLeaveTitle,
      message: options.message || COPY.unsavedLeaveConfirm,
      detail: options.detail || '',
      tone: options.tone || 'default',
      confirmLabel: options.confirmLabel || '保存离开',
      cancelLabel: options.cancelLabel || '继续编辑',
      discardLabel: options.discardLabel || '不保存离开',
      onConfirm: () => {
        setConfirmDialog(null)
        resolve('save')
      },
      onDiscard: () => {
        setConfirmDialog(null)
        resolve('discard')
      },
      onCancel: () => {
        setConfirmDialog(null)
        resolve('cancel')
      },
    })
  }), [])

  const askConfirm = useCallback((options) => new Promise((resolve) => {
    setConfirmDialog({
      title: options.title || COPY.unsavedLeaveTitle,
      message: options.message || COPY.unsavedLeaveConfirm,
      detail: options.detail || '',
      tone: options.tone || 'default',
      confirmLabel: options.confirmLabel || '仍要继续',
      cancelLabel: options.cancelLabel || '继续编辑',
      onConfirm: () => {
        setConfirmDialog(null)
        resolve(true)
      },
      onCancel: () => {
        setConfirmDialog(null)
        resolve(false)
      },
    })
  }), [])

  const studioStats = useMemo(() => {
    const presets = templates.presets || []
    const custom = templates.custom || []
    const all = [...presets, ...custom]
    const totalNodes = all.reduce((sum, t) => sum + (Number(t.node_count) || 0), 0)
    const selectedMeta = all.find((t) => t.id === selectedId)
    return {
      total: all.length,
      custom: custom.length,
      presets: presets.length,
      totalNodes,
      activeName: workflow?.name || selectedMeta?.name || '未打开工作流',
      activeNodes: workflow?.nodes?.length ?? selectedMeta?.node_count ?? 0,
      activeEdges: workflow?.edges?.length ?? selectedMeta?.edge_count ?? 0,
    }
  }, [templates.presets, templates.custom, selectedId, workflow])

  const markSaved = useCallback((wf) => {
    setSavedSnapshot(workflowSnapshot(wf))
  }, [])

  const conflictMessage = useCallback((e) => {
    const detail = e?.response?.data?.detail
    if (e?.response?.status === 409 && detail?.code === 'WORKFLOW_REVISION_CONFLICT') {
      return `保存冲突：服务器已有第 ${detail.server_revision} 版，请重新打开该工作流或另存为副本`
    }
    return formatApiErrorMessage(e, '保存失败')
  }, [])

  /**
   * 用应用内弹窗询问是否恢复本地草稿（替代浏览器原生 confirm，避免连续多次弹窗）。
   * 每个工作流 id 在本次会话中只询问一次。
   */
  const offerDraftRestore = useCallback(async (normalized) => {
    const id = String(normalized?.id || '').trim()
    if (!id || draftOfferedRef.current.has(id)) return
    const draft = loadWorkflowDraft(id)
    if (!draft?.snapshot || draft.snapshot === workflowSnapshot(normalized)) return
    draftOfferedRef.current.add(id)
    const savedAt = new Date(Number(draft.savedAt || Date.now())).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    const revisionChanged = Number(draft.revision || 0) !== Number(normalized.revision || 0)
    const restore = await askConfirm({
      title: revisionChanged ? '草稿版本与服务器不同' : '恢复 workspace 草稿',
      message: `发现 ${savedAt} 自动保存的本地草稿，是否恢复？`,
      detail: revisionChanged
        ? `草稿基于 v${draft.revision || 0}，服务器当前为 v${normalized.revision || 0}。恢复只会载入编辑器，不会自动覆盖服务器；请检查后另存或保存。`
        : '恢复后将载入编辑器；选择「暂不恢复」将继续使用已保存版本。',
      confirmLabel: '恢复草稿',
      cancelLabel: '暂不恢复',
    })
    if (!restore) return
    const restored = workflowFromSnapshot(draft.snapshot, normalized)
    if (!restored) return
    const laid = ensureWorkflowLayout(normalizeWorkflowGlobalInputs(ensureWorkflowBoundaryNodes(restored)), 'tree')
    setWorkflow(laid)
    setSelectedId(laid.id)
    setValidation(validateWorkflowDraft(laid))
    markSaved(laid)
    setSavedAt('')
    setCanvasSessionKey((k) => k + 1)
  }, [askConfirm, markSaved])

  /** 与片段打开一致：直接写入 state 并刷新画布会话，避免 Editor 同步卡死 */
  const applyWorkflowToWorkbench = useCallback((wf, { bumpCanvas = true, offerDraft = true } = {}) => {
    if (!wf) return
    const withBoundary = normalizeWorkflowGlobalInputs(ensureWorkflowBoundaryNodes(wf))
    const normalized = ensureWorkflowLayout(withBoundary, 'tree')
    setWorkflow(normalized)
    setSelectedId(normalized.id)
    setValidation(validateWorkflowDraft(normalized))
    markSaved(normalized)
    setSavedAt('')
    if (bumpCanvas) {
      setCanvasSessionKey((k) => k + 1)
    }
    if (offerDraft) {
      offerDraftRestore(normalized)
    }
  }, [markSaved, offerDraftRestore])

  const loadTemplates = useCallback(async () => {
    const res = await listWorkflowTemplates()
    const data = {
      presets: res.data?.presets || [],
      custom: res.data?.custom || [],
    }
    setTemplates(data)
    return data
  }, [])

  const resolveRevisionConflict = useCallback(async (e, tid, localWorkflow) => {
    const detail = e?.response?.data?.detail
    const serverRevision = detail?.server_revision
    const choice = await askUnsavedConfirm({
      title: '版本冲突',
      message: `服务器已有第 ${serverRevision ?? '?'} 版，与当前编辑内容不一致。`,
      detail: '重新加载将丢弃本地未保存修改；强制覆盖会用当前内容覆盖服务器版本。',
      confirmLabel: '重新加载服务器版本',
      discardLabel: '强制覆盖保存',
      cancelLabel: '取消',
      tone: 'warning',
    })
    if (choice === 'cancel') {
      setMsg(conflictMessage(e))
      return false
    }
    if (choice === 'save') {
      try {
        const res = await getWorkflowTemplate(tid)
        applyWorkflowToWorkbench(res.data, { offerDraft: false })
        setMsg(`已加载服务器第 ${res.data?.revision ?? serverRevision ?? '?'} 版`)
        return true
      } catch (loadErr) {
        setMsg(conflictMessage(loadErr))
        return false
      }
    }
    try {
      const res = await updateWorkflowTemplate(tid, localWorkflow, { baseRevision: null })
      const savedWorkflow = ensureWorkflowLayout(
        normalizeWorkflowGlobalInputs(ensureWorkflowBoundaryNodes(res?.data || localWorkflow)),
        'tree',
      )
      const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      setSavedAt(now)
      setWorkflow(savedWorkflow)
      markSaved(savedWorkflow)
      clearWorkflowDraft(tid)
      setSavePulse(true)
      setTimeout(() => setSavePulse(false), 1200)
      setMsg(`已强制覆盖保存 · v${savedWorkflow.revision || 1}`)
      await loadTemplates()
      return true
    } catch (forceErr) {
      setMsg(conflictMessage(forceErr))
      return false
    }
  }, [askUnsavedConfirm, applyWorkflowToWorkbench, conflictMessage, markSaved, loadTemplates])

  const loadWorkflow = useCallback(async (templateId) => {
    const tid = String(templateId || '').trim()
    if (!tid) return
    setMsg('')
    if (tid === 'custom_blank') {
      applyWorkflowToWorkbench({ ...BLANK_WORKFLOW })
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const res = await getWorkflowTemplate(tid)
      applyWorkflowToWorkbench(res.data)
    } catch (e) {
      setMsg(formatApiErrorMessage(e, COPY.loadFailed))
    } finally {
      setLoading(false)
    }
  }, [applyWorkflowToWorkbench])

  useEffect(() => {
    syncNodeRegistryFromApi(listWorkflowNodeTypes).catch(() => {})
  }, [])

  const workflowExistsInCatalog = useCallback((templateId, catalog) => {
    const tid = String(templateId || '').trim()
    if (!tid) return false
    if (tid === 'custom_blank') return true
    const all = [...(catalog?.presets || []), ...(catalog?.custom || [])]
    return all.some((t) => t.id === tid)
  }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        await bootstrapWorkflowWorkspace()
        const data = await loadTemplates()
        if (cancelled) return

        const session = loadWorkflowSession()
        if (session?.nav) setNav(session.nav)

        const sessionWorkflowId = session?.workflowId || ''
        const sessionSnippetEditId = session?.snippetEditId || ''
        if (sessionWorkflowId) {
          setSelectedId(sessionWorkflowId)
        }

        const shouldRestoreWorkbench = session?.nav === 'workbench' && sessionWorkflowId
        if (shouldRestoreWorkbench && sessionSnippetEditId) {
          const snippet = getWorkflowSnippet(sessionSnippetEditId)
          if (snippet) {
            applyWorkflowToWorkbench(ensureWorkflowLayout(snippetToEditableWorkflow(snippet), 'tree'))
            saveWorkflowSession({ nav: 'workbench', workflowId: `snippet_edit_${snippet.id}`, snippetEditId: snippet.id })
            return
          }
        }
        if (shouldRestoreWorkbench && workflowExistsInCatalog(sessionWorkflowId, data)) {
          await loadWorkflow(sessionWorkflowId)
          saveWorkflowSession({ nav: 'workbench', workflowId: sessionWorkflowId })
          return
        }

        if (sessionWorkflowId && !workflowExistsInCatalog(sessionWorkflowId, data)) {
          clearWorkflowSession()
          setSelectedId('')
        }

        setLoading(false)
      } catch {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [loadTemplates, loadWorkflow, workflowExistsInCatalog, applyWorkflowToWorkbench])

  useEffect(() => {
    if (!isDirty) return undefined
    const onBeforeUnload = (e) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [isDirty])

  useEffect(() => {
    if (!workflow || !isDirty || isSnippetEditWorkflow(workflow)) return undefined
    const timer = window.setTimeout(() => {
      if (saveWorkflowDraft(workflow)) {
        setMsg('本地草稿已自动保存')
      }
    }, 1800)
    return () => window.clearTimeout(timer)
  }, [workflow, isDirty])

  /** @returns {Promise<true | false | 'needsSaveAs'>} */
  const performSaveCore = useCallback(async () => {
    if (!workflow) return true
    if (isSnippetEditWorkflow(workflow)) {
      setSaving(true)
      setMsg('')
      try {
        const saved = syncWorkflowToSnippet(workflow)
        const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        setSavedAt(now)
        markSaved(workflow)
        setSavePulse(true)
        setTimeout(() => setSavePulse(false), 1200)
        setMsg(`片段「${saved.name}」已保存`)
        return true
      } catch (e) {
        setMsg(e?.message || '保存失败')
        return false
      } finally {
        setSaving(false)
      }
    }
    if (needsSaveAs) return 'needsSaveAs'
    const normalizedWorkflow = normalizeWorkflowGlobalInputs(
      ensureWorkflowBoundaryNodes(workflow),
    )
    const v = validateWorkflowDraft(normalizedWorkflow)
    if (!v.valid) {
      setValidation(v)
      setMsg(COPY.validationFailed)
      return false
    }
    const tid = String(workflow.id || selectedId || '').trim()
    if ((templates.presets || []).some((t) => t.id === tid)) {
      setMsg('系统预设不可覆盖，请复制后编辑')
      return false
    }
    setSaving(true)
    setMsg('')
    try {
      const res = await updateWorkflowTemplate(
        tid,
        normalizedWorkflow,
        { baseRevision: normalizedWorkflow.revision ?? null },
      )
      const savedWorkflow = ensureWorkflowLayout(normalizeWorkflowGlobalInputs(ensureWorkflowBoundaryNodes(res?.data || normalizedWorkflow)), 'tree')
      const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      setSavedAt(now)
      setWorkflow(savedWorkflow)
      markSaved(savedWorkflow)
      clearWorkflowDraft(tid)
      setSavePulse(true)
      setTimeout(() => setSavePulse(false), 1200)
      setMsg(`保存成功 · v${savedWorkflow.revision || 1}`)
      await loadTemplates()
      return true
    } catch (e) {
      const detail = e?.response?.data?.detail
      if (e?.response?.status === 409 && detail?.code === 'WORKFLOW_REVISION_CONFLICT') {
        return resolveRevisionConflict(e, tid, workflow)
      }
      setMsg(conflictMessage(e))
      return false
    } finally {
      setSaving(false)
    }
  }, [workflow, needsSaveAs, selectedId, templates.presets, markSaved, loadTemplates, conflictMessage, resolveRevisionConflict])

  const discardUnsavedChanges = useCallback(() => {
    if (!workflow || !savedSnapshot) return
    const restored = workflowFromSnapshot(savedSnapshot, workflow)
    if (!restored) return
    flushSync(() => {
      setWorkflow(restored)
      setValidation(validateWorkflowDraft(restored))
      setSavedAt('')
      setCanvasSessionKey((k) => k + 1)
    })
    isDirtyRef.current = false
  }, [workflow, savedSnapshot])

  const confirmUnsavedAndProceed = useCallback(async (options, proceed) => {
    const choice = await askUnsavedConfirm({
      title: options.title || COPY.unsavedLeaveTitle,
      message: options.message || COPY.unsavedLeaveConfirm,
      confirmLabel: options.confirmLabel || '保存离开',
      discardLabel: options.discardLabel || '不保存离开',
      cancelLabel: options.cancelLabel || '继续编辑',
    })
    if (choice === 'cancel') return false
    if (choice === 'discard') {
      discardUnsavedChanges()
      const outcome = await proceed?.()
      return outcome !== false
    }
    const result = await performSaveCore()
    if (result === 'needsSaveAs') {
      pendingAfterSaveRef.current = proceed
      setSaveAsOpen(true)
      return false
    }
    if (!result) return false
    const outcome = await proceed?.()
    return outcome !== false
  }, [askUnsavedConfirm, performSaveCore, discardUnsavedChanges])

  const trySetNav = useCallback(async (id) => {
    const item = NAV_ITEMS.find((n) => n.id === id)
    if (id === nav) {
      setMsg(`已在「${item?.label || id}」`)
      return
    }
    const proceed = () => {
      setNav(id)
      saveWorkflowSession({ nav: id, workflowId: selectedId || workflow?.id || '' })
      setMsg(`已切换到「${item?.label || id}」`)
    }
    if (isDirtyRef.current) {
      const ok = await confirmUnsavedAndProceed({
        title: COPY.unsavedLeaveTitle,
        message: COPY.unsavedLeaveConfirm,
        confirmLabel: '保存离开',
        discardLabel: '不保存离开',
      }, proceed)
      if (!ok) return
      return
    }
    proceed()
  }, [nav, confirmUnsavedAndProceed, selectedId, workflow?.id])

  const handleWorkflowChange = (wf, v) => {
    if (wf && !(wf.nodes?.length) && (workflow?.nodes?.length || 0) > 0) return
    setWorkflow(wf)
    if (v) setValidation(v)
    if (savedAt) setSavedAt('')
  }

  const openInWorkbench = useCallback(async (id, workflowName = '', options = {}) => {
    const { force = true, prefetched = null } = options
    const tid = String(id || '').trim()
    if (!tid) return false
    if (!force && selectedId === tid && nav === 'workbench' && workflow?.nodes?.length) {
      setMsg(`已在创作中心 · ${workflow?.name || workflowName || tid}`)
      return true
    }
    const doOpen = async () => {
      recordWorkflowOpen(tid)
      setMsg('')
      try {
        if (tid === 'custom_blank') {
          applyWorkflowToWorkbench({ ...BLANK_WORKFLOW })
        } else if (prefetched?.nodes?.length) {
          applyWorkflowToWorkbench({ ...prefetched, id: tid })
        } else {
          const res = await getWorkflowTemplate(tid)
          applyWorkflowToWorkbench(res.data)
        }
        setNav('workbench')
        saveWorkflowSession({ nav: 'workbench', workflowId: tid })
        const label = workflowName || prefetched?.name || tid
        setMsg(`已进入创作中心 · ${label}`)
        return true
      } catch (e) {
        setMsg(formatApiErrorMessage(e, COPY.openFailed))
        return false
      }
    }
    if (isDirtyRef.current && nav !== 'workbench') {
      return confirmUnsavedAndProceed({
        title: COPY.unsavedSwitchTitle,
        message: COPY.unsavedSwitchConfirm,
        confirmLabel: '保存并切换',
        discardLabel: '不保存并切换',
      }, doOpen)
    }
    if (isDirtyRef.current && nav === 'workbench' && selectedId !== tid) {
      return confirmUnsavedAndProceed({
        title: COPY.unsavedSwitchTitle,
        message: COPY.unsavedSwitchConfirm,
        confirmLabel: '保存并切换',
        discardLabel: '不保存并切换',
      }, doOpen)
    }
    return doOpen()
  }, [nav, selectedId, workflow?.name, workflow?.nodes?.length, applyWorkflowToWorkbench, confirmUnsavedAndProceed])

  const openSnippetInWorkbench = useCallback(async (snippet, options = {}) => {
    const { prefetched = null } = options
    const src = prefetched || snippet
    if (!src?.id) return false
    const doOpen = async () => {
      setMsg('')
      try {
        const wf = ensureWorkflowLayout(snippetToEditableWorkflow(src), 'tree')
        applyWorkflowToWorkbench(wf)
        setNav('workbench')
        saveWorkflowSession({ nav: 'workbench', workflowId: wf.id, snippetEditId: src.id })
        setMsg(`已在创作台打开片段「${src.name}」`)
        return true
      } catch (e) {
        setMsg(e?.message || COPY.openFailed)
        return false
      }
    }
    if (isDirtyRef.current) {
      return confirmUnsavedAndProceed({
        title: COPY.unsavedSwitchTitle,
        message: COPY.unsavedSwitchConfirm,
        confirmLabel: '保存并切换',
        discardLabel: '不保存并切换',
      }, doOpen)
    }
    return doOpen()
  }, [applyWorkflowToWorkbench, confirmUnsavedAndProceed])

  const goWorkbench = async () => {
    const proceed = () => {
      setNav('workbench')
      saveWorkflowSession({ nav: 'workbench', workflowId: selectedId || workflow?.id || '' })
    }
    if (isDirtyRef.current && nav !== 'workbench') {
      const ok = await confirmUnsavedAndProceed({
        title: COPY.unsavedLeaveTitle,
        message: COPY.unsavedLeaveConfirm,
        confirmLabel: '保存离开',
        discardLabel: '不保存离开',
      }, proceed)
      if (!ok) return
      return
    }
    proceed()
  }

  const handleSave = async () => {
    const result = await performSaveCore()
    if (result === 'needsSaveAs') setSaveAsOpen(true)
  }

  const handleSaveAs = async (id, name) => {
    if (!workflow) return
    const wf = normalizeWorkflowGlobalInputs(ensureWorkflowBoundaryNodes({
      ...workflow,
      id,
      name: name || workflow.name || id,
      preset: false,
    }))
    const v = validateWorkflowDraft(wf)
    if (!v.valid) {
      setValidation(v)
      setMsg(COPY.validationFailed)
      return
    }
    setSaving(true)
    setMsg('')
    try {
      const res = await saveWorkflowTemplate(wf)
      const savedWf = ensureWorkflowLayout(normalizeWorkflowGlobalInputs(ensureWorkflowBoundaryNodes(res?.data || wf)), 'tree')
      setSaveAsOpen(false)
      const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      setSavedAt(now)
      markSaved(savedWf)
      setWorkflow(savedWf)
      setSelectedId(id)
      clearWorkflowDraft(id)
      setSavePulse(true)
      setTimeout(() => setSavePulse(false), 1200)
      setMsg(`已保存为 ${name || id} · v${savedWf.revision || 1}`)
      await loadTemplates()
      const pending = pendingAfterSaveRef.current
      pendingAfterSaveRef.current = null
      if (pending) {
        await pending()
      } else {
        await loadWorkflow(id)
        setNav('workbench')
        saveWorkflowSession({ nav: 'workbench', workflowId: id })
      }
    } catch (e) {
      setMsg(conflictMessage(e) || '另存为失败')
    } finally {
      setSaving(false)
    }
  }

  const duplicateWorkflowById = async (templateId, options = {}) => {
    const { asDownload = false, notify = true } = options
    setSaving(true)
    if (notify) setMsg('')
    try {
      const res = await getWorkflowTemplate(templateId)
      const src = res.data
      const id = makeDuplicateWorkflowId(src.id || templateId, src.name)
      const wf = normalizeWorkflowGlobalInputs(ensureWorkflowBoundaryNodes({
        ...src,
        id,
        name: asDownload ? (src.name || id) : `${src.name || id}（副本）`,
        preset: false,
      }))
      await saveWorkflowTemplate(wf)
      await loadTemplates()
      if (notify) {
        setMsg(asDownload ? `「${wf.name}」已下载到我的工作流` : `已复制为 ${wf.name}`)
      }
      if (nav === 'workbench') await loadWorkflow(id)
      return wf
    } catch (e) {
      const errMsg = conflictMessage(e) || '复制失败'
      setMsg(errMsg)
      throw e
    } finally {
      setSaving(false)
    }
  }

  const exportWorkflowById = async (templateId) => {
    const tid = String(templateId || '').trim()
    if (!tid) return false
    setSaving(true)
    setMsg('')
    try {
      const res = await getWorkflowTemplate(tid)
      const wf = res?.data
      if (!wf || typeof wf !== 'object') {
        setMsg('导出失败：未找到工作流')
        return false
      }
      const fileBase = sanitizeWorkflowId(wf.id, '')
        || sanitizeWorkflowId(wf.name, '')
        || sanitizeWorkflowId(tid, '')
        || 'workflow'
      downloadWorkflowExport(wf, `${fileBase}.json`)
      setMsg(`已导出「${wf.name || fileBase}」→ ${fileBase}.json`)
      return true
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '导出失败'))
      return false
    } finally {
      setSaving(false)
    }
  }

  const exportWorkflowsByIds = async (templateIds = []) => {
    const ids = [...new Set((templateIds || []).map((id) => String(id || '').trim()).filter(Boolean))]
    if (!ids.length) {
      setMsg('请先选择要导出的工作流')
      return false
    }
    setSaving(true)
    setMsg('')
    try {
      const workflows = []
      for (const tid of ids) {
        const res = await getWorkflowTemplate(tid)
        const wf = res?.data
        if (!wf || typeof wf !== 'object') {
          throw new Error(`未找到工作流：${tid}`)
        }
        workflows.push(wf)
      }
      if (workflows.length === 1) {
        const wf = workflows[0]
        const fileBase = sanitizeWorkflowId(wf.id, '')
          || sanitizeWorkflowId(wf.name, '')
          || 'workflow'
        downloadWorkflowExport(wf, `${fileBase}.json`)
        setMsg(`已导出「${wf.name || fileBase}」→ ${fileBase}.json`)
      } else {
        const stamp = new Date().toISOString().slice(0, 10)
        const filename = `winknovel-workflows-${stamp}.json`
        downloadWorkflowsExport(workflows, filename)
        setMsg(`已导出 ${workflows.length} 个工作流 → ${filename}`)
      }
      return true
    } catch (e) {
      setMsg(e?.message || formatApiErrorMessage(e, '导出失败'))
      return false
    } finally {
      setSaving(false)
    }
  }

  const importWorkflowsFromPayload = async (rawOrList) => {
    setSaving(true)
    setMsg('')
    try {
      const list = Array.isArray(rawOrList)
        ? rawOrList.map((item) => {
          if (!item || typeof item !== 'object' || !Array.isArray(item.nodes)) {
            throw new Error('工作流内容无效')
          }
          return item
        })
        : parseWorkflowImportPackage(rawOrList)

      if (!list.length) throw new Error('没有可导入的工作流')

      let imported = 0
      const names = []
      for (const parsed of list) {
        const v = validateWorkflow(parsed)
        if (!v.valid) {
          throw new Error(`「${parsed.name || parsed.id || '未命名'}」校验未通过：${v.errors?.[0] || '无效'}`)
        }
        const id = makeDuplicateWorkflowId(parsed.id || parsed.name, parsed.name)
        const wf = normalizeWorkflowGlobalInputs(ensureWorkflowBoundaryNodes({
          ...parsed,
          id,
          name: parsed.name || id,
          preset: false,
        }))
        delete wf.revision
        delete wf.created_at
        delete wf.updated_at
        delete wf.status
        delete wf.published_revision
        const res = await saveWorkflowTemplate(wf)
        const saved = res?.data || wf
        imported += 1
        names.push(saved.name || id)
      }
      await loadTemplates()
      if (imported === 1) {
        setMsg(`已导入「${names[0]}」`)
      } else {
        setMsg(`已导入 ${imported} 个工作流`)
      }
      return { imported, names }
    } catch (e) {
      const errMsg = e?.message || formatApiErrorMessage(e, '导入失败')
      setMsg(errMsg)
      throw (e instanceof Error ? e : new Error(errMsg))
    } finally {
      setSaving(false)
    }
  }

  const performDeleteWorkflow = async (id, { notify = true } = {}) => {
    const tid = String(id || '').trim()
    if (!tid || (templates.presets || []).some((t) => t.id === tid)) return false
    setSaving(true)
    try {
      await deleteWorkflowTemplate(tid)
      clearWorkflowDraft(tid)
      if (notify) setMsg('已删除')
      const data = await loadTemplates()
      if (selectedId === tid) {
        const recentIds = getRecentWorkflowIds(8).filter((rid) => rid !== tid)
        const nextId = recentIds.find((rid) => workflowExistsInCatalog(rid, data))
        if (nextId) {
          await loadWorkflow(nextId)
          saveWorkflowSession({ nav: 'workbench', workflowId: nextId })
        } else {
          setWorkflow(null)
          setSelectedId('')
          setValidation({ valid: true, errors: [] })
          setSavedSnapshot('')
          clearWorkflowSession()
        }
      }
      return true
    } catch (e) {
      setMsg(formatApiErrorMessage(e, '删除失败'))
      throw e
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (id) => {
    const tid = String(id || selectedId || '').trim()
    if (!tid || (templates.presets || []).some((t) => t.id === tid)) return
    const name = (templates.custom || []).find((t) => t.id === tid)?.name || workflow?.name || tid
    const ok = await askConfirm({
      title: COPY.deleteTitle,
      message: COPY.deleteConfirm(name),
      confirmLabel: '删除',
      cancelLabel: '取消',
      tone: 'danger',
    })
    if (!ok) return
    await performDeleteWorkflow(tid, { notify: false })
    setMsg(`已删除「${name}」`)
  }

  const handleRename = async (id, newName) => {
    try {
      const current = await getWorkflowTemplate(id)
      const wf = { ...current.data, name: newName }
      const saved = await updateWorkflowTemplate(id, wf, { baseRevision: current?.data?.revision ?? null })
      await loadTemplates()
      if (selectedId === id) {
        const savedWf = saved?.data || wf
        setWorkflow((w) => (w ? { ...w, ...savedWf, name: newName } : w))
        markSaved({ ...(workflow || savedWf), ...savedWf, name: newName })
        clearWorkflowDraft(id)
      }
      setMsg('已重命名')
    } catch (e) {
      setMsg(conflictMessage(e) || '重命名失败')
    }
  }

  const handleDuplicate = () => duplicateWorkflowById(selectedId)

  const handleNameChange = (name) => {
    setWorkflow((w) => (w ? { ...w, name } : w))
    setSavedAt('')
  }

  const handleCreateBlank = useCallback(async () => {
    const openCreate = () => setCreateOpen(true)
    if (isDirtyRef.current) {
      const ok = await confirmUnsavedAndProceed({
        title: COPY.unsavedLeaveTitle,
        message: COPY.unsavedNewConfirm,
        confirmLabel: '保存并新建',
        discardLabel: '不保存并新建',
      }, async () => {
        openCreate()
        return true
      })
      if (!ok) return
      return
    }
    openCreate()
  }, [confirmUnsavedAndProceed])

  const handleCreateConfirm = useCallback(async ({ name, description }) => {
    const trimmedName = String(name || '').trim()
    if (!trimmedName) throw new Error('请填写工作流名称')
    setCreating(true)
    setMsg('')
    try {
      const id = makeDuplicateWorkflowId(trimmedName, trimmedName)
      const draft = normalizeWorkflowGlobalInputs(ensureWorkflowBoundaryNodes(createBlankWorkflow({
        id,
        name: trimmedName,
        description: String(description || '').trim() || '从空白画布开始搭建',
        preset: false,
      })))
      const res = await saveWorkflowTemplate(draft)
      const saved = ensureWorkflowLayout(
        normalizeWorkflowGlobalInputs(ensureWorkflowBoundaryNodes(res?.data || draft)),
        'tree',
      )
      await loadTemplates()
      setCreateOpen(false)
      applyWorkflowToWorkbench(saved, { offerDraft: false })
      setNav('workbench')
      saveWorkflowSession({ nav: 'workbench', workflowId: saved.id })
      recordWorkflowOpen(saved.id)
      setMsg(`已创建「${saved.name || saved.id}」并进入创作中心`)
      return saved
    } catch (e) {
      const errMsg = formatApiErrorMessage(e, '创建失败')
      setMsg(errMsg)
      throw new Error(errMsg)
    } finally {
      setCreating(false)
    }
  }, [applyWorkflowToWorkbench, loadTemplates])

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const paletteActionsRef = useRef({})

  paletteActionsRef.current = {
    trySetNav,
    openInWorkbench,
    handleCreateBlank,
    handleSave,
    setSaveAsOpen,
    needsSaveAs,
  }

  const paletteCommands = useMemo(() => {
    const cmds = [
      { id: 'nav-my', group: 'nav', label: COPY.myStrategies, hint: '策略列表与宇宙星图', keywords: 'universe my strategies', Icon: IconWorkflows, run: () => paletteActionsRef.current.trySetNav?.('my') },
      { id: 'nav-workbench', group: 'nav', label: COPY.creationCenter, hint: '编辑与试写创作策略', keywords: 'workbench canvas cockpit', Icon: IconWorkbench, run: () => paletteActionsRef.current.trySetNav?.('workbench') },
      { id: 'nav-assets', group: 'nav', label: COPY.components, hint: 'AI 创作燃料库', keywords: 'assets fuel', Icon: IconAssets, run: () => paletteActionsRef.current.trySetNav?.('assets') },
      { id: 'nav-templates', group: 'nav', label: COPY.templateStore, hint: '浏览并安装官方工作流模板', keywords: 'templates store', Icon: IconTemplates, run: () => paletteActionsRef.current.trySetNav?.('templates') },
      { id: 'act-create', group: 'action', label: '启动新工作流', hint: '从空白画布开始', keywords: 'new create blank', Icon: IconPlus, run: () => paletteActionsRef.current.handleCreateBlank?.() },
    ]
    if (workflow && !isPresetSelected) {
      cmds.push({
        id: 'act-save',
        group: 'action',
        label: needsSaveAs ? COPY.saveAs : COPY.saveCurrent,
        hint: 'Ctrl+S',
        keywords: 'save',
        Icon: IconSpark,
        run: () => {
          const a = paletteActionsRef.current
          if (a.needsSaveAs) a.setSaveAsOpen?.(true)
          else a.handleSave?.()
        },
      })
    }
    for (const t of [...(templates.custom || []), ...(templates.presets || [])]) {
      cmds.push({
        id: `wf-${t.id}`,
        group: 'workflow',
        label: t.name || t.id,
        hint: `${t.node_count ?? 0} 节点 · ${(templates.presets || []).some((p) => p.id === t.id) ? '官方' : '自定义'}`,
        keywords: `${t.id} ${t.description || ''}`,
        Icon: IconWorkbench,
        run: () => paletteActionsRef.current.openInWorkbench?.(t.id, t.name || t.id),
      })
    }
    return cmds
  }, [templates, workflow, isPresetSelected, needsSaveAs])

  return (
    <div className="wf-studio" data-surface="studio" data-novelos="1">
      <WorkflowAmbience />
      <div className="wf-studio-layout">
        <nav className="wf-studio-nav" aria-label={COPY.navLabel}>
          <div className="wf-studio-nav-brand">
            <span className="wf-studio-nav-brand-icon">
              <IconWorkbench size={18} />
            </span>
            <div>
              <div className="wf-studio-nav-brand-title">NovelOS</div>
              <div className="wf-studio-nav-brand-sub">AI 创作工作流</div>
            </div>
          </div>

          <button type="button" className="wf-studio-create-btn" onClick={handleCreateBlank}>
            <IconPlus size={18} />
            <span>启动新工作流</span>
          </button>

          <button
            type="button"
            className="wf-studio-cmdk-btn"
            onClick={() => setPaletteOpen(true)}
            title="命令面板（Ctrl+K）"
          >
            <IconSpark size={14} />
            <span>快速指令</span>
            <kbd>Ctrl K</kbd>
          </button>

          <div className="wf-studio-nav-list">
            {NAV_ITEMS.map((item) => {
              const NavIcon = item.Icon
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`wf-studio-nav-item ${nav === item.id ? 'is-active' : ''}`}
                  onClick={() => trySetNav(item.id)}
                >
                  <span className="wf-studio-nav-icon-wrap">
                    <NavIcon size={18} />
                  </span>
                  <span className="wf-studio-nav-label">{item.label}</span>
                  <span className="wf-studio-nav-label-short">{item.shortLabel}</span>
                </button>
              )
            })}
          </div>

          <div className="wf-studio-nav-promo">
            <div className="wf-studio-nav-promo-glow" />
            <div className="wf-studio-nav-promo-art" aria-hidden>
              <span />
              <span />
              <span />
            </div>
            <div className="wf-studio-nav-promo-kicker">当前策略</div>
            <div className="wf-studio-nav-promo-title">{studioStats.activeName}</div>
            <p>{studioStats.activeNodes} 节点 · {studioStats.activeEdges} 连线 · {isDirty ? '等待保存' : '系统同步'}</p>
            <div className="wf-studio-nav-telemetry" aria-label="NovelOS 系统状态">
              <span><strong>{studioStats.total}</strong>工作流</span>
              <span><strong>{studioStats.custom}</strong>我的</span>
              <span><strong>{studioStats.presets}</strong>官方</span>
              <span><strong>{studioStats.totalNodes}</strong>节点</span>
            </div>
            <button type="button" className="wf-promo-link" onClick={() => trySetNav('templates')}>
              浏览模板商店
            </button>
          </div>
        </nav>

        <main className="wf-studio-main" key={nav}>
          <div className="wf-studio-mobile-fabs" aria-label="快捷操作">
            <button
              type="button"
              className="wf-studio-mobile-fab"
              onClick={() => setPaletteOpen(true)}
              aria-label="快速指令"
              title="快速指令"
            >
              <IconSpark size={18} />
            </button>
            <button
              type="button"
              className="wf-studio-mobile-fab wf-studio-mobile-fab--primary"
              onClick={handleCreateBlank}
              aria-label="启动新工作流"
              title="启动新工作流"
            >
              <IconPlus size={20} />
            </button>
          </div>

          <WorkflowErrorBoundary>
            {nav === 'workbench' && (
              <WorkflowWorkbench
                workflow={workflow}
                canvasSessionKey={canvasSessionKey}
                loading={loading}
                readOnly={false}
                contentLocked={isPresetSelected}
                validation={validation}
                saving={saving}
                savedAt={savedAt}
                isDirty={isDirty}
                savePulse={savePulse}
                needsSaveAs={needsSaveAs && !isPresetSelected}
                canDelete={!isPresetSelected && selectedId !== 'custom_blank'}
                onChange={handleWorkflowChange}
                onNameChange={handleNameChange}
                onSave={handleSave}
                onSaveAs={() => setSaveAsOpen(true)}
                onDuplicate={handleDuplicate}
                onDelete={() => handleDelete(selectedId)}
                onNotify={setMsg}
                onGoMyWorkflows={() => trySetNav('my')}
                onGoTemplates={() => trySetNav('templates')}
                onCreateBlank={handleCreateBlank}
                onOpenWorkflow={openInWorkbench}
                onOpenSnippet={openSnippetInWorkbench}
              />
            )}
            {nav === 'my' && (
              <WorkflowMyWorkflowsView
                templates={templates}
                selectedId={selectedId}
                loading={false}
                onSelect={openInWorkbench}
                onCreateBlank={handleCreateBlank}
                onDuplicate={duplicateWorkflowById}
                onExport={exportWorkflowById}
                onExportBatch={exportWorkflowsByIds}
                onImport={importWorkflowsFromPayload}
                onRename={handleRename}
                onDelete={performDeleteWorkflow}
                onGoTemplates={() => trySetNav('templates')}
              />
            )}
            {nav === 'assets' && (
              <WorkflowAssetsView
                onGoWorkbench={goWorkbench}
                onOpenSnippetInWorkbench={(snippet) => openSnippetInWorkbench(snippet, { prefetched: snippet })}
              />
            )}
            {nav === 'templates' && (
              <WorkflowTemplatesView
                onDownload={duplicateWorkflowById}
              />
            )}
          </WorkflowErrorBoundary>
        </main>
      </div>

      <WorkflowCommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        commands={paletteCommands}
      />

      <WorkflowConfirmModal
        open={!!confirmDialog}
        title={confirmDialog?.title}
        message={confirmDialog?.message}
        detail={confirmDialog?.detail}
        tone={confirmDialog?.tone}
        confirmLabel={confirmDialog?.confirmLabel}
        cancelLabel={confirmDialog?.cancelLabel}
        discardLabel={confirmDialog?.discardLabel}
        onConfirm={confirmDialog?.onConfirm}
        onCancel={confirmDialog?.onCancel}
        onDiscard={confirmDialog?.onDiscard}
        busy={saving}
      />

      <WorkflowSaveAsModal
        open={saveAsOpen}
        onClose={() => {
          pendingAfterSaveRef.current = null
          setSaveAsOpen(false)
        }}
        defaultId={sanitizeWorkflowId(workflow?.id || workflow?.name, 'my_workflow').slice(0, 40)}
        defaultName={workflow?.name || '我的工作流'}
        saving={saving}
        onConfirm={handleSaveAs}
      />

      <WorkflowCreateModal
        open={createOpen}
        creating={creating}
        onClose={() => { if (!creating) setCreateOpen(false) }}
        onConfirm={handleCreateConfirm}
      />

      <WorkflowFloatingToast message={msg} onClear={() => setMsg('')} />
    </div>
  )
}
