import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { snippetInnerNodeToInspectorNode } from './WorkflowSnippetEmbeddedCanvas'
import WorkflowEditor from './WorkflowEditor'
import WorkflowNodeLibrary from './WorkflowNodeLibrary'
import WorkflowNodeInspector from './WorkflowNodeInspector'
import WorkflowCanvasToolbar from './WorkflowCanvasToolbar'
import WorkflowAlternateViews from './WorkflowAlternateViews'
import WorkflowDock from './WorkflowDock'
import WorkflowTestRunPanel from './WorkflowTestRunPanel'
import { WorkflowRunHistoryModal } from './WorkflowRunHistory'
import WorkflowShortcutsModal from './WorkflowShortcutsModal'
import { useWorkflowPanels } from './useWorkflowPanels'
import { useWorkflowRun } from './useWorkflowRun'
import { recordWorkflowRun } from './workflowActivityStore'
import {
  NODE_TYPES,
  isSnippetChildFlowNode,
  isSnippetGroupFlowNode,
  makeSnippetChildFlowId,
  makeSnippetGroupFlowId,
} from './nodeRegistry'
import { autoLayoutWorkflow, autoLayoutSelectedNodes } from './workflowUtils'
import {
  summarizeEdgeStyles,
  summarizeEdgeAnimate,
  summarizeEdgeColors,
  summarizeEdgeWidth,
  summarizeEdgeDash,
  summarizeEdgeOpacity,
  summarizeEdgeRadius,
  summarizeEdgeArrow,
  summarizeEdgeAnimSpeed,
  summarizeEdgeLabel,
  patchSelectedEdges,
} from './canvasSelection'
import { COPY } from './workflowCopy'
import { validateWorkflowDraft } from './workflowValidator'
import { getRelatedHighlightIds } from './workflowGraphAnalysis'
import { isSnippetEditWorkflow } from './workflowSnippetUtils'
import { cancelGeneration, getWorkflowTemplate } from '../../api'
import {
  rewriteInputReference,
  sanitizeInputKey,
  uniqueInputKeyForTarget,
} from './workflowInputBindings'
import { buildPromptConfigPatch, readPromptSections } from './workflowAssetConfig'

function toFlowNode(workflowNode) {
  if (!workflowNode) return null
  const meta = NODE_TYPES[workflowNode.type] || {}
  return {
    id: workflowNode.id,
    data: {
      nodeType: workflowNode.type,
      label: workflowNode.data?.label || meta.label,
      config: workflowNode.config || {},
      ...(workflowNode.type === 'snippet' && workflowNode.snippet
        ? { snippet: workflowNode.snippet }
        : {}),
    },
  }
}

function buildLibraryPreviewNode(item) {
  const nodeType = item.nodeType || item.id
  const meta = NODE_TYPES[nodeType] || {}
  const config = { ...(meta.defaultConfig || {}), ...(item.asset?.config || {}) }
  return {
    id: `__library_preview__:${item.id}`,
    data: {
      nodeType,
      label: item.label || meta.label,
      config,
    },
  }
}

function resolveSnippetSelection(node, workflow) {
  if (!node) return null
  if (isSnippetGroupFlowNode(node)) {
    const parentId = node.data?._snippetParentId
    const parent = workflow?.nodes?.find((item) => item.id === parentId)
    return parent ? { parent, parentId, innerId: '' } : null
  }
  if (isSnippetChildFlowNode(node)) {
    const parentId = node.data?._snippetParentId
    const innerId = node.data?._snippetInnerId
    const parent = workflow?.nodes?.find((item) => item.id === parentId)
    return parent ? { parent, parentId, innerId } : null
  }
  return null
}

function patchSnippetInputBinding(snippet, edgeId, targetNodeId, patch) {
  const source = snippet && typeof snippet === 'object' ? snippet : {}
  const edges = Array.isArray(source.edges) ? source.edges : []
  const currentEdge = edges.find((edge) => edge.id === edgeId)
  if (!currentEdge || !patch || typeof patch !== 'object') return source

  const oldKey = sanitizeInputKey(currentEdge.data?.inputKey || 'input')
  const safePatch = patch.inputKey !== undefined
    ? {
      ...patch,
      inputKey: uniqueInputKeyForTarget(
        { edges },
        targetNodeId || currentEdge.target,
        sanitizeInputKey(patch.inputKey, oldKey),
        currentEdge.id,
      ),
    }
    : patch
  const nextEdges = patchSelectedEdges(edges, [edgeId], safePatch)
  let nextNodes = Array.isArray(source.nodes) ? source.nodes : []

  if (safePatch.inputKey !== undefined) {
    const nextKey = sanitizeInputKey(safePatch.inputKey, oldKey)
    if (nextKey !== oldKey) {
      const targetId = targetNodeId || currentEdge.target
      nextNodes = nextNodes.map((node) => {
        if (node.id !== targetId) return node
        const config = node.config || {}
        const sections = readPromptSections(config)
        const replaced = Object.fromEntries(
          Object.entries(sections).map(([key, value]) => [
            key,
            rewriteInputReference(value, oldKey, nextKey),
          ]),
        )
        return {
          ...node,
          config: { ...config, ...buildPromptConfigPatch(replaced) },
        }
      })
    }
  }

  return { ...source, nodes: nextNodes, edges: nextEdges }
}

export default function WorkflowWorkbench({
  workflow,
  canvasSessionKey = 0,
  loading = false,
  readOnly = false,
  contentLocked = false,
  validation,
  saving = false,
  savedAt = '',
  isDirty = false,
  savePulse = false,
  canDelete = false,
  needsSaveAs = false,
  onNotify,
  onChange,
  onNameChange,
  onSave,
  onSaveAs,
  onDuplicate,
  onDelete,
  onGoMyWorkflows,
  onGoTemplates,
  onCreateBlank,
  onOpenWorkflow,
  onOpenSnippet,
}) {
  const [selectedNode, setSelectedNode] = useState(null)
  const [selectedEdges, setSelectedEdges] = useState([])
  const [selectionCount, setSelectionCount] = useState(0)
  const [edgeCount, setEdgeCount] = useState(0)
  const [libraryPreview, setLibraryPreview] = useState(null)
  const [librarySnippetPreview, setLibrarySnippetPreview] = useState(null)
  const [libraryWorkflowPreview, setLibraryWorkflowPreview] = useState(null)
  const [canvasSelectionClearKey, setCanvasSelectionClearKey] = useState(0)
  const [nodeQuery, setNodeQuery] = useState('')
  const [showLibrary, setShowLibrary] = useState(true)
  const [showInspector, setShowInspector] = useState(true)
  const [canvasView, setCanvasView] = useState('canvas')
  const [testRunOpen, setTestRunOpen] = useState(false)
  const [runHistoryOpen, setRunHistoryOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [dockTab, setDockTab] = useState('run')
  const [layoutPreset, setLayoutPreset] = useState('tree')
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const [flowHighlight, setFlowHighlight] = useState({ nodeIds: [], edgeIds: [], until: 0 })
  const [snippetInnerFocus, setSnippetInnerFocus] = useState(null)
  const [snippetCanvasActive, setSnippetCanvasActive] = useState(false)
  const patchRef = useRef(null)
  const commandRuntimeRef = useRef(null)
  const handleHistoryChange = useCallback(({ canUndo: undo, canRedo: redo }) => {
    setCanUndo(!!undo)
    setCanRedo(!!redo)
  }, [])

  const handleUndo = useCallback(() => {
    commandRuntimeRef.current?.undo?.()
    handleHistoryChange({
      canUndo: commandRuntimeRef.current?.canUndo?.() ?? false,
      canRedo: commandRuntimeRef.current?.canRedo?.() ?? false,
    })
  }, [handleHistoryChange])

  const handleRedo = useCallback(() => {
    commandRuntimeRef.current?.redo?.()
    handleHistoryChange({
      canUndo: commandRuntimeRef.current?.canUndo?.() ?? false,
      canRedo: commandRuntimeRef.current?.canRedo?.() ?? false,
    })
  }, [handleHistoryChange])

  const notify = useCallback((text) => {
    if (text) onNotify?.(text)
  }, [onNotify])

  const reportCommandResult = useCallback((type, result) => {
    if (!result) return
    if (result.ok) {
      const map = {
        copy: '已复制到剪贴板',
        paste: result.data?.nodeCount ? `已粘贴 ${result.data.nodeCount} 个节点` : '已粘贴节点',
        duplicate: '已原位复制节点',
        'delete-selection': '已删除选中项',
        'insert-subgraph': result.data?.nodeCount ? `已插入 ${result.data.nodeCount} 个节点` : '已插入节点',
      }
      if (map[type]) notify(map[type])
      return
    }
    if (result.error?.message) notify(result.error.message)
  }, [notify])

  const run = useWorkflowRun()
  const runStartRef = useRef(0)
  const prevRunningRef = useRef(false)
  const activeRunNovelRef = useRef({ novelName: '', runKind: 'test' })
  const [isCompact, setIsCompact] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 960px)').matches,
  )

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 960px)')
    const onMqChange = () => setIsCompact(mq.matches)
    mq.addEventListener('change', onMqChange)
    return () => mq.removeEventListener('change', onMqChange)
  }, [])

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault()
        if (needsSaveAs) onSaveAs?.()
        else onSave?.()
      }
      const isShortcutsKey = e.key === '?'
        || (e.key === '/' && e.shiftKey)
        || (e.code === 'Slash' && e.shiftKey)
      if (isShortcutsKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = String(e.target?.tagName || '').toLowerCase()
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return
        e.preventDefault()
        e.stopPropagation()
        setShortcutsOpen(true)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [needsSaveAs, onSave, onSaveAs])

  useEffect(() => {
    if (run.running && !prevRunningRef.current) {
      runStartRef.current = Date.now()
    }
    if (!run.running && prevRunningRef.current && run.events.length) {
      const hasDone = run.events.some((e) => e.type === 'done')
      const hasError = !!run.errorNodeId || run.events.some((e) => e.type === 'error')
      const durationMs = Math.max(0, Date.now() - (runStartRef.current || Date.now()))
      recordWorkflowRun({
        workflowId: workflow?.id,
        workflowName: workflow?.name,
        status: hasError && !hasDone ? 'error' : 'done',
        durationMs,
      })
      if (hasError && !hasDone) {
        const errorWfNode = workflow?.nodes?.find((n) => n.id === run.errorNodeId)
        const typeMeta = NODE_TYPES[errorWfNode?.type || '']
        const nodeLabel = errorWfNode?.data?.label || typeMeta?.label || run.errorNodeId || '未知节点'
        const summary = run.lastErrorMessage
          || [...run.events].reverse().find((e) => e.type === 'error')?.message
          || ''
        notify(`✗ 试运行失败：${nodeLabel}${summary ? `，${summary}` : ''}。请查看运行日志`)
        setDockTab('run')
      } else if (hasDone) {
        const sec = durationMs < 1000
          ? `${Math.round(durationMs)}ms`
          : durationMs < 60000
            ? `${(durationMs / 1000).toFixed(1)}s`
            : `${Math.floor(durationMs / 60000)}m ${Math.round((durationMs % 60000) / 1000)}s`
        notify(`试运行完成 · 耗时 ${sec}`)
      }
    }
    prevRunningRef.current = run.running
    if (run.running) return
    if (run.events.some((e) => e.type === 'done')) {
      setDockTab('run')
    } else if (run.errorNodeId) {
      setDockTab('run')
    }
  }, [run.running, run.events, run.errorNodeId, run.lastErrorMessage, workflow?.id, workflow?.name, workflow?.nodes, notify])

  const panels = useWorkflowPanels({ disabled: isCompact })

  const handleSelectionChange = useCallback((payload, meta = {}) => {
    const source = meta?.source || 'select'
    const nodeList = payload?.nodes || (Array.isArray(payload) ? payload : [])
    const edgeList = payload?.edges || []
    const nodeCnt = payload?.nodeCount ?? nodeList.length
    const edgeCnt = payload?.edgeCount ?? edgeList.length
    const mode = payload?.mode || 'none'

    setSelectionCount(nodeCnt)
    setEdgeCount(edgeCnt)
    setSelectedEdges(edgeList)

    const snippetSelection = nodeCnt === 1 ? resolveSnippetSelection(nodeList[0], workflow) : null
    if (snippetSelection) {
      setLibraryPreview(null)
      setLibrarySnippetPreview(null)
      setLibraryWorkflowPreview(null)
      setSelectedNode(toFlowNode(snippetSelection.parent))
      setSnippetInnerFocus(
        snippetSelection.innerId
          ? { parentId: snippetSelection.parentId, innerId: snippetSelection.innerId }
          : null,
      )
      if (window.innerWidth < 960) setShowInspector(true)
      return
    }

    if (source === 'click' && nodeCnt === 1) {
      setLibraryPreview(null)
      setLibrarySnippetPreview(null)
      setLibraryWorkflowPreview(null)
      setSnippetInnerFocus(null)
      setSelectedNode(nodeList[0])
      if (window.innerWidth < 960) setShowInspector(true)
      return
    }

    if (source === 'patch' && nodeCnt === 1) {
      setSelectedNode(nodeList[0])
      return
    }

    if (source === 'edge-click') {
      setLibraryPreview(null)
      setLibrarySnippetPreview(null)
      setLibraryWorkflowPreview(null)
      setSnippetInnerFocus(null)
      setSelectedNode(null)
      setShowInspector(true)
      return
    }

    if (source === 'pane' || mode === 'none') {
      setSelectedNode(null)
      setSnippetInnerFocus(null)
      setLibrarySnippetPreview(null)
      setLibraryWorkflowPreview(null)
      setSelectionCount(0)
      setEdgeCount(0)
      setSelectedEdges([])
      return
    }

    // 框选 / Ctrl 多选：更新计数；含连线时打开右侧连线面板
    setSelectedNode(null)
    if (edgeCnt > 0 || nodeCnt > 1 || mode === 'mixed') {
      setShowInspector(true)
    }
  }, [workflow])

  const handleLibraryItemSelect = useCallback((item) => {
    if (!item) return
    if (item.isWorkflow && item.template) {
      const tid = item.template.id
      setLibrarySnippetPreview(null)
      setLibraryWorkflowPreview({
        id: tid,
        name: item.template.name || tid,
        description: item.template.description || '',
        nodes: [],
        edges: [],
        isOfficial: !!item.isOfficial,
        loading: true,
      })
      setLibraryPreview(null)
      setSelectedNode(null)
      setSelectionCount(0)
      setEdgeCount(0)
      setSelectedEdges([])
      setCanvasSelectionClearKey((k) => k + 1)
      setShowInspector(true)
      getWorkflowTemplate(tid)
        .then((res) => {
          const t = res?.data
          if (!t) return
          setLibraryWorkflowPreview({
            id: tid,
            name: t.name || item.template.name || tid,
            description: t.description || item.template.description || '',
            nodes: t.nodes || [],
            edges: t.edges || [],
            isOfficial: !!item.isOfficial,
          })
        })
        .catch(() => {
          setLibraryWorkflowPreview((prev) => (
            prev?.id === tid ? { ...prev, loading: false, error: true } : prev
          ))
        })
      return
    }
    if (item.isSnippet && item.snippet) {
      setLibraryWorkflowPreview(null)
      setLibrarySnippetPreview(item.snippet)
      setLibraryPreview(null)
    } else {
      setLibrarySnippetPreview(null)
      setLibraryWorkflowPreview(null)
      setLibraryPreview(buildLibraryPreviewNode(item))
    }
    setSelectedNode(null)
    setSelectionCount(0)
    setEdgeCount(0)
    setSelectedEdges([])
    setCanvasSelectionClearKey((k) => k + 1)
    setShowInspector(true)
  }, [])

  const handleSelectById = useCallback((nodeId) => {
    const wn = workflow?.nodes?.find((n) => n.id === nodeId)
    if (!wn) return
    setLibraryPreview(null)
    setLibrarySnippetPreview(null)
    setLibraryWorkflowPreview(null)
    setSelectedNode(toFlowNode(wn))
    setSelectionCount(1)
    setEdgeCount(0)
    setSelectedEdges([])
    setShowInspector(true)
    setCanvasView('canvas')
    commandRuntimeRef.current?.execute?.('focus-node', {
      nodeId: wn.type === 'snippet' ? makeSnippetGroupFlowId(nodeId) : nodeId,
    })
  }, [workflow?.nodes])

  const handleFocusNode = useCallback((nodeId, edgeId) => {
    if (!nodeId) return
    if (nodeId.startsWith('__snippet_group__:') || nodeId.startsWith('__snippet_child__:')) {
      const flowNode = {
        id: nodeId,
        data: nodeId.startsWith('__snippet_group__:')
          ? { _snippetGroup: true, _snippetParentId: nodeId.slice('__snippet_group__:'.length) }
          : (() => {
            const trimmed = nodeId.slice('__snippet_child__:'.length)
            const sep = trimmed.indexOf(':')
            return sep > 0
              ? {
                _snippetParentId: trimmed.slice(0, sep),
                _snippetInnerId: trimmed.slice(sep + 1),
              }
              : {}
          })(),
      }
      const snippetSelection = resolveSnippetSelection(flowNode, workflow)
      if (snippetSelection) {
        setLibraryPreview(null)
        setLibrarySnippetPreview(null)
        setLibraryWorkflowPreview(null)
        setSelectedNode(toFlowNode(snippetSelection.parent))
        setSelectionCount(1)
        setSnippetInnerFocus(
          snippetSelection.innerId
            ? { parentId: snippetSelection.parentId, innerId: snippetSelection.innerId }
            : null,
        )
        setShowInspector(true)
        setCanvasView('canvas')
      }
      commandRuntimeRef.current?.execute?.('focus-node', { nodeId })
      return
    }
    const wn = workflow?.nodes?.find((n) => n.id === nodeId)
    if (wn) {
      setLibraryPreview(null)
      setLibrarySnippetPreview(null)
      setLibraryWorkflowPreview(null)
      setSelectedNode(toFlowNode(wn))
      setSelectionCount(1)
      setShowInspector(true)
      setCanvasView('canvas')
    }
    commandRuntimeRef.current?.execute?.('focus-node', { nodeId })
    const hl = getRelatedHighlightIds(workflow, nodeId)
    const edgeIds = edgeId ? [...new Set([...hl.edgeIds, edgeId])] : hl.edgeIds
    setFlowHighlight({ nodeIds: hl.nodeIds, edgeIds, until: Date.now() + 2500 })
  }, [workflow])

  const flowHighlightNodeKey = flowHighlight.nodeIds.join(',')
  const flowHighlightEdgeKey = flowHighlight.edgeIds.join(',')
  useEffect(() => {
    if (!flowHighlight.until) return undefined
    const delay = Math.max(0, flowHighlight.until - Date.now())
    const timer = window.setTimeout(() => {
      setFlowHighlight({ nodeIds: [], edgeIds: [], until: 0 })
    }, delay)
    return () => window.clearTimeout(timer)
  }, [flowHighlight.until, flowHighlightNodeKey, flowHighlightEdgeKey])

  const applyConfigPatch = useCallback((nodeId, bundle) => {
    if (readOnly || !nodeId || !bundle || typeof bundle !== 'object') return
    if (snippetInnerFocus?.innerId === nodeId) {
      setSelectedNode((prev) => {
        if (!prev || prev.id !== snippetInnerFocus.parentId) return prev
        return {
          ...prev,
          data: {
            ...(prev.data || {}),
            snippet: {
              ...(prev.data?.snippet || {}),
              nodes: (prev.data?.snippet?.nodes || []).map((n) => (
                n.id === snippetInnerFocus.innerId
                  ? { ...n, config: { ...(n.config || {}), ...bundle } }
                  : n
              )),
            },
          },
        }
      })
      patchRef.current?.(snippetInnerFocus.parentId, (data) => ({
        ...data,
        snippet: {
          ...(data.snippet || {}),
          nodes: (data.snippet?.nodes || []).map((n) => (
            n.id === snippetInnerFocus.innerId
              ? { ...n, config: { ...(n.config || {}), ...bundle } }
              : n
          )),
        },
      }))
      return
    }
    setSelectedNode((prev) => {
      if (!prev || prev.id !== nodeId) return prev
      return {
        ...prev,
        data: {
          ...(prev.data || {}),
          config: { ...(prev.data?.config || {}), ...bundle },
        },
      }
    })
    patchRef.current?.(nodeId, (data) => ({
      ...data,
      config: { ...(data.config || {}), ...bundle },
    }))
  }, [readOnly, snippetInnerFocus])

  const handlePatchConfig = useCallback((nodeId, key, value) => {
    applyConfigPatch(nodeId, { [key]: value })
  }, [applyConfigPatch])

  const handlePatchLabel = useCallback((nodeId, label) => {
    if (readOnly) return
    if (snippetInnerFocus?.innerId === nodeId) {
      setSelectedNode((prev) => {
        if (!prev || prev.id !== snippetInnerFocus.parentId) return prev
        return {
          ...prev,
          data: {
            ...(prev.data || {}),
            snippet: {
              ...(prev.data?.snippet || {}),
              nodes: (prev.data?.snippet?.nodes || []).map((n) => (
                n.id === snippetInnerFocus.innerId
                  ? { ...n, data: { ...(n.data || {}), label } }
                  : n
              )),
            },
          },
        }
      })
      patchRef.current?.(snippetInnerFocus.parentId, (data) => ({
        ...data,
        snippet: {
          ...(data.snippet || {}),
          nodes: (data.snippet?.nodes || []).map((n) => (
            n.id === snippetInnerFocus.innerId
              ? { ...n, data: { ...(n.data || {}), label } }
              : n
          )),
        },
      }))
      return
    }
    setSelectedNode((prev) => {
      if (!prev || prev.id !== nodeId) return prev
      return { ...prev, data: { ...(prev.data || {}), label } }
    })
    patchRef.current?.(nodeId, { label })
  }, [readOnly, snippetInnerFocus])

  const handleSnippetChange = useCallback((parentId, snippet) => {
    if (readOnly || contentLocked || !parentId) return
    patchRef.current?.(parentId, (data) => ({
      ...data,
      snippet: JSON.parse(JSON.stringify(snippet)),
    }))
  }, [readOnly, contentLocked])

  const handleSnippetInnerNodeSelect = useCallback((parentId, innerNodeId) => {
    if (!parentId) return
    if (!innerNodeId) {
      setSnippetInnerFocus(null)
      return
    }
    setSnippetInnerFocus({ parentId, innerId: innerNodeId })
    setShowInspector(true)
    if (selectedNode?.id !== parentId) {
      const wfNode = workflow?.nodes?.find((n) => n.id === parentId)
      if (wfNode) setSelectedNode(toFlowNode(wfNode))
    }
  }, [selectedNode?.id, workflow?.nodes])

  const handleSnippetCanvasActiveChange = useCallback((active) => {
    setSnippetCanvasActive(!!active)
  }, [])

  const onDragStart = (event, nodeType, asset) => {
    if (contentLocked || readOnly) {
      event.preventDefault()
      return
    }
    if (typeof nodeType !== 'string') return
    event.dataTransfer.setData('application/workflow-node', nodeType)
    event.dataTransfer.setData('application/reactflow', nodeType)
    if (asset) {
      event.dataTransfer.setData('application/workflow-asset', JSON.stringify({
        name: asset.name,
        rootGroup: asset.rootGroup,
        config: asset.config,
      }))
    }
    event.dataTransfer.effectAllowed = 'move'
  }

  const handleAutoLayout = (preset = layoutPreset) => {
    if (!workflow || readOnly) return
    const presetLabel = preset === 'tree' ? '树形' : preset === 'linear' ? '线性' : '紧凑'
    if (selectionCount >= 2) {
      const result = commandRuntimeRef.current?.execute?.('auto-layout-selection', preset || layoutPreset)
      if (result?.ok) {
        notify(`已按「${presetLabel}」重排 ${selectionCount} 个选中节点`)
        return
      }
    }
    const next = autoLayoutWorkflow(workflow, preset)
    const v = validateWorkflowDraft(next)
    onChange?.(next, v)
    notify(`已按「${presetLabel}」布局重排节点`)
  }

  const handleAutoLayoutSelection = useCallback((nodeIds, preset = layoutPreset) => {
    if (!workflow || readOnly || !nodeIds?.length) return
    const next = autoLayoutSelectedNodes(workflow, nodeIds, preset)
    const v = validateWorkflowDraft(next)
    onChange?.(next, v)
    notify(`已重排 ${nodeIds.length} 个选中节点`)
  }, [layoutPreset, notify, onChange, readOnly, workflow])

  const handlePatchEdges = useCallback((patch) => {
    if (!patch || !selectedEdges.length) return
    const edgeIds = selectedEdges.map((edge) => edge.id)
    const result = commandRuntimeRef.current?.patchEdges?.(edgeIds, patch)
    if (result?.ok === false) {
      notify(result.error?.message || '连线样式更新失败')
      return
    }
    // 同步刷新右侧面板选中态摘要（画布边数据已变，但选区快照不会自动重发）
    setSelectedEdges((prev) => {
      if (!prev.length) return prev
      return patchSelectedEdges(prev, edgeIds, patch)
    })
  }, [notify, selectedEdges])

  const handlePatchInputBinding = useCallback((binding, patch) => {
    if (readOnly || !binding?.edgeId || !patch || typeof patch !== 'object') return
    if (!binding.parentId) {
      const result = commandRuntimeRef.current?.patchEdges?.([binding.edgeId], patch)
      if (result?.ok === false) notify(result.error?.message || '局部输入映射更新失败')
      return
    }

    const updateParentData = (data) => ({
      ...data,
      snippet: patchSnippetInputBinding(
        data?.snippet,
        binding.edgeId,
        binding.targetNodeId,
        patch,
      ),
    })
    setSelectedNode((prev) => {
      if (!prev || prev.id !== binding.parentId) return prev
      return { ...prev, data: updateParentData(prev.data || {}) }
    })
    patchRef.current?.(binding.parentId, updateParentData)
  }, [notify, readOnly])

  const edgeStyleSummary = useMemo(
    () => summarizeEdgeStyles(selectedEdges),
    [selectedEdges],
  )
  const edgeAnimateSummary = useMemo(
    () => summarizeEdgeAnimate(selectedEdges),
    [selectedEdges],
  )
  const edgeColorSummary = useMemo(
    () => summarizeEdgeColors(selectedEdges),
    [selectedEdges],
  )
  const edgeWidthSummary = useMemo(
    () => summarizeEdgeWidth(selectedEdges),
    [selectedEdges],
  )
  const edgeDashSummary = useMemo(
    () => summarizeEdgeDash(selectedEdges),
    [selectedEdges],
  )
  const edgeOpacitySummary = useMemo(
    () => summarizeEdgeOpacity(selectedEdges),
    [selectedEdges],
  )
  const edgeRadiusSummary = useMemo(
    () => summarizeEdgeRadius(selectedEdges),
    [selectedEdges],
  )
  const edgeArrowSummary = useMemo(
    () => summarizeEdgeArrow(selectedEdges),
    [selectedEdges],
  )
  const edgeAnimSpeedSummary = useMemo(
    () => summarizeEdgeAnimSpeed(selectedEdges),
    [selectedEdges],
  )
  const edgeLabelSummary = useMemo(
    () => summarizeEdgeLabel(selectedEdges),
    [selectedEdges],
  )
  const handleLayoutPresetChange = (preset) => {
    setLayoutPreset(preset)
    handleAutoLayout(preset)
  }

  const handleTestRun = () => {
    if (needsSaveAs && !isDirty) {
      onSaveAs?.()
      return
    }
    setTestRunOpen(true)
    setDockTab('run')
  }

  const handleStopRun = async () => {
    // 先快照再请求取消，避免 SSE finally/onStop 清空上下文导致漏发 cancel
    const ctx = { ...(activeRunNovelRef.current || {}) }
    const novelName = String(ctx.novelName || '').trim()
    const runKind = ctx.runKind || 'test'
    if (novelName) {
      try {
        await cancelGeneration(novelName, { skipRollback: true, runKind })
      } catch (e) {
        notify(`停止请求失败：${e?.message || e}`)
      }
    }
    run.abortRef.current?.()
    run.stop()
    activeRunNovelRef.current = { novelName: '', runKind: 'test' }
  }

  const runDetail = useMemo(() => ({
    events: run.events,
    document_slots: [],
    final_output: run.outputText,
  }), [run.events, run.outputText])

  const nodeLogs = useMemo(() => {
    const nid = snippetInnerFocus?.innerId || selectedNode?.id
    if (!nid || libraryPreview) return []
    const innerIds = selectedNode?.data?.nodeType === 'snippet'
      ? (selectedNode.data?.snippet?.nodes || []).map((n) => n.id)
      : []
    const parentId = snippetInnerFocus?.parentId || selectedNode?.id
    return run.events.filter((e) => (
      e.workflow_node === nid
      || e.workflow_node === parentId
      || innerIds.includes(e.workflow_node)
    ))
  }, [run.events, selectedNode?.id, selectedNode?.data?.nodeType, selectedNode?.data?.snippet, libraryPreview, snippetInnerFocus])

  const inspectorNode = useMemo(() => {
    if (libraryPreview) return libraryPreview
    if (snippetInnerFocus?.innerId && selectedNode?.id === snippetInnerFocus.parentId) {
      const inner = (selectedNode.data?.snippet?.nodes || []).find((n) => n.id === snippetInnerFocus.innerId)
        || (workflow?.nodes || [])
          .find((n) => n.id === snippetInnerFocus.parentId)
          ?.snippet?.nodes?.find((n) => n.id === snippetInnerFocus.innerId)
      if (inner) return snippetInnerNodeToInspectorNode(selectedNode, inner)
    }
    return selectedNode
  }, [libraryPreview, selectedNode, snippetInnerFocus, workflow?.nodes])
  const inspectorPreviewMode = !!libraryPreview
  const activeSnippetLibraryPreview = librarySnippetPreview && !selectedNode ? librarySnippetPreview : null
  const activeWorkflowLibraryPreview = libraryWorkflowPreview && !selectedNode ? libraryWorkflowPreview : null
  const librarySelectedItemId = libraryPreview
    ? libraryPreview.id.replace('__library_preview__:', '')
    : (librarySnippetPreview?.id || libraryWorkflowPreview?.id || '')
  const selectedFlowNodeId = useMemo(() => {
    if (libraryPreview) return undefined
    if (snippetInnerFocus?.parentId && snippetInnerFocus?.innerId) {
      return makeSnippetChildFlowId(snippetInnerFocus.parentId, snippetInnerFocus.innerId)
    }
    if (selectedNode?.data?.nodeType === 'snippet') {
      return makeSnippetGroupFlowId(selectedNode.id)
    }
    return selectedNode?.id
  }, [libraryPreview, selectedNode?.data?.nodeType, selectedNode?.id, snippetInnerFocus])

  const centerColStyle = useMemo(() => {
    if (isCompact) {
      return { '--wf-dock-height': 'clamp(100px, 20vh, 140px)' }
    }
    const base = panels.centerGridStyle || {}
    const bottomPx = Math.max(120, Math.min(200, Math.round((panels.bottomRatio || 0.17) * 520)))
    return { ...base, '--wf-dock-height': `${bottomPx}px` }
  }, [isCompact, panels.centerGridStyle, panels.bottomRatio])

  const closeCompactPanels = useCallback(() => {
    setShowLibrary(false)
    setShowInspector(false)
  }, [])

  const toggleLibrary = useCallback(() => {
    setShowLibrary((open) => {
      const next = !open
      if (next && isCompact) setShowInspector(false)
      return next
    })
  }, [isCompact])

  const toggleInspector = useCallback(() => {
    setShowInspector((open) => {
      const next = !open
      if (next && isCompact) setShowLibrary(false)
      return next
    })
  }, [isCompact])

  const openShortcuts = useCallback(() => setShortcutsOpen(true), [])

  const compactPanelOpen = isCompact && (showLibrary || showInspector)

  if (loading && !workflow) {
    return (
      <div className="wf-workbench wf-workbench--loading">
        <div className="wf-skeleton wf-skeleton--canvas" />
      </div>
    )
  }

  if (!workflow) {
    return (
      <div className="wf-workbench wf-workbench--empty">
        <div className="wf-empty-state">
          <p>{COPY.notSelected}</p>
          <span>{COPY.notSelectedHint}</span>
          <div className="wf-empty-state-actions">
            {onGoMyWorkflows && (
              <button type="button" className="wf-btn-raised wf-btn-raised--sm" onClick={onGoMyWorkflows}>
                {COPY.workbenchEmptyOpen}
              </button>
            )}
            {onGoTemplates && (
              <button type="button" className="wf-btn-ghost wf-btn-ghost--sm" onClick={onGoTemplates}>
                {COPY.workbenchEmptyTemplates}
              </button>
            )}
            {onCreateBlank && (
              <button type="button" className="wf-btn-ghost wf-btn-ghost--sm" onClick={onCreateBlank}>
                {COPY.workbenchEmptyBlank}
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  const snippetEditMode = isSnippetEditWorkflow(workflow)

  const libraryPanel = showLibrary ? (
    <WorkflowNodeLibrary
      query={nodeQuery}
      onQueryChange={setNodeQuery}
      contentType={workflow?.content_type || workflow?.contentType || 'custom'}
      onDragStart={onDragStart}
      onItemSelect={handleLibraryItemSelect}
      selectedItemId={librarySelectedItemId}
      onOpenWorkflow={onOpenWorkflow}
      onOpenSnippet={onOpenSnippet}
    />
  ) : null

  const inspectorPanel = (
    <WorkflowNodeInspector
      className="is-open"
      workflow={workflow}
      selectedNode={inspectorNode}
      snippetLibraryPreview={activeSnippetLibraryPreview}
      workflowLibraryPreview={activeWorkflowLibraryPreview}
      previewMode={inspectorPreviewMode}
      selectionCount={selectionCount}
      edgeCount={edgeCount}
      edgeLineStyle={edgeStyleSummary.unified ? edgeStyleSummary.lineStyle : 'bezier'}
      edgeLineStyleMixed={!edgeStyleSummary.unified}
      edgeAnimated={edgeAnimateSummary.animated}
      edgeAnimateMixed={!edgeAnimateSummary.unified}
      edgeStrokeColor={edgeColorSummary.unified ? edgeColorSummary.strokeColor : ''}
      edgeColorMixed={!edgeColorSummary.unified}
      edgeStrokeWidth={edgeWidthSummary.unified ? edgeWidthSummary.strokeWidth : 0}
      edgeWidthMixed={!edgeWidthSummary.unified}
      edgeDashStyle={edgeDashSummary.unified ? edgeDashSummary.dashStyle : 'solid'}
      edgeDashMixed={!edgeDashSummary.unified}
      edgeStrokeOpacity={edgeOpacitySummary.unified ? edgeOpacitySummary.strokeOpacity : 0}
      edgeOpacityMixed={!edgeOpacitySummary.unified}
      edgeSmoothRadius={edgeRadiusSummary.unified ? edgeRadiusSummary.smoothStepRadius : 12}
      edgeRadiusMixed={!edgeRadiusSummary.unified}
      edgeShowArrow={edgeArrowSummary.showArrow}
      edgeArrowMixed={!edgeArrowSummary.unified}
      edgeAnimSpeed={edgeAnimSpeedSummary.unified ? edgeAnimSpeedSummary.animSpeed : 'normal'}
      edgeAnimSpeedMixed={!edgeAnimSpeedSummary.unified}
      edgeLabel={edgeLabelSummary.unified ? edgeLabelSummary.label : ''}
      edgeLabelMixed={!edgeLabelSummary.unified}
      onPatchEdges={handlePatchEdges}
      onPatchInputBinding={handlePatchInputBinding}
      readOnly={readOnly}
      runLogs={nodeLogs}
      runDetail={runDetail}
      onFocusNode={handleFocusNode}
      onPatchConfig={handlePatchConfig}
      onPatchConfigBundle={applyConfigPatch}
      onPatchLabel={handlePatchLabel}
      onOpenWorkflowInWorkbench={(id, name, options) => onOpenWorkflow?.(id, name, options)}
      onClose={() => setShowInspector(false)}
    />
  )

  return (
    <div
      ref={panels.rootRef}
      className={[
        'wf-workbench wf-workbench--resizable',
        isCompact ? 'is-compact' : '',
        compactPanelOpen ? 'is-panel-overlay-open' : '',
        run.running ? 'is-running' : '',
        !showLibrary ? 'is-library-hidden' : '',
        !showInspector ? 'is-inspector-hidden' : '',
      ].filter(Boolean).join(' ')}
      style={panels.buildMainGrid(showLibrary, showInspector)}
    >
      {compactPanelOpen && (
        <button
          type="button"
          className="wf-workbench-panel-backdrop"
          aria-label="关闭侧栏"
          onClick={closeCompactPanels}
        />
      )}
      {isCompact ? (
        showLibrary && (
          <aside className="wf-workbench-library is-open">
            {libraryPanel}
          </aside>
        )
      ) : (
        <aside
          className={`wf-workbench-library ${showLibrary ? 'is-open' : 'is-collapsed'}`}
          aria-hidden={!showLibrary}
        >
          {libraryPanel}
        </aside>
      )}

      {!isCompact && (
        <div
          className={`wf-split-resizer wf-split-resizer--col ${showLibrary ? '' : 'is-collapsed'}`}
          role="separator"
          aria-orientation="vertical"
          aria-hidden={!showLibrary}
          aria-label="调整节点库宽度"
          onMouseDown={showLibrary ? panels.onResizeLibrary : undefined}
        />
      )}

      <div className="wf-workbench-center-col" style={centerColStyle}>
        <div className="wf-workbench-center-top">
        {snippetEditMode && (
          <div className="wf-snippet-edit-banner" role="status">
            <strong>片段编辑模式</strong>
            <span>正在编辑流程片段「{workflow?.name}」。保存将写回创作组件库，不会创建新工作流。</span>
          </div>
        )}
        {contentLocked && !snippetEditMode && (
          <div className="wf-snippet-edit-banner wf-content-locked-banner" role="status">
            <strong>官方工作流 · 排版模式</strong>
            <span>可拖动节点调整布局，不可增删节点、修改连线或编辑配置。如需改内容请先复制到我的策略。</span>
          </div>
        )}
          <WorkflowCanvasToolbar
            workflow={workflow}
            readOnly={readOnly}
            contentLocked={contentLocked}
            saving={saving}
            savedAt={savedAt}
            isDirty={isDirty}
            savePulse={savePulse}
            validation={validation}
            needsSaveAs={needsSaveAs}
            running={run.running}
            onNameChange={onNameChange}
            onSave={onSave}
            onSaveAs={onSaveAs}
            onDuplicate={onDuplicate}
            onDelete={onDelete}
            canDelete={canDelete}
            onAutoLayout={handleAutoLayout}
            layoutPreset={layoutPreset}
            onLayoutPresetChange={handleLayoutPresetChange}
            onTestRun={handleTestRun}
            onStopRun={handleStopRun}
            onOpenRunHistory={() => setRunHistoryOpen(true)}
            onShowShortcuts={openShortcuts}
            activeNodeId={run.activeNodeId}
            doneNodeIds={run.doneNodeIds}
            runEvents={run.events}
            tokenCount={run.tokenCount}
            canvasView={canvasView}
            onCanvasViewChange={setCanvasView}
            showLibrary={showLibrary}
            showInspector={showInspector}
            onToggleLibrary={toggleLibrary}
            onToggleInspector={toggleInspector}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={handleUndo}
            onRedo={handleRedo}
          />

          <div className="wf-workbench-canvas-wrap">
            <div className="wf-workbench-canvas">
              {canvasView === 'canvas' ? (
                <WorkflowEditor
                  key={`${workflow?.id || 'wf-empty'}:${canvasSessionKey}`}
                  workflow={workflow}
                  canvasLoadKey={canvasSessionKey}
                  onChange={onChange}
                  layout="studio"
                  readOnly={readOnly}
                  contentLocked={contentLocked}
                  selectedNodeId={selectedFlowNodeId}
                  selectionClearKey={canvasSelectionClearKey}
                  activeNodeId={run.activeNodeId}
                  activeNodeIds={run.activeNodeIds}
                  doneNodeIds={run.doneNodeIds}
                  errorNodeId={run.errorNodeId}
                  nodeRunMap={run.nodeRunMap}
                  validationErrors={validation?.errors || []}
                  flowHighlightNodeIds={flowHighlight.nodeIds}
                  flowHighlightEdgeIds={flowHighlight.edgeIds}
                  onSelectionChange={handleSelectionChange}
                  onUpdateNodeData={(fn) => { patchRef.current = fn }}
                  onSnippetChange={handleSnippetChange}
                  onSnippetInnerNodeSelect={handleSnippetInnerNodeSelect}
                  onSnippetCanvasActiveChange={handleSnippetCanvasActiveChange}
                  snippetInnerFocus={snippetInnerFocus}
                  snippetCanvasActive={snippetCanvasActive}
                  onRegisterCanvasActions={(actions) => {
                    commandRuntimeRef.current = {
                      ...actions,
                      execute: (type, payload, opts) => {
                        const result = actions.execute?.(type, payload, opts)
                        reportCommandResult(type === 'delete' ? 'delete-selection' : type, result)
                        if (type === 'open-inspector' && result?.ok !== false) {
                          setShowInspector(true)
                        }
                        return result
                      },
                    }
                  }}
                  onHistoryChange={handleHistoryChange}
                  onAutoLayout={(preset) => handleAutoLayout(preset || layoutPreset)}
                  onAutoLayoutSelection={handleAutoLayoutSelection}
                  onShowShortcuts={openShortcuts}
                  layoutPreset={layoutPreset}
                  blockCanvasEsc={shortcutsOpen || testRunOpen || runHistoryOpen}
                />
              ) : (
                <WorkflowAlternateViews
                  workflow={workflow}
                  view={canvasView}
                  onSelectNode={handleSelectById}
                  activeNodeId={run.activeNodeId}
                  doneNodeIds={run.doneNodeIds}
                />
              )}
            </div>
          </div>
        </div>

        {!isCompact && (
          <div
            className="wf-split-resizer wf-split-resizer--row"
            role="separator"
            aria-orientation="horizontal"
            aria-label="调整底部面板高度"
            onMouseDown={panels.onResizeBottom}
          />
        )}

        <WorkflowDock
          workflow={workflow}
          validation={validation}
          runEvents={run.events}
          running={run.running}
          tab={dockTab}
          onTabChange={setDockTab}
          onSelectNode={handleSelectById}
          onFocusNode={handleFocusNode}
          onAddVariable={(name) => {
            const vars = [...(workflow.variables || [])]
            if (vars.some((v) => v.name === name)) return
            vars.push({ name, type: 'string', description: '自定义变量' })
            onChange?.({ ...workflow, variables: vars }, validation)
          }}
        />
      </div>

      {!isCompact && (
        <div
          className={`wf-split-resizer wf-split-resizer--col ${showInspector ? '' : 'is-collapsed'}`}
          role="separator"
          aria-orientation="vertical"
          aria-hidden={!showInspector}
          aria-label="调整配置面板宽度"
          onMouseDown={showInspector ? panels.onResizeInspector : undefined}
        />
      )}

      {isCompact ? (
        showInspector && inspectorPanel
      ) : showInspector ? (
        inspectorPanel
      ) : (
        <aside className="wf-inspector is-collapsed" aria-hidden="true" />
      )}

      <WorkflowTestRunPanel
        open={testRunOpen}
        onClose={() => setTestRunOpen(false)}
        workflow={workflow}
        onEvent={run.ingestEvent}
        onStart={run.start}
        onStop={() => {
          run.stop()
          activeRunNovelRef.current = { novelName: '', runKind: 'test' }
        }}
        onRunContext={(ctx) => {
          if (ctx?.novelName) {
            activeRunNovelRef.current = {
              novelName: ctx.novelName,
              runKind: 'test',
            }
          }
        }}
        onRunError={(text) => notify(`✗ ${text}`)}
        abortRef={run.abortRef}
      />

      <WorkflowRunHistoryModal
        open={runHistoryOpen}
        onClose={() => setRunHistoryOpen(false)}
        workflow={workflow}
        onSelectNode={handleSelectById}
        onNotify={notify}
      />

      <WorkflowShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  )
}
