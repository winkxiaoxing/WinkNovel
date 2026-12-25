import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  deletePlanStructure,
  formatApiErrorMessage,
  patchChapterPlanField,
  updateVolumeOutline,
} from '../../api'
import {
  buildNovelStructureNav,
  getChapterPlotPlanCard,
  parseCorrespondingChapterRangeToEnds,
  resolveFallbackSelection,
} from '../../novelStructureNav'
import { RefineConfirmModal } from '../RefineModal'
import NovelStructureNav from './NovelStructureNav'
import NovelWorkbenchShell from './NovelWorkbenchShell'
import ChapterPlanPreview from './ChapterPlanPreview'
import PlanChapterDrawSection from './PlanChapterDrawSection'
import PlanScopeDrawSection from './PlanScopeDrawSection'
import PlanDrawModal from './PlanDrawModal'
import {
  BLOCK_FIELDS,
  PlanBlockNavStrip,
  PlanChapterNavStrip,
  PlanCollapsiblePanel,
  PlanFieldEditor,
  PlanFieldList,
  PlanPanelHeaderActions,
  PlanScopeZone,
  VOL_EXTRA_FIELDS,
  VOL_SETTING_FIELDS,
  VOL_STORY_FIELDS,
  blockChapterNumbers,
  buildBlockSummary,
  buildVolSummary,
} from './PlanScopePanels'
import { buildPlanAgentPrompt } from '../../workbenchAgentUtils'
import ScopedAgentChat from './ScopedAgentChat'
import { PLAN_FIELDS } from './planFieldConfig'
import {
  chapterPlanUiStatus,
  createKeyedSerialQueue,
  hasPendingPlanDrafts,
  planDraftBackupKey,
} from '../../planWorkbenchUtils'
import {
  safeStorageReadJson,
  safeStorageRemove,
  safeStorageWriteJson,
} from '../../safeStorage'

const CHAPTER_FIELDS = PLAN_FIELDS.map(({ key, label, rows, primary }) => ({
  key,
  label,
  rows: rows || (primary ? 5 : 2),
}))

/**
 * 故事规划 tab 三栏：
 * - 左：与正文 tab 共用的卷/块/章导航；选中粒度只更新中间显示。
 * - 中：卷 / 块 / 章 分层折叠面板；下钻时上层自动折叠，可点击标题栏展开
 * - 右：ScopedAgentChat scope=plan，全权处理对话式规划
 */
export default function PlanWorkbench({
  novelName,
  outlineVolumes,
  volumeOutlines,
  blockOutlines,
  writtenChapterNumbers,
  isWrittenChapter,
  navVolKey,
  setNavVolKey,
  navBlockIndex,
  setNavBlockIndex,
  selectedChapterForPlan,
  setSelectedChapterForPlan,
  getChapterTitle,
  latestChapterNumber,
  onPlanUpdated,
  onBlockOutlineUpdate,
  onApplyPlanFieldsPersist,
  onOutlineUpdate,
  onVolumeOutlineUpdate,
  onVolumesRemoved,
  agentMaps,
}) {
  const normalizedVo = (raw) => {
    if (!raw) return null
    let vo = raw
    if (vo && !vo.卷剧情块 && typeof vo.生成内容 === 'string') {
      try {
        const inner = JSON.parse(vo.生成内容)
        if (inner && typeof inner === 'object') vo = inner
      } catch { /* ignore */ }
    }
    return vo
  }

  const currentVo = useMemo(
    () => normalizedVo(volumeOutlines?.[navVolKey]),
    [volumeOutlines, navVolKey],
  )
  const currentBlock = useMemo(() => {
    const blocks = Array.isArray(currentVo?.卷剧情块) ? currentVo.卷剧情块 : []
    if (navBlockIndex == null) return null
    return blocks[navBlockIndex] || null
  }, [currentVo, navBlockIndex])

  // —— 章节规划编辑器 ——
  const [chDraft, setChDraft] = useState({})
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [showEditor, setShowEditor] = useState(false)
  const [drawModal, setDrawModal] = useState(null)
  const [volPanelOpen, setVolPanelOpen] = useState(true)
  const [blockPanelOpen, setBlockPanelOpen] = useState(true)
  const [chapterPanelOpen, setChapterPanelOpen] = useState(true)
  const [volManualOpen, setVolManualOpen] = useState(false)
  const [blockManualOpen, setBlockManualOpen] = useState(false)
  const [volDraft, setVolDraft] = useState({})
  const [blockDraft, setBlockDraft] = useState({})
  const [volSaving, setVolSaving] = useState(false)
  const [blockSaving, setBlockSaving] = useState(false)
  const [activeMutationCount, setActiveMutationCount] = useState(0)
  const [navigating, setNavigating] = useState(false)
  const [agentPromptRequest, setAgentPromptRequest] = useState(null)
  const [confirmDialog, setConfirmDialog] = useState(null)
  const confirmResolverRef = useRef(null)
  // 手动编辑脏标记 + 快照：切换导航 / 离开界面时自动落盘
  const chDirtyRef = useRef(false)
  const volDirtyRef = useRef(false)
  const blockDirtyRef = useRef(false)
  const navigatingRef = useRef(false)
  const activeMutationCountRef = useRef(0)
  const volumeMutationQueueRef = useRef(createKeyedSerialQueue())
  const latestVolumeSnapshotRef = useRef(new Map())
  const restoredBackupNovelRef = useRef('')
  const editSnapshotRef = useRef({})
  const prevNavRef = useRef({
    navVolKey,
    navBlockIndex,
    selectedChapterForPlan,
    currentVo,
  })

  const requestConfirm = useCallback((opts) => new Promise((resolve) => {
    confirmResolverRef.current = resolve
    setConfirmDialog(opts)
  }), [])

  const closeConfirmDialog = (ok) => {
    confirmResolverRef.current?.(ok)
    confirmResolverRef.current = null
    setConfirmDialog(null)
  }

  const beginMutation = useCallback(() => {
    activeMutationCountRef.current += 1
    setActiveMutationCount(activeMutationCountRef.current)
  }, [])

  const endMutation = useCallback(() => {
    activeMutationCountRef.current = Math.max(0, activeMutationCountRef.current - 1)
    setActiveMutationCount(activeMutationCountRef.current)
  }, [])

  const writeDraftBackup = useCallback((snapshot) => {
    const key = planDraftBackupKey(snapshot?.novelName || novelName)
    if (!key || !hasPendingPlanDrafts(snapshot)) return false
    return safeStorageWriteJson(key, {
      backupId: snapshot.backupId || '',
      novelName: snapshot.novelName || novelName,
      navVolKey: snapshot.navVolKey || '',
      navBlockIndex: snapshot.navBlockIndex ?? null,
      selectedChapterForPlan: snapshot.selectedChapterForPlan ?? null,
      currentVo: snapshot.currentVo || null,
      volManualOpen: Boolean(snapshot.volManualOpen),
      volDraft: snapshot.volDraft || {},
      volDirty: Boolean(snapshot.volDirty),
      blockManualOpen: Boolean(snapshot.blockManualOpen),
      blockDraft: snapshot.blockDraft || {},
      blockDirty: Boolean(snapshot.blockDirty),
      showEditor: Boolean(snapshot.showEditor),
      chDraft: snapshot.chDraft || {},
      chDirty: Boolean(snapshot.chDirty),
    })
  }, [novelName])

  const clearDraftBackup = useCallback((name = novelName, backupId = '') => {
    const key = planDraftBackupKey(name)
    if (!key) return
    if (backupId) {
      const current = safeStorageReadJson(key, null)
      if (current?.backupId && current.backupId !== backupId) return
    }
    safeStorageRemove(key)
  }, [novelName])

  const navTree = useMemo(
    () => buildNovelStructureNav({
      outlineVolumes,
      volumeOutlines,
      blockOutlines,
      writtenChapters: writtenChapterNumbers,
      scope: 'plan',
    }),
    [outlineVolumes, volumeOutlines, blockOutlines, writtenChapterNumbers],
  )

  const mutationBusy = activeMutationCount > 0 || navigating

  const applyNavFallback = useCallback((volKey, blockIndex, chapterNum, tree = navTree) => {
    const fb = resolveFallbackSelection(tree, { volKey, blockIndex, chapterNum })
    setNavVolKey?.(fb.volKey || '')
    setNavBlockIndex?.(fb.blockIndex ?? null)
    setSelectedChapterForPlan?.(fb.chapterNum ?? null)
  }, [navTree, setNavVolKey, setNavBlockIndex, setSelectedChapterForPlan])

  const canDeleteVolume = useCallback(
    (volKey) => !mutationBusy && Boolean(volKey) && (navTree.volumes?.length || 0) > 1,
    [mutationBusy, navTree.volumes],
  )

  const canDeleteBlock = useCallback((volKey, blockIndex) => {
    const vol = navTree.volumes.find((v) => v.volKey === volKey)
    return !mutationBusy && Boolean(vol && vol.blocks.length > 1 && blockIndex != null)
  }, [mutationBusy, navTree.volumes])

  const canDeleteChapterPlan = useCallback(
    (_volKey, _blockIndex, chapterNum, ch) => {
      const n = Number(chapterNum)
      if (mutationBusy || !n || !ch) return false
      if (ch.isWritten || isWrittenChapter?.(n)) return false
      const card = getChapterPlotPlanCard(blockOutlines, n)
      return PLAN_FIELDS.some(({ key }) => String(card?.[key] || '').trim())
    },
    [blockOutlines, isWrittenChapter, mutationBusy],
  )

  const handleDeleteVolume = async (volKey) => {
    if (!novelName || !volKey || activeMutationCountRef.current > 0 || navigatingRef.current) return
    const vol = navTree.volumes.find((v) => v.volKey === volKey)
    const writtenCount = (vol?.blocks || [])
      .flatMap((b) => b.chapters || [])
      .filter((c) => c.isWritten).length
    let message = `确定删除卷「${vol?.label || volKey}」？\n\n将同时移除该卷在大纲与卷纲中的结构记录。`
    if (writtenCount > 0) {
      message += `\n\n注意：该卷内有 ${writtenCount} 章已写正文，正文及已写章节规划会保留，未写章节规划会清理。`
    }
    if (navVolKey === volKey && (volDirtyRef.current || blockDirtyRef.current || chDirtyRef.current)) {
      message += '\n\n当前卷还有未保存的手动编辑，确认删除后将放弃这些草稿。'
    }
    const ok = await requestConfirm({
      title: '删除卷',
      message,
      confirmLabel: '删除',
      danger: true,
    })
    if (!ok) return
    if (activeMutationCountRef.current > 0 || navigatingRef.current) {
      setErr('当前仍有保存任务，请等待完成后再删除')
      return
    }
    beginMutation()
    setSaving(true)
    setErr('')
    setMsg('')
    try {
      const r = await deletePlanStructure(novelName, { scope: 'volume', vol_key: volKey })
      const data = r.data || {}
      if (data.outline) onOutlineUpdate?.(data.outline)
      if (Array.isArray(data.removed_volumes)) onVolumesRemoved?.(data.removed_volumes)
      await onPlanUpdated?.()
      if (navVolKey === volKey) {
        chDirtyRef.current = false
        volDirtyRef.current = false
        blockDirtyRef.current = false
        setShowEditor(false)
        setVolManualOpen(false)
        setBlockManualOpen(false)
      }
      if (navVolKey === volKey) {
        const nextTree = {
          volumes: (navTree.volumes || []).filter((item) => item.volKey !== volKey),
        }
        applyNavFallback('', null, null, nextTree)
      }
      setMsg(data.warning || '卷已删除')
    } catch (e) {
      setErr(formatApiErrorMessage(e, '删除失败'))
    } finally {
      setSaving(false)
      endMutation()
    }
  }

  const handleDeleteBlock = async (volKey, blockIndex) => {
    if (
      !novelName || !volKey || blockIndex == null
      || activeMutationCountRef.current > 0 || navigatingRef.current
    ) return
    const vol = navTree.volumes.find((v) => v.volKey === volKey)
    const block = vol?.blocks?.find((b) => b.blockIndex === blockIndex)
    const writtenCount = (block?.chapters || []).filter((c) => c.isWritten).length
    let message = `确定删除块「${block?.label || `块 ${blockIndex + 1}`}」？\n\n将移除该块的剧情结构（章段范围），不会自动调整其它块章号。`
    if (writtenCount > 0) {
      message += `\n\n注意：该块内有 ${writtenCount} 章已写正文，正文及已写章节规划会保留，未写章节规划会清理。`
    }
    if (
      navVolKey === volKey
      && navBlockIndex === blockIndex
      && (volDirtyRef.current || blockDirtyRef.current || chDirtyRef.current)
    ) {
      message += '\n\n当前块还有未保存的手动编辑，确认删除后将放弃这些草稿。'
    }
    const ok = await requestConfirm({
      title: '删除块',
      message,
      confirmLabel: '删除',
      danger: true,
    })
    if (!ok) return
    if (activeMutationCountRef.current > 0 || navigatingRef.current) {
      setErr('当前仍有保存任务，请等待完成后再删除')
      return
    }
    beginMutation()
    setSaving(true)
    setErr('')
    setMsg('')
    try {
      const r = await deletePlanStructure(novelName, {
        scope: 'block',
        vol_key: volKey,
        block_index: blockIndex,
      })
      const data = r.data || {}
      if (data.outline) onOutlineUpdate?.(data.outline)
      if (data.volume_outline) onVolumeOutlineUpdate?.(volKey, data.volume_outline)
      await onPlanUpdated?.()
      if (navVolKey === volKey && navBlockIndex === blockIndex) {
        chDirtyRef.current = false
        volDirtyRef.current = false
        blockDirtyRef.current = false
        setShowEditor(false)
        setVolManualOpen(false)
        setBlockManualOpen(false)
        setNavVolKey?.(volKey)
        setNavBlockIndex?.(null)
        setSelectedChapterForPlan?.(null)
      }
      setMsg(data.warning || '块已删除')
    } catch (e) {
      setErr(formatApiErrorMessage(e, '删除失败'))
    } finally {
      setSaving(false)
      endMutation()
    }
  }

  const handleDeleteChapterPlan = async (volKey, blockIndex, chapterNum) => {
    if (
      !novelName || !volKey || blockIndex == null || !chapterNum
      || activeMutationCountRef.current > 0 || navigatingRef.current
    ) return
    const ok = await requestConfirm({
      title: '删除章节规划',
      message: `确定删除第 ${chapterNum} 章的剧情规划？\n\n将移除该章规划卡及章节名称、目标、钩子等字段。`,
      confirmLabel: '删除',
      danger: true,
    })
    if (!ok) return
    if (activeMutationCountRef.current > 0 || navigatingRef.current) {
      setErr('当前仍有保存任务，请等待完成后再删除')
      return
    }
    beginMutation()
    setSaving(true)
    setErr('')
    setMsg('')
    try {
      const r = await deletePlanStructure(novelName, {
        scope: 'chapter',
        vol_key: volKey,
        block_index: blockIndex,
        chapter_num: chapterNum,
      })
      const data = r?.data || {}
      if (data.block_outline != null && data.storage_key) {
        onBlockOutlineUpdate?.(data.block_outline, data.storage_key)
      }
      await onPlanUpdated?.()
      if (selectedChapterForPlan === chapterNum) {
        const empty = {}
        CHAPTER_FIELDS.forEach((f) => { empty[f.key] = '' })
        setChDraft(empty)
        setShowEditor(false)
        chDirtyRef.current = false
      }
      setMsg(`第 ${chapterNum} 章规划已删除`)
    } catch (e) {
      setErr(formatApiErrorMessage(e, '删除失败'))
    } finally {
      setSaving(false)
      endMutation()
    }
  }

  useEffect(() => {
    if (selectedChapterForPlan != null && navBlockIndex != null) {
      setVolPanelOpen(false)
      setBlockPanelOpen(false)
      setChapterPanelOpen(true)
    } else if (navBlockIndex != null) {
      setVolPanelOpen(false)
      setBlockPanelOpen(true)
    } else {
      setVolPanelOpen(true)
      setBlockPanelOpen(true)
    }
  }, [navVolKey, navBlockIndex, selectedChapterForPlan])

  useEffect(() => {
    if (navVolKey && currentVo) {
      latestVolumeSnapshotRef.current.set(navVolKey, currentVo)
    }
  }, [navVolKey, currentVo])

  // 持续同步编辑快照，供导航切换 / 卸载时自动保存
  useEffect(() => {
    editSnapshotRef.current = {
      novelName,
      showEditor,
      chDraft,
      chDirty: chDirtyRef.current,
      volManualOpen,
      volDraft,
      volDirty: volDirtyRef.current,
      blockManualOpen,
      blockDraft,
      blockDirty: blockDirtyRef.current,
      currentVo,
      navVolKey,
      navBlockIndex,
      selectedChapterForPlan,
    }
  })

  const persistChapterPlan = useCallback(async ({
    volKey,
    blockIndex,
    chapterNum,
    draft,
    quiet = false,
  }) => {
    if (!novelName || !volKey || chapterNum == null || blockIndex == null) return false
    if (!quiet) {
      setSaving(true)
      setErr('')
      setMsg('')
    }
    beginMutation()
    try {
      const fields = {}
      CHAPTER_FIELDS.forEach((field) => {
        fields[field.key] = String(draft?.[field.key] || '').trim()
      })
      await patchChapterPlanField(novelName, {
        vol_key: volKey,
        block_index: blockIndex,
        scope: 'chapter',
        chapter_num: chapterNum,
        fields,
      })
      if (!quiet) setMsg('已保存')
      await onPlanUpdated?.()
      return true
    } catch (e) {
      setErr(formatApiErrorMessage(e, quiet ? '自动保存章节规划失败' : '保存失败'))
      return false
    } finally {
      if (!quiet) setSaving(false)
      endMutation()
    }
  }, [beginMutation, endMutation, novelName, onPlanUpdated])

  const persistVolDraft = useCallback(async ({
    volKey,
    draft,
    voBase,
    quiet = false,
  }) => {
    if (!novelName || !volKey) return false
    if (!quiet) {
      setVolSaving(true)
      setErr('')
      setMsg('')
    }
    beginMutation()
    try {
      const fields = {}
      ;[...VOL_STORY_FIELDS, ...VOL_SETTING_FIELDS].forEach((field) => {
        fields[field.key] = String(draft?.[field.key] || '').trim()
      })
      await volumeMutationQueueRef.current.enqueue(volKey, async () => {
        const latest = latestVolumeSnapshotRef.current.get(volKey) || voBase || {}
        const vo = JSON.parse(JSON.stringify(latest))
        VOL_EXTRA_FIELDS.forEach((f) => {
          vo[f.key] = String(draft?.[f.key] || '').trim()
        })
        const response = await patchChapterPlanField(novelName, {
          vol_key: volKey,
          block_index: 0,
          scope: 'volume',
          fields,
          volume_outline: vo,
        })
        const savedVo = response?.data?.volume_outline || vo
        latestVolumeSnapshotRef.current.set(volKey, savedVo)
        onVolumeOutlineUpdate?.(volKey, savedVo)
        await onPlanUpdated?.()
      })
      if (!quiet) setMsg('卷级规划已保存')
      return true
    } catch (e) {
      setErr(formatApiErrorMessage(e, quiet ? '自动保存卷级规划失败' : '保存失败'))
      return false
    } finally {
      if (!quiet) setVolSaving(false)
      endMutation()
    }
  }, [beginMutation, endMutation, novelName, onPlanUpdated, onVolumeOutlineUpdate])

  const persistBlockDraft = useCallback(async ({
    volKey,
    blockIndex,
    draft,
    voBase,
    quiet = false,
  }) => {
    if (!novelName || !volKey || blockIndex == null || !voBase) return false
    if (!quiet) {
      setBlockSaving(true)
      setErr('')
      setMsg('')
    }
    beginMutation()
    try {
      await volumeMutationQueueRef.current.enqueue(volKey, async () => {
        const latest = latestVolumeSnapshotRef.current.get(volKey) || voBase
        if (!latest) throw new Error('缺少当前卷纲，无法保存剧情块')
        const vo = JSON.parse(JSON.stringify(latest))
        const blocks = Array.isArray(vo.卷剧情块) ? [...vo.卷剧情块] : []
        blocks[blockIndex] = { ...(blocks[blockIndex] || {}), ...draft }
        vo.卷剧情块 = blocks
        const response = await updateVolumeOutline(novelName, volKey, vo)
        const savedVo = response?.data?.volume_outline || vo
        latestVolumeSnapshotRef.current.set(volKey, savedVo)
        onVolumeOutlineUpdate?.(volKey, savedVo)
        await onPlanUpdated?.()
      })
      if (!quiet) setMsg('块剧情已保存')
      return true
    } catch (e) {
      setErr(formatApiErrorMessage(e, quiet ? '自动保存剧情块失败' : '保存失败'))
      return false
    } finally {
      if (!quiet) setBlockSaving(false)
      endMutation()
    }
  }, [beginMutation, endMutation, novelName, onPlanUpdated, onVolumeOutlineUpdate])

  const flushPendingManualEdits = useCallback(async (snap) => {
    if (!snap?.novelName) return true
    // 卷/块共用同一 volume_outline 条目，必须串行合并保存，避免并行 PUT 互相覆盖
    let voForBlock = snap.currentVo
    if (snap.volDirty && snap.navVolKey) {
      const saved = await persistVolDraft({
        volKey: snap.navVolKey,
        draft: snap.volDraft,
        voBase: snap.currentVo,
        quiet: true,
      })
      if (!saved) return false
      const voExtra = {}
      VOL_EXTRA_FIELDS.forEach((f) => {
        voExtra[f.key] = String(snap.volDraft?.[f.key] || '').trim()
      })
      voForBlock = { ...(snap.currentVo || {}), ...voExtra }
    }
    if (snap.blockDirty && snap.navVolKey != null && snap.navBlockIndex != null) {
      const saved = await persistBlockDraft({
        volKey: snap.navVolKey,
        blockIndex: snap.navBlockIndex,
        draft: snap.blockDraft,
        voBase: voForBlock,
        quiet: true,
      })
      if (!saved) return false
    }
    if (snap.chDirty && snap.selectedChapterForPlan != null) {
      const saved = await persistChapterPlan({
        volKey: snap.navVolKey,
        blockIndex: snap.navBlockIndex,
        chapterNum: snap.selectedChapterForPlan,
        draft: snap.chDraft,
        quiet: true,
      })
      if (!saved) return false
    }
    return true
  }, [persistBlockDraft, persistChapterPlan, persistVolDraft])

  const flushPendingManualEditsRef = useRef(flushPendingManualEdits)
  flushPendingManualEditsRef.current = flushPendingManualEdits

  useEffect(() => {
    if (!novelName || restoredBackupNovelRef.current === novelName) return
    restoredBackupNovelRef.current = novelName
    const key = planDraftBackupKey(novelName)
    const backup = key ? safeStorageReadJson(key, null) : null
    if (!backup || backup.novelName !== novelName || !hasPendingPlanDrafts(backup)) return

    const restored = {
      ...backup,
      novelName,
      navVolKey: backup.navVolKey || '',
      navBlockIndex: backup.navBlockIndex ?? null,
      selectedChapterForPlan: backup.selectedChapterForPlan ?? null,
      currentVo: backup.currentVo || null,
    }
    editSnapshotRef.current = restored
    prevNavRef.current = {
      navVolKey: restored.navVolKey,
      navBlockIndex: restored.navBlockIndex,
      selectedChapterForPlan: restored.selectedChapterForPlan,
      currentVo: restored.currentVo,
    }
    setVolDraft(restored.volDraft || {})
    setBlockDraft(restored.blockDraft || {})
    setChDraft(restored.chDraft || {})
    volDirtyRef.current = Boolean(restored.volDirty)
    blockDirtyRef.current = Boolean(restored.blockDirty)
    chDirtyRef.current = Boolean(restored.chDirty)
    setVolManualOpen(Boolean(restored.volDirty || restored.volManualOpen))
    setBlockManualOpen(Boolean(restored.blockDirty || restored.blockManualOpen))
    setShowEditor(Boolean(restored.chDirty || restored.showEditor))
    setNavVolKey?.(restored.navVolKey)
    setNavBlockIndex?.(restored.navBlockIndex)
    setSelectedChapterForPlan?.(restored.selectedChapterForPlan)
    setErr('已恢复上次未确认保存的剧情规划草稿，请检查后点击「保存编辑」')
  }, [
    novelName,
    setNavBlockIndex,
    setNavVolKey,
    setSelectedChapterForPlan,
  ])

  useEffect(() => {
    const prev = prevNavRef.current
    const changed = (
      prev.navVolKey !== navVolKey
      || prev.navBlockIndex !== navBlockIndex
      || prev.selectedChapterForPlan !== selectedChapterForPlan
    )
    if (changed) {
      // 草稿仍属于上一导航上下文；currentVo 必须用上一卷的快照
      const snap = {
        ...editSnapshotRef.current,
        backupId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        navVolKey: prev.navVolKey,
        navBlockIndex: prev.navBlockIndex,
        selectedChapterForPlan: prev.selectedChapterForPlan,
        currentVo: prev.currentVo,
        chDirty: chDirtyRef.current,
        volDirty: volDirtyRef.current,
        blockDirty: blockDirtyRef.current,
      }
      const hasPending = hasPendingPlanDrafts(snap)
      if (hasPending) {
        writeDraftBackup(snap)
        void flushPendingManualEditsRef.current(snap).then((saved) => {
          if (saved) {
            clearDraftBackup(snap.novelName, snap.backupId)
          } else {
            setErr(
              `离开「${snap.navVolKey || '原规划目标'}」时自动保存失败，`
              + '草稿已保留；重新进入剧情规划后可恢复。',
            )
          }
        })
      }
      setVolManualOpen(false)
      setBlockManualOpen(false)
      setDrawModal(null)
      setShowEditor(false)
      chDirtyRef.current = false
      volDirtyRef.current = false
      blockDirtyRef.current = false
      setMsg('')
      if (!hasPending) setErr('')
    }
    prevNavRef.current = {
      navVolKey,
      navBlockIndex,
      selectedChapterForPlan,
      currentVo,
    }
  }, [
    navVolKey,
    navBlockIndex,
    selectedChapterForPlan,
    currentVo,
    clearDraftBackup,
    writeDraftBackup,
  ])

  // 离开剧情规划界面时落盘未保存的手动编辑
  useEffect(() => () => {
    const prev = prevNavRef.current
    const snap = {
      ...editSnapshotRef.current,
      backupId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      navVolKey: prev.navVolKey,
      navBlockIndex: prev.navBlockIndex,
      selectedChapterForPlan: prev.selectedChapterForPlan,
      currentVo: prev.currentVo ?? editSnapshotRef.current.currentVo,
      chDirty: chDirtyRef.current,
      volDirty: volDirtyRef.current,
      blockDirty: blockDirtyRef.current,
    }
    if (!hasPendingPlanDrafts(snap)) return
    writeDraftBackup(snap)
    void flushPendingManualEditsRef.current(snap).then((saved) => {
      if (saved) clearDraftBackup(snap.novelName, snap.backupId)
    })
  }, [clearDraftBackup, writeDraftBackup])

  const navigateAfterSaving = useCallback(async (volKey, blockIndex, chapterNum) => {
    if (navigatingRef.current || activeMutationCountRef.current > 0) return
    navigatingRef.current = true
    setNavigating(true)
    try {
      const snap = {
        ...editSnapshotRef.current,
        navVolKey,
        navBlockIndex,
        selectedChapterForPlan,
        currentVo,
        chDirty: chDirtyRef.current,
        volDirty: volDirtyRef.current,
        blockDirty: blockDirtyRef.current,
      }
      const saved = await flushPendingManualEditsRef.current(snap)
      if (!saved) return
      chDirtyRef.current = false
      volDirtyRef.current = false
      blockDirtyRef.current = false
      clearDraftBackup(novelName)
      setNavVolKey?.(volKey)
      setNavBlockIndex?.(blockIndex)
      setSelectedChapterForPlan?.(chapterNum)
    } finally {
      navigatingRef.current = false
      setNavigating(false)
    }
  }, [
    clearDraftBackup,
    currentVo,
    navBlockIndex,
    navVolKey,
    novelName,
    selectedChapterForPlan,
    setNavBlockIndex,
    setNavVolKey,
    setSelectedChapterForPlan,
  ])

  const writtenSet = useMemo(
    () => new Set((writtenChapterNumbers || []).map(Number).filter((n) => n > 0)),
    [writtenChapterNumbers],
  )

  useEffect(() => {
    setMsg('')
    if (!chDirtyRef.current) setErr('')
    if (!selectedChapterForPlan) {
      if (!chDirtyRef.current) {
        setChDraft({})
        chDirtyRef.current = false
      }
      return
    }
    // 手动编辑未保存时，不要被 Agent 写回 / 刷新 blockOutlines 冲掉本地草稿
    if (chDirtyRef.current) return
    const c = getChapterPlotPlanCard(blockOutlines, selectedChapterForPlan) || {}
    const next = {}
    CHAPTER_FIELDS.forEach((f) => { next[f.key] = String(c[f.key] || '').trim() })
    setChDraft(next)
    chDirtyRef.current = false
  }, [selectedChapterForPlan, blockOutlines])

  const isWritten = useMemo(
    () => (selectedChapterForPlan ? isWrittenChapter?.(selectedChapterForPlan) : false),
    [selectedChapterForPlan, isWrittenChapter],
  )
  const selectedPlanCard = useMemo(
    () => (selectedChapterForPlan
      ? getChapterPlotPlanCard(blockOutlines, selectedChapterForPlan)
      : null),
    [selectedChapterForPlan, blockOutlines],
  )
  const selectedPlanStatus = useMemo(
    () => chapterPlanUiStatus(selectedPlanCard, isWritten),
    [selectedPlanCard, isWritten],
  )

  const handleSaveChapter = async ({ quiet = false, closeAfter = false } = {}) => {
    const ok = await persistChapterPlan({
      volKey: navVolKey,
      blockIndex: navBlockIndex,
      chapterNum: selectedChapterForPlan,
      draft: chDraft,
      quiet,
    })
    if (ok) {
      chDirtyRef.current = false
      if (!volDirtyRef.current && !blockDirtyRef.current) clearDraftBackup(novelName)
      if (closeAfter) setShowEditor(false)
    }
    return ok
  }

  const applyPlanFieldsFromAgent = async (fields) => {
    if (!fields || typeof fields !== 'object') return
    const next = { ...chDraft }
    CHAPTER_FIELDS.forEach((f) => {
      const v = String(fields[f.key] || '').trim()
      if (v) next[f.key] = v
    })
    setChDraft(next)
    chDirtyRef.current = true
    if (onApplyPlanFieldsPersist) {
      await onApplyPlanFieldsPersist(fields)
      chDirtyRef.current = false
      setMsg('已从 Agent 生成并保存规划字段')
    } else {
      chDirtyRef.current = true
      setShowEditor(true)
      setMsg('已从 Agent 建议回填规划字段，请点击右上角「保存编辑」')
    }
  }

  const volStruct = useMemo(
    () => (navVolKey && outlineVolumes?.[navVolKey] ? outlineVolumes[navVolKey] : {}),
    [outlineVolumes, navVolKey],
  )

  const volTitle = currentVo?.卷名 || volStruct.卷名 || navVolKey
  const volChapRange = volStruct.对应章节 || currentVo?.对应章节
  const volBlocks = useMemo(
    () => (Array.isArray(currentVo?.卷剧情块) ? currentVo.卷剧情块 : []),
    [currentVo?.卷剧情块],
  )
  const blockChapters = useMemo(
    () => blockChapterNumbers(currentBlock),
    [currentBlock],
  )

  const volAnchorChapter = useMemo(() => {
    const parsed = parseCorrespondingChapterRangeToEnds(volChapRange)
    if (parsed?.start) return parsed.start
    const firstBlock = volBlocks[0]
    const nums = blockChapterNumbers(firstBlock)
    return nums[0] ?? null
  }, [volChapRange, volBlocks])

  const syncVolDraft = () => {
    const coerceField = (raw) => {
      if (raw == null) return ''
      if (Array.isArray(raw)) return raw.map((x) => String(x ?? '').trim()).filter(Boolean).join('\n')
      if (typeof raw === 'object') {
        try { return JSON.stringify(raw, null, 2) } catch { return String(raw) }
      }
      return String(raw).trim()
    }
    const volData = {
      ...volStruct,
      本卷故事: volStruct.本卷故事 || currentVo?.卷故事 || '',
    }
    const draft = { ...volData }
    ;[...VOL_STORY_FIELDS, ...VOL_SETTING_FIELDS, ...VOL_EXTRA_FIELDS].forEach((f) => {
      const fromVo = currentVo?.[f.key]
      const fromStruct = draft[f.key]
      draft[f.key] = coerceField(fromVo != null && fromVo !== '' ? fromVo : fromStruct)
    })
    setVolDraft(draft)
    volDirtyRef.current = false
  }

  const syncBlockDraft = () => {
    if (!currentBlock) return
    const draft = {}
    BLOCK_FIELDS.forEach((f) => {
      draft[f.key] = String(currentBlock[f.key] || '').trim()
    })
    setBlockDraft(draft)
    blockDirtyRef.current = false
  }

  const triggerAgentFill = (level) => {
    const text = buildPlanAgentPrompt(level, {
      volKey: navVolKey,
      volTitle,
      volStruct,
      currentVo,
      currentBlock,
      blockIndex: navBlockIndex,
      chapterNum: selectedChapterForPlan,
      blockOutlines,
      blockChapters,
      chDraft,
    })
    if (!text) return
    setAgentPromptRequest({ id: Date.now(), level, text })
  }

  const openDrawModal = async (level) => {
    // 打开抽卡前先落盘当前手动编辑，避免未保存内容丢失
    if (level === 'vol' && volManualOpen && volDirtyRef.current) {
      const ok = await persistVolDraft({
        volKey: navVolKey,
        draft: volDraft,
        voBase: currentVo,
        quiet: true,
      })
      if (!ok) return
      volDirtyRef.current = false
      if (!blockDirtyRef.current && !chDirtyRef.current) clearDraftBackup(novelName)
    }
    if (level === 'block' && blockManualOpen && blockDirtyRef.current) {
      const ok = await persistBlockDraft({
        volKey: navVolKey,
        blockIndex: navBlockIndex,
        draft: blockDraft,
        voBase: currentVo,
        quiet: true,
      })
      if (!ok) return
      blockDirtyRef.current = false
      if (!volDirtyRef.current && !chDirtyRef.current) clearDraftBackup(novelName)
    }
    if (level === 'chapter' && showEditor && chDirtyRef.current) {
      const ok = await persistChapterPlan({
        volKey: navVolKey,
        blockIndex: navBlockIndex,
        chapterNum: selectedChapterForPlan,
        draft: chDraft,
        quiet: true,
      })
      if (!ok) return
      chDirtyRef.current = false
      if (!volDirtyRef.current && !blockDirtyRef.current) clearDraftBackup(novelName)
    }
    setDrawModal((prev) => (prev === level ? null : level))
    if (level === 'vol') setVolManualOpen(false)
    if (level === 'block') setBlockManualOpen(false)
    if (level === 'chapter') setShowEditor(false)
  }

  const closeDrawModal = () => setDrawModal(null)

  const toggleManualMode = async (level) => {
    if (level === 'vol') {
      if (volManualOpen) {
        const ok = volDirtyRef.current
          ? await persistVolDraft({ volKey: navVolKey, draft: volDraft, voBase: currentVo })
          : true
        if (ok) {
          volDirtyRef.current = false
          if (!blockDirtyRef.current && !chDirtyRef.current) clearDraftBackup(novelName)
          setVolManualOpen(false)
        }
        return
      }
      syncVolDraft()
      setVolManualOpen(true)
      setDrawModal(null)
      return
    }
    if (level === 'block') {
      if (blockManualOpen) {
        const ok = blockDirtyRef.current
          ? await persistBlockDraft({
            volKey: navVolKey,
            blockIndex: navBlockIndex,
            draft: blockDraft,
            voBase: currentVo,
          })
          : true
        if (ok) {
          blockDirtyRef.current = false
          if (!volDirtyRef.current && !chDirtyRef.current) clearDraftBackup(novelName)
          setBlockManualOpen(false)
        }
        return
      }
      syncBlockDraft()
      setBlockManualOpen(true)
      setDrawModal(null)
      return
    }
    if (showEditor) {
      const ok = chDirtyRef.current
        ? await handleSaveChapter()
        : true
      if (ok) setShowEditor(false)
      return
    }
    setShowEditor(true)
    setDrawModal(null)
  }

  const applyScopeDrawDraft = (level, draft, title) => {
    if (level === 'vol') {
      const base = {
        ...volStruct,
        本卷故事: volStruct.本卷故事 || currentVo?.卷故事 || '',
      }
      VOL_EXTRA_FIELDS.forEach((f) => {
        base[f.key] = String(currentVo?.[f.key] || volDraft[f.key] || '').trim()
      })
      VOL_SETTING_FIELDS.forEach((f) => {
        base[f.key] = String(volStruct[f.key] || volDraft[f.key] || '').trim()
      })
      setVolDraft({ ...base, ...draft })
      volDirtyRef.current = true
      setVolManualOpen(true)
      setDrawModal(null)
      setMsg(title ? `已应用抽卡方案「${title}」，请确认后点击右上角「保存编辑」` : '已应用抽卡方案，请确认后保存')
      return
    }
    if (level === 'block') {
      const base = {}
      BLOCK_FIELDS.forEach((f) => {
        base[f.key] = String(currentBlock?.[f.key] || blockDraft[f.key] || '').trim()
      })
      setBlockDraft({ ...base, ...draft })
      blockDirtyRef.current = true
      setBlockManualOpen(true)
      setDrawModal(null)
      setMsg(title ? `已应用抽卡方案「${title}」，请确认后点击右上角「保存编辑」` : '已应用抽卡方案，请确认后保存')
    }
  }

  const renderVolPanel = () => {
    const volData = {
      ...volStruct,
      本卷故事: volStruct.本卷故事 || currentVo?.卷故事 || '',
    }
    return (
      <PlanCollapsiblePanel
        key="volume"
        level="vol"
        title="卷剧情"
        meta={volTitle}
        collapsed={!volPanelOpen}
        onToggle={() => setVolPanelOpen((v) => !v)}
        summary={buildVolSummary(volData, volTitle, volChapRange)}
        badge={volChapRange ? (
          <span className="plan-scope-panel__badge">{volChapRange}</span>
        ) : null}
        headerActions={(
          <PlanPanelHeaderActions
            onAiFill={() => triggerAgentFill('vol')}
            onDraw={() => openDrawModal('vol')}
            drawActive={drawModal === 'vol'}
            onManualFill={() => toggleManualMode('vol')}
            manualActive={volManualOpen}
            manualSaving={volSaving}
            aiDisabled={mutationBusy}
            drawDisabled={mutationBusy}
            manualDisabled={mutationBusy && !volSaving}
          />
        )}
      >
        {volManualOpen ? (
          <>
            <PlanScopeZone title="手动编辑 · 故事主线">
              <PlanFieldEditor
                fields={VOL_STORY_FIELDS}
                data={volDraft}
                onChange={(k, v) => {
                  volDirtyRef.current = true
                  setVolDraft((p) => ({ ...p, [k]: v }))
                }}
              />
            </PlanScopeZone>
            <PlanScopeZone title="手动编辑 · 卷级设定">
              <PlanFieldEditor
                fields={VOL_SETTING_FIELDS}
                data={volDraft}
                onChange={(k, v) => {
                  volDirtyRef.current = true
                  setVolDraft((p) => ({ ...p, [k]: v }))
                }}
              />
            </PlanScopeZone>
            <PlanScopeZone title="手动编辑 · 卷纲补充">
              <PlanFieldEditor
                fields={VOL_EXTRA_FIELDS}
                data={volDraft}
                onChange={(k, v) => {
                  volDirtyRef.current = true
                  setVolDraft((p) => ({ ...p, [k]: v }))
                }}
              />
            </PlanScopeZone>
          </>
        ) : (
          <>
            <PlanScopeZone title="故事主线">
              <PlanFieldList fields={VOL_STORY_FIELDS} data={volData} />
            </PlanScopeZone>
            <PlanScopeZone title="卷级设定">
              <PlanFieldList fields={VOL_SETTING_FIELDS} data={volStruct} />
            </PlanScopeZone>
            <PlanScopeZone title="卷纲补充">
              <PlanFieldList fields={VOL_EXTRA_FIELDS} data={currentVo || {}} />
            </PlanScopeZone>
          </>
        )}
        {volBlocks.length > 0 && (
          <PlanScopeZone title="块导航">
            <PlanBlockNavStrip
              blocks={volBlocks}
              activeIndex={navBlockIndex}
              onSelect={(i) => void navigateAfterSaving(navVolKey, i, null)}
            />
          </PlanScopeZone>
        )}
      </PlanCollapsiblePanel>
    )
  }

  const renderBlockPanel = () => {
    if (!currentBlock) {
      return (
        <div key="block" className="plan-detail-empty plan-detail-empty--inline">
          未找到对应剧情块
        </div>
      )
    }
    const blockIdx = (navBlockIndex ?? 0) + 1
    const blockRange = currentBlock.对应章节
    return (
      <PlanCollapsiblePanel
        key="block"
        level="block"
        title={`块 ${blockIdx}`}
        meta={currentBlock.块标题 || blockRange || ''}
        collapsed={!blockPanelOpen}
        onToggle={() => setBlockPanelOpen((v) => !v)}
        summary={buildBlockSummary(currentBlock, navBlockIndex)}
        badge={blockRange ? (
          <span className="plan-scope-panel__badge">{blockRange}</span>
        ) : null}
        headerActions={(
          <PlanPanelHeaderActions
            onAiFill={() => triggerAgentFill('block')}
            onDraw={() => openDrawModal('block')}
            drawActive={drawModal === 'block'}
            onManualFill={() => toggleManualMode('block')}
            manualActive={blockManualOpen}
            manualSaving={blockSaving}
            aiDisabled={mutationBusy}
            drawDisabled={mutationBusy}
            manualDisabled={mutationBusy && !blockSaving}
          />
        )}
      >
        {blockManualOpen ? (
          <PlanScopeZone title="手动编辑 · 块剧情">
            <PlanFieldEditor
              fields={BLOCK_FIELDS}
              data={blockDraft}
              onChange={(k, v) => {
                blockDirtyRef.current = true
                setBlockDraft((p) => ({ ...p, [k]: v }))
              }}
            />
          </PlanScopeZone>
        ) : (
          <PlanScopeZone title="块剧情">
            <PlanFieldList fields={BLOCK_FIELDS} data={currentBlock} />
          </PlanScopeZone>
        )}
        {blockChapters.length > 0 && (
          <PlanScopeZone title="章节导航">
            <PlanChapterNavStrip
              chapters={blockChapters}
              activeChapter={selectedChapterForPlan}
              blockOutlines={blockOutlines}
              writtenSet={writtenSet}
              onSelect={(n) => void navigateAfterSaving(navVolKey, navBlockIndex, n)}
            />
          </PlanScopeZone>
        )}
      </PlanCollapsiblePanel>
    )
  }

  const renderChapterPanel = () => {
    let statusLabel = selectedPlanStatus.label
    let statusCls = 'plan-detail-card__status plan-detail-card__status--draft'
    if (selectedPlanStatus.kind === 'written') {
      statusCls = 'plan-detail-card__status plan-detail-card__status--written'
    } else if (selectedPlanStatus.kind === 'planned') {
      statusCls = 'plan-detail-card__status'
    }
    const chapterTitle = getChapterTitle?.(selectedChapterForPlan)
      || String(chDraft.章节名称 || '').trim()
      || ''
    const plotPreview = String(chDraft.本章剧情 || '').trim()
    return (
      <PlanCollapsiblePanel
        key="chapter"
        level="chapter"
        title={`第 ${selectedChapterForPlan} 章`}
        meta={chapterTitle}
        collapsed={!chapterPanelOpen}
        onToggle={() => setChapterPanelOpen((v) => !v)}
        summary={plotPreview || '（未填写本章剧情）'}
        badge={<span className={statusCls}>{statusLabel}</span>}
        headerActions={(
          <PlanPanelHeaderActions
            onAiFill={() => triggerAgentFill('chapter')}
            onDraw={() => openDrawModal('chapter')}
            drawActive={drawModal === 'chapter'}
            onManualFill={() => toggleManualMode('chapter')}
            manualActive={showEditor}
            manualSaving={saving}
            aiDisabled={mutationBusy}
            drawDisabled={mutationBusy}
            manualDisabled={mutationBusy && !saving}
          />
        )}
      >
        {!showEditor && (
          <ChapterPlanPreview
            draft={chDraft}
            chapterNum={selectedChapterForPlan}
            chapterTitle={chapterTitle}
            showEmptyFields
            embedded
          />
        )}

        {showEditor && (
          <PlanScopeZone title="手动填写">
            <PlanFieldEditor
              fields={CHAPTER_FIELDS}
              data={chDraft}
              onChange={(k, v) => {
                chDirtyRef.current = true
                setChDraft((p) => ({ ...p, [k]: v }))
              }}
            />
          </PlanScopeZone>
        )}
      </PlanCollapsiblePanel>
    )
  }

  const renderPlanStack = (panels) => (
    <div className="plan-scope-stack">
      {panels}
      {(msg || err) && (
        <div className="plan-scope-feedback" aria-live="polite" aria-atomic="true">
          {msg && <p className="plot-panel__msg" role="status">{msg}</p>}
          {err && <p className="plot-panel__err" role="alert">{err}</p>}
        </div>
      )}
    </div>
  )

  // ===== 渲染主体 =====
  let centerBody
  let titleMeta = null

  if (!navVolKey) {
    centerBody = (
      <div className="plan-detail-empty">
        ← 从左侧选择卷 / 块 / 章节，开始规划
      </div>
    )
  } else if (selectedChapterForPlan != null && navBlockIndex != null) {
    titleMeta = `${navVolKey} · 块 ${navBlockIndex + 1} · 第 ${selectedChapterForPlan} 章`
    centerBody = renderPlanStack([
      renderVolPanel(),
      renderBlockPanel(),
      renderChapterPanel(),
    ])
  } else if (navBlockIndex != null) {
    titleMeta = `${navVolKey} · 块 ${navBlockIndex + 1}`
    centerBody = renderPlanStack([
      renderVolPanel(),
      renderBlockPanel(),
    ])
  } else {
    titleMeta = navVolKey
    centerBody = renderPlanStack([renderVolPanel()])
  }

  return (
    <>
    <NovelWorkbenchShell
      left={(
        <NovelStructureNav
          scope="plan"
          providedNavTree={navTree}
          outlineVolumes={outlineVolumes}
          volumeOutlines={volumeOutlines}
          blockOutlines={blockOutlines}
          writtenChapters={writtenChapterNumbers}
          latestChapter={latestChapterNumber}
          selectedVolKey={navVolKey}
          selectedBlockIndex={navBlockIndex}
          selectedChapter={selectedChapterForPlan}
          getChapterTitle={getChapterTitle}
          onSelectVolume={(k) => void navigateAfterSaving(k, null, null)}
          onSelectBlock={(k, i) => void navigateAfterSaving(k, i, null)}
          onSelectChapter={(k, i, ch) => void navigateAfterSaving(k, i, ch)}
          canDeleteVolume={canDeleteVolume}
          onDeleteVolume={handleDeleteVolume}
          canDeleteBlock={canDeleteBlock}
          onDeleteBlock={handleDeleteBlock}
          canDeleteChapterPlan={canDeleteChapterPlan}
          onDeleteChapterPlan={handleDeleteChapterPlan}
        />
      )}
      center={(
        <div className="workbench-center-card">
          <div className="workbench-center-head">
            <h3 className="workbench-center-title">
              故事规划
              {titleMeta && <span className="workbench-center-title-meta">{titleMeta}</span>}
            </h3>
          </div>
          <div className="workbench-plan-center">
            {centerBody}
          </div>
        </div>
      )}
      right={(
        <ScopedAgentChat
          novelName={novelName}
          scope="plan"
          title="规划 Agent"
          subtitle={
            selectedChapterForPlan
              ? `${navBlockIndex != null ? `块 ${navBlockIndex + 1} · ` : ''}第 ${selectedChapterForPlan} 章`
              : navBlockIndex != null
                ? `块 ${navBlockIndex + 1}`
                : navVolKey || '故事规划'
          }
          volKey={navVolKey}
          blockIndex={navBlockIndex}
          selectedChapter={selectedChapterForPlan}
          basePlanDraft={chDraft}
          onPlanUpdated={onPlanUpdated}
          onApplyPlanFields={applyPlanFieldsFromAgent}
          onOutlineUpdate={onOutlineUpdate}
          onVolumeOutlineUpdate={onVolumeOutlineUpdate}
          onVolumesRemoved={onVolumesRemoved}
          onBlockOutlineUpdate={() => onPlanUpdated?.()}
          agentMaps={agentMaps}
          agentPromptRequest={agentPromptRequest}
        />
      )}
    />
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
    <PlanDrawModal
      open={drawModal === 'vol'}
      title="卷级剧情抽卡"
      subtitle={volTitle ? `${volTitle} · 生成 3 个互异的卷故事方向` : undefined}
      onClose={closeDrawModal}
    >
      <PlanScopeDrawSection
        scope="vol"
        novelName={novelName}
        volKey={navVolKey}
        blockIndex={0}
        anchorChapter={volAnchorChapter}
        volFields={[...VOL_STORY_FIELDS, ...VOL_SETTING_FIELDS, ...VOL_EXTRA_FIELDS]}
        blockFields={BLOCK_FIELDS}
        onApplyDraft={(draft, title) => applyScopeDrawDraft('vol', draft, title)}
        onCancel={closeDrawModal}
      />
    </PlanDrawModal>
    <PlanDrawModal
      open={drawModal === 'block'}
      title="块级剧情抽卡"
      subtitle={currentBlock?.块标题 || currentBlock?.对应章节 || undefined}
      onClose={closeDrawModal}
    >
      <PlanScopeDrawSection
        scope="block"
        novelName={novelName}
        volKey={navVolKey}
        blockIndex={navBlockIndex}
        anchorChapter={blockChapters[0] ?? volAnchorChapter}
        blockFields={BLOCK_FIELDS}
        volFields={[...VOL_STORY_FIELDS, ...VOL_SETTING_FIELDS, ...VOL_EXTRA_FIELDS]}
        onApplyDraft={(draft, title) => applyScopeDrawDraft('block', draft, title)}
        onCancel={closeDrawModal}
      />
    </PlanDrawModal>
    <PlanDrawModal
      open={drawModal === 'chapter' && selectedChapterForPlan != null}
      title={`第 ${selectedChapterForPlan} 章 · 剧情抽卡`}
      subtitle={getChapterTitle?.(selectedChapterForPlan) || undefined}
      onClose={closeDrawModal}
    >
      <PlanChapterDrawSection
        novelName={novelName}
        volKey={navVolKey}
        blockIndex={navBlockIndex}
        chapterNum={selectedChapterForPlan}
        baseDraft={chDraft}
        onSaved={(draft) => {
          setChDraft(draft)
          closeDrawModal()
          onPlanUpdated?.()
          setMsg('抽卡方案已保存到本章规划')
        }}
        onCancel={closeDrawModal}
      />
    </PlanDrawModal>
    </>
  )
}
