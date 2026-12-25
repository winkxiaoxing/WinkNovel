import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Panel,
  useEdgesState,
  useNodesState,
  useReactFlow,
  ReactFlowProvider,
  SelectionMode,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import WorkflowNodeCard from './WorkflowNodeCard'
import WorkflowSnippetGroupNode from './WorkflowSnippetGroupNode'
import WorkflowEdge from './WorkflowEdge'
import WorkflowCanvasContextMenu from './WorkflowCanvasContextMenu'
import WorkflowCanvasSelectionBar from './WorkflowCanvasSelectionBar'
import WorkflowQuickInsertPopover from './WorkflowQuickInsertPopover'
import WorkflowNodeFloatingBar from './WorkflowNodeFloatingBar'
import WorkflowSnapGuides from './WorkflowSnapGuides'
import { computeSnap } from './canvasSnap'
import { recordNodeTypeUse, recordSnippetUse } from './workflowActivityStore'
import { getWorkflowSnippet } from './workflowSnippetsStore'
import { buildSnippetContentFromWorkflow, createSnippetFlowNode, createWorkflowTemplateFlowNode } from './workflowSnippetUtils'
import { getWorkflowTemplate } from '../../api'
import { insertTemplateAtAnchor } from './workflowUtils'
import WorkflowTemplateDropPopover from './WorkflowTemplateDropPopover'
import WorkflowSnippetSaveModal, { buildSnippetRecord } from './WorkflowSnippetSaveModal'
import {
  summarizeCanvasSelection,
  summarizeEdgeStyles,
  summarizeEdgeAnimate,
  selectOnlyNode,
  selectOnlyEdge,
} from './canvasSelection'
import {
  flowToWorkflow,
  listPaletteNodes,
  nodeMeta,
  normalizeExpandedSnippetFlowNodes,
  workflowToFlow,
  decorateSnippetFlowEdgeData,
  isSnippetChildFlowNode,
  NODE_CATEGORIES,
} from './nodeRegistry'
import { validateWorkflowConnection, validateWorkflowDraft } from './workflowValidator'
import { createCanvasCommandRuntime } from './workflowCommands'
import { workflowSnapshot } from './workflowUtils'
import { WorkflowCanvasEmptyGuide, WorkflowCanvasConnectBanner, WorkflowConnectHint, useConnectHint } from './WorkflowCanvasGuide'
import { REACT_FLOW_A11Y_LABELS } from './workflowCopy'
import './workflow.css'

const nodeTypes = { workflowNode: WorkflowNodeCard, snippetGroup: WorkflowSnippetGroupNode }
const edgeTypes = { workflowEdge: WorkflowEdge }

let nodeIdSeq = 1
function nextNodeId() {
  nodeIdSeq += 1
  return `n_${Date.now()}_${nodeIdSeq}`
}

function displayNodeLabel(node) {
  const nodeType = node?.data?.nodeType || node?.type || ''
  return node?.data?.label || nodeMeta(nodeType)?.label || nodeType || node?.id || '节点'
}

function applySnippetDimensionConfig(nodes, changes) {
  const dimDone = changes.filter((c) => c.type === 'dimensions' && c.dimensions && c.resizing === false)
  if (!dimDone.length) return nodes
  return nodes.map((n) => {
    const dc = dimDone.find((c) => c.id === n.id)
    if (!dc || n.data?.nodeType !== 'snippet') return n
    const width = Math.round(dc.dimensions?.width ?? n.width ?? 560)
    const height = Math.round(dc.dimensions?.height ?? n.height ?? 360)
    return {
      ...n,
      data: {
        ...n.data,
        config: {
          ...n.data.config,
          display_width: width,
          display_height: height,
        },
      },
    }
  })
}

function buildSnippetFrameSubgraph(flowSnippetNode) {
  if (!flowSnippetNode?.data || flowSnippetNode.data.nodeType !== 'snippet') {
    return { nodes: [], edges: [] }
  }
  const persistedSnippetNode = {
    id: flowSnippetNode.id,
    type: 'snippet',
    position: { ...(flowSnippetNode.position || { x: 0, y: 0 }) },
    config: JSON.parse(JSON.stringify(flowSnippetNode.data.config || {})),
    data: flowSnippetNode.data.label ? { label: flowSnippetNode.data.label } : undefined,
    snippet: JSON.parse(JSON.stringify(flowSnippetNode.data.snippet || { nodes: [], edges: [] })),
  }
  return workflowToFlow({ nodes: [persistedSnippetNode], edges: [] })
}

function WorkflowEditorInner({
  workflow,
  onChange,
  activeNodeId = '',
  activeNodeIds = [],
  doneNodeIds = [],
  errorNodeId = '',
  nodeRunMap = {},
  readOnly = false,
  contentLocked = false,
  variant = 'full',
  layout = 'default',
  onSelectionChange,
  onUpdateNodeData,
  selectedNodeId: externalSelectedId,
  selectionClearKey = 0,
  validationErrors = [],
  flowHighlightNodeIds = [],
  flowHighlightEdgeIds = [],
  onAutoLayout,
  onAutoLayoutSelection,
  onRegisterCanvasActions,
  onShowShortcuts,
  layoutPreset = 'tree',
  blockCanvasEsc = false,
  onHistoryChange,
  canvasLoadKey = 0,
  onSnippetChange,
  onSnippetInnerNodeSelect,
  onSnippetCanvasActiveChange,
  snippetInnerFocus = null,
  snippetCanvasActive = false,
  /** 只读查看态仍允许拖拽平移、滚轮缩放（写作运行画布等） */
  viewInteraction = false,
  className = '',
}) {
  const isStudio = layout === 'studio'
  const isPreviewOnly = variant === 'preview' || (readOnly && variant !== 'full' && !isStudio)
  const classTokens = useMemo(
    () => new Set(String(className || '').split(/\s+/).filter(Boolean)),
    [className],
  )
  const isWritingRunPreview = isPreviewOnly && classTokens.has('is-writing-run')
  // 模板结构预览：保留创作台连线样式/动画，不走运行画布的灰色实线预览态
  const isStructurePreview = isPreviewOnly && classTokens.has('is-structure-preview')
  const shouldApplyRunState = !isPreviewOnly || isWritingRunPreview
  // 写作运行面板也需要连线运行态：仅写 active/done 标记，驱动父→当前节点的流光
  const shouldApplyEdgeRunState = shouldApplyRunState
  const forceStaticPreviewEdges = (isPreviewOnly || viewInteraction) && !isStructurePreview
  const { screenToFlowPosition, fitView, zoomIn, zoomOut, setViewport, getViewport } = useReactFlow()
  const flowLoadKey = `${workflow?.id || 'wf'}:${canvasLoadKey}`
  const initial = useMemo(
    () => workflowToFlow(workflow || { nodes: [], edges: [] }),
    [workflow],
  )
  const initialEdges = useMemo(() => {
    // view/picker 首帧关掉 RF 内置 animated，并用实色 style 绘制。
    // 注意：不要把默认色写进 data.strokeColor，否则一旦误触发保存会污染用户连线样式。
    if (!forceStaticPreviewEdges) return initial.edges
    return initial.edges.map((e) => ({
      ...e,
      animated: false,
      style: {
        stroke: e.data?.strokeColor || '#64748b',
        strokeWidth: Number(e.data?.strokeWidth) > 0 ? Number(e.data.strokeWidth) : 2.4,
      },
      data: {
        ...(e.data || {}),
        suppressMotion: true,
        animated: false,
      },
    }))
  }, [initial.edges, forceStaticPreviewEdges])
  const [nodes, setNodes, onNodesChange] = useNodesState(initial.nodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges)
  const [selectedId, setSelectedId] = useState(null)
  const [validation, setValidation] = useState({ valid: true, errors: [] })
  const nodesRef = useRef(nodes)
  const edgesRef = useRef(edges)
  const onSelectionChangeRef = useRef(onSelectionChange)
  const lastFittedWorkflowIdRef = useRef('')
  const viewportFitDoneRef = useRef(false)
  const lastSyncedWorkflowIdRef = useRef('')
  const lastFlowLoadKeyRef = useRef(flowLoadKey)
  const lastAppliedParentSnapshotRef = useRef('')
  const clipboardRef = useRef(null)
  const [canPaste, setCanPaste] = useState(false)
  const [contextMenu, setContextMenu] = useState(null)
  const [snapGuides, setSnapGuides] = useState([])
  const [quickInsert, setQuickInsert] = useState(null)
  const [templateDrop, setTemplateDrop] = useState(null)
  const [snippetSaveOpen, setSnippetSaveOpen] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  const isDraggingRef = useRef(false)
  const pendingRunApplyRef = useRef(false)
  const [localFlowHighlight, setLocalFlowHighlight] = useState({ nodeIds: [], edgeIds: [] })
  const clickSelectRef = useRef(false)
  const contextMenuRef = useRef(null)
  const canvasWrapRef = useRef(null)
  const emitChangeRef = useRef(null)
  const layoutPresetRef = useRef(layoutPreset)
  const blockCanvasEscRef = useRef(blockCanvasEsc)
  const workflowMetaRef = useRef(workflow)
  const lastEmittedSnapshotRef = useRef('')
  const pendingEmitRef = useRef(false)
  const isRestoringRef = useRef(false)
  const isHydratingRef = useRef(true)
  const onHistoryChangeRef = useRef(onHistoryChange)
  const flowFocusTimerRef = useRef(null)
  onHistoryChangeRef.current = onHistoryChange

  const focusFlowNode = useCallback((nodeId, edgeId = '') => {
    if (!nodeId) return
    const target = nodesRef.current.find((n) => n.id === nodeId)
    if (!target) return
    setSelectedId(nodeId)
    setNodes((nds) => nds.map((n) => ({ ...n, selected: n.id === nodeId })))
    setEdges((eds) => eds.map((e) => ({ ...e, selected: edgeId ? e.id === edgeId : false })))
    setLocalFlowHighlight({
      nodeIds: [nodeId],
      edgeIds: edgeId ? [edgeId] : [],
    })
    fitView({ nodes: [{ id: nodeId }], padding: 1.6, duration: 420 })
    if (flowFocusTimerRef.current) window.clearTimeout(flowFocusTimerRef.current)
    flowFocusTimerRef.current = window.setTimeout(() => {
      setLocalFlowHighlight({ nodeIds: [], edgeIds: [] })
    }, 1800)
  }, [fitView, setEdges, setNodes])

  const notifyHistory = useCallback(() => {
    const rt = runtimeRef.current
    onHistoryChangeRef.current?.({
      canUndo: rt?.canUndo?.() ?? false,
      canRedo: rt?.canRedo?.() ?? false,
    })
  }, [])

  layoutPresetRef.current = layoutPreset
  blockCanvasEscRef.current = blockCanvasEsc
  workflowMetaRef.current = workflow
  contextMenuRef.current = contextMenu

  const {
    hint: connectHint,
    bannerDismissed,
    onConnectStart,
    onConnect: onConnectHintDone,
    dismissHint,
    dismissBanner,
  } = useConnectHint()

  const structureLocked = readOnly || contentLocked
  /** 写作运行 / 结构预览画布：结构只读，但允许本地拖拽节点位置（不回写工作流定义） */
  const allowWritingRunDrag = isWritingRunPreview || isStructurePreview
  const allowPreviewPan = isPreviewOnly && readOnly
  const allowViewPanZoom = viewInteraction || allowPreviewPan

  const readOnlyRef = useRef(structureLocked)
  readOnlyRef.current = structureLocked
  const configWritableRef = useRef(!readOnly)
  configWritableRef.current = !readOnly

  useEffect(() => {
    onSelectionChangeRef.current = onSelectionChange
  }, [onSelectionChange])

  useEffect(() => {
    nodesRef.current = nodes
  }, [nodes])

  useEffect(() => {
    edgesRef.current = edges
  }, [edges])

  const setRuntimeNodes = useCallback((next) => {
    if (typeof next === 'function') {
      setNodes((current) => {
        const resolved = next(current)
        nodesRef.current = resolved
        return resolved
      })
      return
    }
    nodesRef.current = next
    setNodes(next)
  }, [setNodes])

  const setRuntimeEdges = useCallback((next) => {
    if (typeof next === 'function') {
      setEdges((current) => {
        const resolved = next(current)
        edgesRef.current = resolved
        return resolved
      })
      return
    }
    edgesRef.current = next
    setEdges(next)
  }, [setEdges])

  const runtimeRef = useRef(null)
  if (!runtimeRef.current) {
    runtimeRef.current = createCanvasCommandRuntime({
      get readOnly() { return readOnlyRef.current },
      get canPatchNodeData() { return configWritableRef.current },
      getNodes: () => nodesRef.current,
      getEdges: () => edgesRef.current,
      setNodes: setRuntimeNodes,
      setEdges: setRuntimeEdges,
      emitChange: (...args) => emitChangeRef.current?.(...args),
      emitSelectionChange: (src) => emitSelectionChangeRef.current?.(src),
      setSelectedId,
      getContextMenu: () => contextMenuRef.current,
      clipboardRef,
      setCanPaste,
      nextNodeId,
      getPasteAnchor: () => screenToFlowPosition({
        x: contextMenuRef.current?.x ?? window.innerWidth / 2,
        y: contextMenuRef.current?.y ?? window.innerHeight / 2,
      }),
      fitView,
      zoomIn,
      zoomOut,
      setViewport,
      getViewport,
      get onAutoLayout() { return onAutoLayoutRef.current },
      get onAutoLayoutSelection() { return onAutoLayoutSelectionRef.current },
      get onShowShortcuts() { return onShowShortcutsRef.current },
      get layoutPreset() { return layoutPresetRef.current },
      get workflowMeta() { return workflowMetaRef.current },
      onSelectionChange: (...args) => onSelectionChangeRef.current?.(...args),
      isRestoring: () => isRestoringRef.current,
      beginRestore: () => { isRestoringRef.current = true },
      endRestore: () => { isRestoringRef.current = false },
    })
  }

  const onAutoLayoutRef = useRef(onAutoLayout)
  onAutoLayoutRef.current = onAutoLayout
  const onAutoLayoutSelectionRef = useRef(onAutoLayoutSelection)
  onAutoLayoutSelectionRef.current = onAutoLayoutSelection
  const onShowShortcutsRef = useRef(onShowShortcuts)
  onShowShortcutsRef.current = onShowShortcuts
  const emitSelectionChangeRef = useRef(null)

  const emitSelectionChange = useCallback((source = 'select') => {
    const sel = summarizeCanvasSelection(nodesRef.current, edgesRef.current)
    onSelectionChangeRef.current?.({
      nodes: sel.nodes,
      edges: sel.edges,
      nodeCount: sel.nodeCount,
      edgeCount: sel.edgeCount,
      mode: sel.mode,
    }, { source })
  }, [])

  emitSelectionChangeRef.current = emitSelectionChange

  const fitCanvasToNodes = useCallback(() => {
    const el = canvasWrapRef.current
    if (!el || el.clientHeight < 16 || el.clientWidth < 16) return false
    if (!nodesRef.current.length) return false
    try {
      fitView({ padding: 0.22, duration: 0, minZoom: 0.25, maxZoom: 1.5 })
      viewportFitDoneRef.current = true
      return true
    } catch {
      setViewport({ x: 0, y: 0, zoom: 0.85 })
      viewportFitDoneRef.current = true
      return true
    }
  }, [fitView, setViewport])

  const scheduleFitCanvasOnLoad = useCallback(() => {
    const attempt = () => fitCanvasToNodes()
    requestAnimationFrame(() => {
      if (!attempt()) {
        requestAnimationFrame(attempt)
        window.setTimeout(attempt, 120)
        window.setTimeout(attempt, 320)
      }
    })
  }, [fitCanvasToNodes])

  useLayoutEffect(() => {
    const wf = workflow || { nodes: [], edges: [] }
    const wid = wf.id || 'wf'
    const loadKeyChanged = flowLoadKey !== lastFlowLoadKeyRef.current
    const incoming = workflowSnapshot(wf)

    if (loadKeyChanged) {
      lastFlowLoadKeyRef.current = flowLoadKey
      lastSyncedWorkflowIdRef.current = ''
      lastAppliedParentSnapshotRef.current = ''
      pendingEmitRef.current = false
      isRestoringRef.current = false
      viewportFitDoneRef.current = false
    }

    const idChanged = wid !== lastSyncedWorkflowIdRef.current || loadKeyChanged

    if (!loadKeyChanged && !idChanged && pendingEmitRef.current) {
      if (incoming === lastEmittedSnapshotRef.current) {
        pendingEmitRef.current = false
        lastAppliedParentSnapshotRef.current = incoming
      }
      return
    }

    if (!loadKeyChanged && !idChanged && incoming === lastAppliedParentSnapshotRef.current) {
      return
    }

    const flow = workflowToFlow(wf)
    setNodes(flow.nodes)
    setEdges(
      forceStaticPreviewEdges
        ? flow.edges.map((e) => ({
          ...e,
          animated: false,
          style: {
            stroke: e.data?.strokeColor || '#64748b',
            strokeWidth: Number(e.data?.strokeWidth) > 0 ? Number(e.data.strokeWidth) : 2.4,
          },
          data: {
            ...(e.data || {}),
            suppressMotion: true,
            animated: false,
          },
        }))
        : flow.edges,
    )
    lastEmittedSnapshotRef.current = incoming
    lastAppliedParentSnapshotRef.current = incoming
    lastSyncedWorkflowIdRef.current = wid

    if (idChanged || loadKeyChanged) {
      runtimeRef.current?.clearHistory?.()
      lastFittedWorkflowIdRef.current = wid
      viewportFitDoneRef.current = false
      isHydratingRef.current = true
      if (flow.nodes.length > 0) {
        scheduleFitCanvasOnLoad()
      }
      window.setTimeout(() => {
        isHydratingRef.current = false
      }, 400)
    }
    notifyHistory()
  }, [workflow, flowLoadKey, setNodes, setEdges, scheduleFitCanvasOnLoad, notifyHistory, forceStaticPreviewEdges])

  useEffect(() => {
    const el = canvasWrapRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(() => {
      // 仅在首次获得有效尺寸时适配视角；拖拽侧栏/底栏改变画布大小时不应重算缩放
      if (viewportFitDoneRef.current) return
      if ((nodesRef.current?.length || 0) > 0 && el.clientHeight > 16 && el.clientWidth > 16) {
        fitCanvasToNodes()
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [flowLoadKey, fitCanvasToNodes])

  const onFlowInit = useCallback(() => {
    if ((nodesRef.current?.length || 0) > 0) {
      scheduleFitCanvasOnLoad()
    }
  }, [scheduleFitCanvasOnLoad])

  useEffect(() => () => {
    if (flowFocusTimerRef.current) window.clearTimeout(flowFocusTimerRef.current)
  }, [])

  useEffect(() => {
    const currentNodes = nodesRef.current || []
    const currentEdges = edgesRef.current || []
    const byId = new Map(currentNodes.map((n) => [n.id, n]))
    const incoming = new Map()
    const outgoing = new Map()
    for (const edge of currentEdges) {
      if (!edge?.source || !edge?.target) continue
      const source = byId.get(edge.source)
      const target = byId.get(edge.target)
      const sourceItem = {
        nodeId: edge.source,
        edgeId: edge.id,
        label: displayNodeLabel(source),
      }
      const targetItem = {
        nodeId: edge.target,
        edgeId: edge.id,
        label: displayNodeLabel(target),
      }
      incoming.set(edge.target, [...(incoming.get(edge.target) || []), sourceItem])
      outgoing.set(edge.source, [...(outgoing.get(edge.source) || []), targetItem])
    }
    setNodes((nds) => nds.map((n) => ({
      ...n,
      data: {
        ...n.data,
        flowLinks: {
          inputs: incoming.get(n.id) || [],
          outputs: outgoing.get(n.id) || [],
        },
        onFlowNodeFocus: focusFlowNode,
        onSnippetChange,
        onSnippetInnerSelect: onSnippetInnerNodeSelect,
        onSnippetCanvasActiveChange,
        snippetInnerSelectedId: (
          snippetInnerFocus?.parentId === n.id ? (snippetInnerFocus.innerId || '') : ''
        ),
        embeddedReadOnly: structureLocked,
      },
    })))
  }, [edges, focusFlowNode, onSnippetChange, onSnippetCanvasActiveChange, onSnippetInnerNodeSelect, setNodes, snippetInnerFocus, structureLocked])

  const applyRunStateToNodes = useCallback(() => {
    if (!shouldApplyRunState) return
    const doneSet = new Set(doneNodeIds || [])
    const activeSet = new Set([activeNodeId, ...(activeNodeIds || [])].filter(Boolean))
    const errorSet = new Set(errorNodeId ? [errorNodeId] : [])
    const nodeRunById = nodeRunMap || {}
    const isLive = activeSet.size > 0
    const hlNodes = new Set([...(flowHighlightNodeIds || []), ...(localFlowHighlight.nodeIds || [])])
    setNodes((nds) => {
      let changed = false
      const next = nds.map((n) => {
        let runStatus = ''
        const runState = nodeRunById[n.id] || null
        if (runState?.status) runStatus = runState.status
        if (activeSet.has(n.id)) runStatus = 'active'
        else if (errorSet.has(n.id)) runStatus = 'error'
        else if (doneSet.has(n.id)) runStatus = 'done'
        else if (isLive) runStatus = 'pending'
        const baseClassName = String(n.data?._baseClassName || '')
        const classes = [
          baseClassName,
          validationErrors.some((e) => String(e).includes(n.id)) ? 'is-validation-error' : '',
          hlNodes.has(n.id) ? 'is-flow-highlight' : '',
        ].filter(Boolean).join(' ')
        const prevStatus = n.data?.runStatus || ''
        const prevState = n.data?.runState || null
        const prevOut = String(prevState?.output || '')
        const nextOut = String(runState?.output || '')
        const prevMsg = String(prevState?.message || '')
        const nextMsg = String(runState?.message || '')
        const prevErr = String(prevState?.error || '')
        const nextErr = String(runState?.error || '')
        const prevDelta = prevState?.deltaCount || 0
        const nextDelta = runState?.deltaCount || 0
        if (
          prevStatus === runStatus
          && prevOut === nextOut
          && prevMsg === nextMsg
          && prevErr === nextErr
          && prevDelta === nextDelta
          && n.className === classes
        ) {
          return n
        }
        changed = true
        return {
          ...n,
          data: {
            ...n.data,
            runStatus,
            runState,
            autoExpandRunOutput: isWritingRunPreview && runStatus === 'active',
          },
          className: classes,
        }
      })
      return changed ? next : nds
    })
  }, [
    activeNodeId,
    activeNodeIds,
    doneNodeIds,
    errorNodeId,
    nodeRunMap,
    setNodes,
    validationErrors,
    flowHighlightNodeIds,
    localFlowHighlight,
    shouldApplyRunState,
    isWritingRunPreview,
  ])

  useEffect(() => {
    if (!shouldApplyRunState) return
    // 拖拽中跳过全量写回，避免和位置更新抢渲染造成卡顿
    if (isDraggingRef.current) {
      pendingRunApplyRef.current = true
      return
    }
    applyRunStateToNodes()
  }, [applyRunStateToNodes, shouldApplyRunState])

  // 连线运行态只写 active/done/pending 标记与临时 RF animated，不改用户持久化样式字段。
  useEffect(() => {
    if (!shouldApplyEdgeRunState) return
    const doneSet = new Set(doneNodeIds || [])
    const activeSet = new Set([activeNodeId, ...(activeNodeIds || [])].filter(Boolean))
    const errorSet = new Set(errorNodeId ? [errorNodeId] : [])
    const isLive = activeSet.size > 0 || errorSet.size > 0 || doneSet.size > 0
    const hlEdges = new Set([...(flowHighlightEdgeIds || []), ...(localFlowHighlight.edgeIds || [])])
    const byId = new Map((nodesRef.current || []).map((n) => [n.id, n]))
    setEdges((eds) => {
      let changed = false
      const next = eds.map((e) => {
        const isActive = isLive && activeSet.has(e.target)
        const isDone = isLive
          && doneSet.has(e.source)
          && (doneSet.has(e.target) || activeSet.has(e.target) || errorSet.has(e.target))
        const isPending = isLive && !isActive && !isDone
        const flowHighlight = hlEdges.has(e.id)
        const prev = e.data || {}
        // 执行中入边临时打开 RF animated（创作台「开启动画」同款 dashdraw）；不写回 data.animated
        const nextAnimated = isActive
          || (!isWritingRunPreview && prev.animated !== false && !prev.suppressMotion)
        const className = [
          flowHighlight ? 'is-flow-highlight' : '',
          isActive ? 'is-run-active' : '',
          isDone ? 'is-run-done' : '',
          isPending ? 'is-run-pending' : '',
        ].filter(Boolean).join(' ')
        if (
          prev.active === isActive
          && prev.done === isDone
          && prev.pending === isPending
          && prev.running === isActive
          && prev.flowHighlight === flowHighlight
          && e.className === className
          && e.animated === nextAnimated
        ) {
          return e
        }
        changed = true
        const sourceNode = byId.get(e.source)
        const targetNode = byId.get(e.target)
        const snippetScope = (
          (sourceNode && isSnippetChildFlowNode(sourceNode))
          || (targetNode && isSnippetChildFlowNode(targetNode))
        ) ? 'internal' : prev._snippetScope
        const decorated = decorateSnippetFlowEdgeData(
          e.sourceHandle,
          e.targetHandle,
          {
            ...prev,
            active: isActive,
            running: isActive,
            done: isDone,
            pending: isPending,
            flowHighlight,
            ...(snippetScope ? { _snippetScope: snippetScope } : {}),
          },
        )
        if (!isLive && decorated.suppressMotion) delete decorated.suppressMotion
        return {
          ...e,
          type: 'workflowEdge',
          className,
          animated: nextAnimated,
          data: decorated,
        }
      })
      return changed ? next : eds
    })
  }, [activeNodeId, activeNodeIds, doneNodeIds, errorNodeId, setEdges, flowHighlightEdgeIds, localFlowHighlight, shouldApplyEdgeRunState, isWritingRunPreview])

  useEffect(() => {
    if (!externalSelectedId) return
    const selected = nodesRef.current.filter((n) => n.selected)
    if (selected.length > 1) return
    setSelectedId(externalSelectedId)
    setNodes((nds) => nds.map((n) => ({
      ...n,
      selected: n.id === externalSelectedId,
    })))
  }, [externalSelectedId, setNodes])

  useEffect(() => {
    setSelectedId(null)
    setNodes((nds) => nds.map((n) => ({ ...n, selected: false })))
    setEdges((eds) => eds.map((e) => ({ ...e, selected: false })))
  }, [selectionClearKey, setNodes, setEdges])

  const emitChange = useCallback(
    (nextNodes, nextEdges, meta) => {
      if (isHydratingRef.current) return
      const wf = flowToWorkflow(nextNodes, nextEdges, {
        id: workflow?.id,
        name: workflow?.name,
        description: workflow?.description,
        template_id: workflow?.template_id,
        preset: workflow?.preset,
        revision: workflow?.revision,
        status: workflow?.status,
        published_revision: workflow?.published_revision,
        updated_at: workflow?.updated_at,
        created_at: workflow?.created_at,
        variables: workflow?.variables,
        ...meta,
      })
      const v = validateWorkflowDraft(wf)
      setValidation(v)
      pendingEmitRef.current = true
      lastEmittedSnapshotRef.current = workflowSnapshot(wf)
      onChange?.(wf, v)
    },
    [onChange, workflow?.id, workflow?.name, workflow?.description, workflow?.template_id, workflow?.preset, workflow?.revision, workflow?.status, workflow?.published_revision, workflow?.updated_at, workflow?.created_at, workflow?.variables],
  )

  emitChangeRef.current = emitChange

  const patchNodeData = useCallback(
    (nodeId, patch) => {
      runtimeRef.current?.patchNodeData(nodeId, patch)
    },
    [],
  )

  useEffect(() => {
    if (!onRegisterCanvasActions) return undefined
    const rt = runtimeRef.current
    const unsub = rt?.subscribe?.((event) => {
      if (event === 'history_changed' || event === 'command_executed' || event === 'workflow_changed') {
        notifyHistory()
      }
    })
    onRegisterCanvasActions({
      execute: (type, payload, opts) => rt?.execute(type, payload, opts),
      patchSelectedEdges: (patch) => rt?.patchSelectedEdges(patch),
      patchEdges: (edgeIds, patch) => rt?.patchEdges(edgeIds, patch),
      patchNodeData: (nodeId, patch) => rt?.patchNodeData(nodeId, patch),
      clearSelection: () => rt?.clearSelection(),
      undo: () => rt?.undo(),
      redo: () => rt?.redo(),
      canUndo: () => rt?.canUndo(),
      canRedo: () => rt?.canRedo(),
      getSnapshot: () => rt?.getSnapshot(),
      listTools: () => rt?.listTools(),
      subscribe: (fn) => rt?.subscribe(fn),
    })
    notifyHistory()
    return unsub
  }, [notifyHistory, onRegisterCanvasActions])

  useEffect(() => {
    if (!onUpdateNodeData) return undefined
    onUpdateNodeData((nodeId, patch) => patchNodeData(nodeId, patch))
    return undefined
  }, [onUpdateNodeData, patchNodeData])

  const onConnect = useCallback(
    (params) => {
      if (structureLocked) return
      runtimeRef.current?.execute('connect', params)
      onConnectHintDone()
    },
    [onConnectHintDone, structureLocked],
  )

  const onReconnect = useCallback((oldEdge, connection) => {
    if (structureLocked || !oldEdge?.id) return
    runtimeRef.current?.execute('reconnect', {
      edgeId: oldEdge.id,
      connection,
    })
  }, [structureLocked])

  const isValidConnection = useCallback((connection) => {
    const checked = validateWorkflowConnection(nodesRef.current, edgesRef.current, connection)
    return checked.valid
  }, [])

  const closeContextMenu = useCallback(() => setContextMenu(null), [])

  const normalizeSnippetGroups = useCallback(() => {
    setNodes((nds) => normalizeExpandedSnippetFlowNodes(nds))
  }, [setNodes])

  const handleCanvasAction = useCallback((action, payload) => {
    runtimeRef.current?.execute(action, payload)
  }, [])

  const openContextMenuAt = useCallback((event, target) => {
    if (structureLocked) return
    event.preventDefault()
    event.stopPropagation()

    let nextNodes = nodesRef.current
    let nextEdges = edgesRef.current
    const before = summarizeCanvasSelection(nextNodes, nextEdges)

    if (target.type === 'node') {
      const inSel = before.nodes.some((n) => n.id === target.id)
      if (!inSel && !(event.ctrlKey || event.metaKey)) {
        const picked = selectOnlyNode(nextNodes, nextEdges, target.id)
        nextNodes = picked.nodes
        nextEdges = picked.edges
        setNodes(nextNodes)
        setEdges(nextEdges)
      }
    } else if (target.type === 'edge') {
      const inSel = before.edges.some((e) => e.id === target.id)
      if (!inSel && !(event.ctrlKey || event.metaKey)) {
        const picked = selectOnlyEdge(nextNodes, nextEdges, target.id)
        nextNodes = picked.nodes
        nextEdges = picked.edges
        setNodes(nextNodes)
        setEdges(nextEdges)
      }
    }

    const sel = summarizeCanvasSelection(nextNodes, nextEdges)
    const edgeStyleSum = summarizeEdgeStyles(sel.edges)
    const edgeAnimSum = summarizeEdgeAnimate(sel.edges)

    let kind = 'pane'
    if (target.type === 'pane') {
      kind = sel.hasSelection ? 'pane-selection' : 'pane'
    } else {
      kind = sel.mode === 'none' ? target.type : sel.mode
    }

    setContextMenu({
      kind,
      x: event.clientX,
      y: event.clientY,
      nodeId: target.type === 'node' ? target.id : undefined,
      edgeId: target.type === 'edge' ? target.id : undefined,
      nodeCount: sel.nodeCount,
      edgeCount: sel.edgeCount,
      title: target.title,
      subtitle: target.subtitle,
      edgeLineStyle: edgeStyleSum.unified ? edgeStyleSum.lineStyle : 'bezier',
      edgeLineStyleMixed: !edgeStyleSum.unified,
      edgeAnimated: edgeAnimSum.animated,
      edgeAnimateMixed: !edgeAnimSum.unified,
    })
    requestAnimationFrame(() => emitSelectionChange('context-menu'))
  }, [emitSelectionChange, structureLocked, setEdges, setNodes])

  const openNodeContextMenu = useCallback((event, node) => {
    openContextMenuAt(event, {
      type: 'node',
      id: node.id,
      title: node.data?.label || node.data?.nodeType || '节点',
      subtitle: nodeMeta(node.data?.nodeType)?.description || '',
    })
  }, [openContextMenuAt])

  const openEdgeContextMenu = useCallback((event, edge) => {
    openContextMenuAt(event, {
      type: 'edge',
      id: edge.id,
      title: selEdgesLabel(edge),
      subtitle: `${edge.source} → ${edge.target}`,
    })
  }, [openContextMenuAt])

  function selEdgesLabel(edge) {
    return edge?.data?.lineStyle ? `连线 · ${edge.data.lineStyle}` : '节点连线'
  }

  const openPaneContextMenu = useCallback((event) => {
    openContextMenuAt(event, { type: 'pane' })
  }, [openContextMenuAt])

  const openSelectionContextMenu = useCallback((event, selectedNodes) => {
    openContextMenuAt(event, {
      type: 'pane',
      title: `已选 ${selectedNodes?.length || 0} 个节点`,
      subtitle: '批量编辑与排列',
    })
  }, [openContextMenuAt])

  const onNodeClick = useCallback((event, node) => {
    if (event?.button !== 0) return
    const isMultiPick = event.ctrlKey || event.metaKey
    if (isMultiPick) {
      // Ctrl/Cmd 多选由 React Flow + onFlowSelectionChange 处理，勿折叠为单节点
      return
    }
    clickSelectRef.current = true
    setSelectedId(node.id)
    const edgeList = edgesRef.current.filter((e) => e.selected)
    onSelectionChangeRef.current?.({
      nodes: [node],
      edges: edgeList,
      nodeCount: 1,
      edgeCount: edgeList.length,
      mode: edgeList.length ? 'mixed' : 'node',
    }, { source: 'click' })
    requestAnimationFrame(() => {
      clickSelectRef.current = false
    })
  }, [])

  const onEdgeClick = useCallback((event, edge) => {
    if (event?.button !== 0) return
    const isMultiPick = event.ctrlKey || event.metaKey
    clickSelectRef.current = true
    setSelectedId(null)
    const nodeList = nodesRef.current.filter((n) => n.selected)
    const edgeList = isMultiPick
      ? edgesRef.current.filter((e) => e.selected || e.id === edge.id)
      : edgesRef.current.filter((e) => e.id === edge.id)
    const mode = nodeList.length ? 'mixed' : (edgeList.length > 1 ? 'edges' : 'edge')
    if (isMultiPick) {
      requestAnimationFrame(() => {
        clickSelectRef.current = false
      })
      return
    }
    onSelectionChangeRef.current?.({
      nodes: nodeList,
      edges: edgeList,
      nodeCount: nodeList.length,
      edgeCount: edgeList.length,
      mode,
    }, { source: 'edge-click' })
    requestAnimationFrame(() => {
      clickSelectRef.current = false
    })
  }, [])

  const onNodeDoubleClick = useCallback((event, node) => {
    if (event?.button !== 0 || readOnly) return
    setSelectedId(node.id)
    setNodes((nds) => nds.map((n) => ({ ...n, selected: n.id === node.id })))
    setEdges((eds) => eds.map((e) => ({ ...e, selected: false })))
    onSelectionChangeRef.current?.({
      nodes: [node],
      edges: [],
      nodeCount: 1,
      edgeCount: 0,
      mode: 'node',
    }, { source: 'click' })
  }, [readOnly, setEdges, setNodes])

  const onPaneClick = useCallback(() => {
    setSelectedId(null)
    setNodes((nds) => nds.map((n) => ({ ...n, selected: false })))
    setEdges((eds) => eds.map((e) => ({ ...e, selected: false })))
    onSelectionChangeRef.current?.({
      nodes: [], edges: [], nodeCount: 0, edgeCount: 0, mode: 'none',
    }, { source: 'pane' })
  }, [setEdges, setNodes])

  useEffect(() => {
    if (readOnly) return undefined
    const onKeyDown = (e) => {
      const tag = String(e.target?.tagName || '').toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return
      const isMeta = e.ctrlKey || e.metaKey
      const rt = runtimeRef.current
      if (isMeta && e.key === 'c') {
        e.preventDefault()
        rt?.execute('copy')
      }
      if (isMeta && e.key === 'v') {
        e.preventDefault()
        rt?.execute('paste')
      }
      if (isMeta && e.key === 'd') {
        e.preventDefault()
        rt?.execute('duplicate')
      }
      if (isMeta && e.key === 'a') {
        e.preventDefault()
        rt?.execute('select-all')
      }
      if (isMeta && e.key === 'z' && !e.shiftKey) {
        e.preventDefault()
        rt?.undo()
        notifyHistory()
      }
      if (isMeta && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) {
        e.preventDefault()
        rt?.redo()
        notifyHistory()
      }
      if (isMeta && (e.key === '=' || e.key === '+')) {
        e.preventDefault()
        rt?.execute('zoom-in')
      }
      if (isMeta && e.key === '-') {
        e.preventDefault()
        rt?.execute('zoom-out')
      }
      if (isMeta && e.key === '0') {
        e.preventDefault()
        rt?.execute('zoom-reset')
      }
      if (!isMeta && (e.key === 'Delete' || e.key === 'Backspace')) {
        const sel = summarizeCanvasSelection(nodesRef.current, edgesRef.current)
        if (sel.hasSelection && !snippetCanvasActive) {
          e.preventDefault()
          e.stopPropagation()
          rt?.execute('delete-selection')
          notifyHistory()
        }
      }
      if (e.key === 'Escape' && !blockCanvasEscRef.current) {
        closeContextMenu()
        rt?.execute('clear-selection')
      }
      const isShortcutsKey = e.key === '?'
        || (e.key === '/' && e.shiftKey)
        || (e.code === 'Slash' && e.shiftKey)
      if (isShortcutsKey && !isMeta && !e.altKey) {
        e.preventDefault()
        e.stopPropagation()
        onShowShortcutsRef.current?.()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [closeContextMenu, notifyHistory, readOnly, snippetCanvasActive])

  const onDragOver = useCallback((event) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
  }, [])

  const onDrop = useCallback(
    (event) => {
      event.preventDefault()
      if (structureLocked) return

      const snippetId = event.dataTransfer.getData('application/workflow-snippet')
      if (snippetId) {
        const snippet = getWorkflowSnippet(snippetId)
        if (!snippet?.nodes?.length) return
        const flowPosition = screenToFlowPosition({
          x: event.clientX,
          y: event.clientY,
        })
        setTemplateDrop({
          clientX: event.clientX,
          clientY: event.clientY,
          flowPosition,
          template: snippet,
          dropKind: 'snippet',
          snippetId,
        })
        return
      }

      const templateId = event.dataTransfer.getData('application/workflow-template')
      if (templateId) {
        const isOfficial = event.dataTransfer.getData('application/workflow-template-official') === '1'
        const flowPosition = screenToFlowPosition({
          x: event.clientX,
          y: event.clientY,
        })
        ;(async () => {
          try {
            const res = await getWorkflowTemplate(templateId)
            const template = res?.data
            if (!template?.nodes?.length) return
            setTemplateDrop({
              clientX: event.clientX,
              clientY: event.clientY,
              flowPosition,
              template,
              dropKind: 'workflow',
              isOfficial,
            })
          } catch {
            // ignore
          }
        })()
        return
      }

      const type = event.dataTransfer.getData('application/workflow-node')
        || event.dataTransfer.getData('application/reactflow')
      if (!type || !nodeMeta(type)) return
      let assetConfig = {}
      try {
        const raw = event.dataTransfer.getData('application/workflow-asset')
        if (raw) assetConfig = JSON.parse(raw)
      } catch {
        // ignore
      }
      const position = screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      })
      const meta = nodeMeta(type)
      const id = nextNodeId()
      const newNode = {
        id,
        type: 'workflowNode',
        position,
        width: 260,
        height: 183,
        data: {
          nodeType: type,
          label: assetConfig.name || meta.label,
          config: { ...(meta.defaultConfig || {}), ...(assetConfig.config || {}) },
        },
      }
      runtimeRef.current?.execute('add-node', { node: newNode })
      recordNodeTypeUse(type)
    },
    [structureLocked, screenToFlowPosition],
  )

  const onFlowSelectionChange = useCallback(({ nodes: selectedNodes, edges: selectedEdges }) => {
    const nodeList = selectedNodes || []
    const edgeList = selectedEdges || []
    if (nodeList.length === 1 && edgeList.length === 0) {
      setSelectedId(nodeList[0].id)
    } else {
      setSelectedId(null)
    }
    if (clickSelectRef.current && nodeList.length <= 1 && edgeList.length === 0) return

    let mode = 'none'
    if (nodeList.length && edgeList.length) mode = 'mixed'
    else if (nodeList.length > 1) mode = 'nodes'
    else if (nodeList.length === 1) mode = 'node'
    else if (edgeList.length > 1) mode = 'edges'
    else if (edgeList.length === 1) mode = 'edge'

    onSelectionChangeRef.current?.({
      nodes: nodeList,
      edges: edgeList,
      nodeCount: nodeList.length,
      edgeCount: edgeList.length,
      mode,
    }, { source: 'select' })
  }, [])

  const onNodeDragStart = useCallback(() => {
    isDraggingRef.current = true
    setIsDragging(true)
    runtimeRef.current?.onNodeDragStart?.()
  }, [])

  const onNodeDrag = useCallback((_event, node) => {
    // 写作运行画布不做磁吸，保持拖拽跟手
    if (readOnly || allowWritingRunDrag) return
    if (node.parentId || node.type === 'snippetGroup') return
    const others = nodesRef.current.filter((n) => n.id !== node.id)
    const draggingNode = { ...node, position: node.position }
    const { position, guides } = computeSnap({ draggingNode, otherNodes: others })
    setSnapGuides(guides)
    if (position.x !== node.position.x || position.y !== node.position.y) {
      setNodes((nds) => nds.map((n) => (
        n.id === node.id ? { ...n, position } : n
      )))
    }
  }, [allowWritingRunDrag, readOnly, setNodes])

  const onNodeDragStop = useCallback(() => {
    isDraggingRef.current = false
    setIsDragging(false)
    setSnapGuides([])
    runtimeRef.current?.onNodeDragStop?.()
    if (pendingRunApplyRef.current) {
      pendingRunApplyRef.current = false
      applyRunStateToNodes()
    }
  }, [applyRunStateToNodes])

  const openQuickInsertAt = useCallback((clientX, clientY) => {
    if (structureLocked) return
    setQuickInsert({ x: clientX, y: clientY })
  }, [structureLocked])

  const onPaneDoubleClick = useCallback((event) => {
    if (!event.target?.classList?.contains('react-flow__pane')) return
    if (structureLocked) return
    openQuickInsertAt(event.clientX, event.clientY)
  }, [openQuickInsertAt, structureLocked])

  const handleQuickInsertPick = useCallback((item) => {
    if (!item?.id || structureLocked) return
    const position = screenToFlowPosition({
      x: quickInsert?.x ?? window.innerWidth / 2,
      y: quickInsert?.y ?? window.innerHeight / 2,
    })
    const meta = nodeMeta(item.id)
    const id = nextNodeId()
    const newNode = {
      id,
      type: 'workflowNode',
      position: { x: position.x - 130, y: position.y - 84 },
      width: 260,
      height: 183,
      data: {
        nodeType: item.id,
        label: meta.label,
        config: { ...(meta.defaultConfig || {}) },
      },
    }
    recordNodeTypeUse(item.id)
    runtimeRef.current?.execute('add-node', { node: newNode })
    setQuickInsert(null)
  }, [quickInsert, screenToFlowPosition, structureLocked])

  const handleTemplateDropPick = useCallback((mode) => {
    if (!templateDrop || structureLocked) return
    const { template, flowPosition, isOfficial, dropKind, snippetId } = templateDrop
    if (mode === 'collapsed') {
      const node = dropKind === 'snippet'
        ? createSnippetFlowNode(template, flowPosition, nextNodeId)
        : createWorkflowTemplateFlowNode(template, flowPosition, nextNodeId, { isOfficial })
      if (node?.data?.nodeType === 'snippet') {
        const { nodes: frameNodes, edges: frameEdges } = buildSnippetFrameSubgraph(node)
        if (frameNodes.length) {
          runtimeRef.current?.execute('insert-subgraph', { nodes: frameNodes, edges: frameEdges })
        }
      } else if (node) {
        runtimeRef.current?.execute('add-node', { node })
      }
    } else if (mode === 'expanded') {
      const { nodes: newNodes, edges: newEdges } = insertTemplateAtAnchor(
        template,
        flowPosition,
        nextNodeId,
      )
      if (newNodes.length) {
        runtimeRef.current?.execute('insert-subgraph', { nodes: newNodes, edges: newEdges })
      }
    }
    if (dropKind === 'snippet' && snippetId) recordSnippetUse(snippetId)
    setTemplateDrop(null)
  }, [templateDrop, structureLocked])

  const handleNodesChange = useCallback(
    (changes) => {
      if (readOnly) return
      if (!isRestoringRef.current) {
        if (changes.some((c) => c.type === 'position' && c.dragging)) {
          setIsDragging(true)
          runtimeRef.current?.onNodeDragStart?.()
        }
        if (changes.some((c) => c.type === 'position' && c.dragging === false)) {
          setIsDragging(false)
          setSnapGuides([])
          runtimeRef.current?.onNodeDragStop?.()
        }
        if (changes.some((c) => c.type === 'remove')) {
          runtimeRef.current?.pushUndo?.()
        }
      }
      onNodesChange(changes)
      normalizeSnippetGroups()
      const dimDone = changes.filter((c) => c.type === 'dimensions' && c.dimensions && c.resizing === false)
      if (dimDone.length && !isRestoringRef.current) {
        setNodes((nds) => applySnippetDimensionConfig(nds, changes))
        normalizeSnippetGroups()
        requestAnimationFrame(() => {
          emitChange(nodesRef.current, edgesRef.current)
        })
      }
      const removed = changes.some((c) => c.type === 'remove')
      if (removed) {
        requestAnimationFrame(() => {
          emitChange(nodesRef.current, edgesRef.current)
          emitSelectionChange('delete')
        })
      }
    },
    [emitChange, emitSelectionChange, normalizeSnippetGroups, onNodesChange, readOnly, setNodes],
  )

  const handleLayoutNodesChange = useCallback(
    (changes) => {
      if (readOnly) return
      const allowed = changes.filter((c) => c.type === 'position' || c.type === 'select' || c.type === 'dimensions')
      if (!allowed.length) return
      if (!isRestoringRef.current) {
        if (allowed.some((c) => c.type === 'position' && c.dragging)) {
          setIsDragging(true)
          runtimeRef.current?.onNodeDragStart?.()
        }
        if (allowed.some((c) => c.type === 'position' && c.dragging === false)) {
          setIsDragging(false)
          setSnapGuides([])
          runtimeRef.current?.onNodeDragStop?.()
          requestAnimationFrame(() => {
            emitChange(nodesRef.current, edgesRef.current)
          })
        }
      }
      onNodesChange(allowed)
      normalizeSnippetGroups()
      const dimDone = allowed.filter((c) => c.type === 'dimensions' && c.dimensions && c.resizing === false)
      if (dimDone.length && !isRestoringRef.current) {
        setNodes((nds) => applySnippetDimensionConfig(nds, allowed))
        normalizeSnippetGroups()
        requestAnimationFrame(() => {
          emitChange(nodesRef.current, edgesRef.current)
        })
      }
    },
    [emitChange, normalizeSnippetGroups, onNodesChange, readOnly, setNodes],
  )

  /** 写作运行：只接受位移/选中/尺寸，不 emitChange，避免改坏章节绑定的工作流 */
  const handleWritingRunNodesChange = useCallback(
    (changes) => {
      const allowed = changes.filter((c) => c.type === 'position' || c.type === 'select' || c.type === 'dimensions')
      if (!allowed.length) return
      if (!isRestoringRef.current) {
        const started = allowed.some((c) => c.type === 'position' && c.dragging)
        const stopped = allowed.some((c) => c.type === 'position' && c.dragging === false)
        if (started && !isDraggingRef.current) {
          isDraggingRef.current = true
          setIsDragging(true)
        }
        if (stopped) {
          isDraggingRef.current = false
          setIsDragging(false)
          setSnapGuides([])
          if (pendingRunApplyRef.current) {
            pendingRunApplyRef.current = false
            // 下一帧写回运行态，让最后一次位置变更先落地
            requestAnimationFrame(() => applyRunStateToNodes())
          }
        }
      }
      onNodesChange(allowed)
    },
    [applyRunStateToNodes, onNodesChange],
  )
  const handleEdgesChange = useCallback(
    (changes) => {
      if (structureLocked) return
      if (changes.some((c) => c.type === 'remove') && !isRestoringRef.current) {
        runtimeRef.current?.pushUndo?.()
      }
      onEdgesChange(changes)
      const removed = changes.some((c) => c.type === 'remove')
      if (removed) {
        requestAnimationFrame(() => {
          emitChange(nodesRef.current, edgesRef.current)
          emitSelectionChange('delete')
        })
      }
    },
    [emitChange, emitSelectionChange, onEdgesChange, structureLocked],
  )

  const handleSaveSnippetSubmit = useCallback(({ name, description }) => {
    const selectedFlowNodes = nodesRef.current.filter((n) => n.selected)
    if (selectedFlowNodes.length < 2) {
      throw new Error('至少选择 2 个 Agent 才能存为片段')
    }
    const wf = flowToWorkflow(nodesRef.current, edgesRef.current, {
      id: workflowMetaRef.current?.id,
      name: workflowMetaRef.current?.name,
    })
    const selectedIds = selectedFlowNodes
      .map((n) => n.id)
      .filter((id) => {
        const node = wf.nodes.find((n) => n.id === id)
        return node && node.type !== 'snippet'
      })
    if (selectedIds.length < 2) {
      throw new Error('片段不能包含其他片段块，请重新选择')
    }
    const content = buildSnippetContentFromWorkflow(wf, selectedIds)
    return buildSnippetRecord({ name, description, content })
  }, [])

  const canvasSel = useMemo(
    () => summarizeCanvasSelection(nodes, edges),
    [nodes, edges],
  )

  const selectedNode = nodes.find((n) => n.id === (externalSelectedId ?? selectedId))

  const updateSelectedConfig = (key, value) => {
    const nid = externalSelectedId ?? selectedId
    if (!nid || readOnly) return
    patchNodeData(nid, (data) => ({
      ...data,
      config: { ...(data.config || {}), [key]: value },
    }))
  }

  const palette = listPaletteNodes()
  const paletteByCategory = palette.reduce((acc, item) => {
    const cat = item.category || 'agent'
    if (!acc[cat]) acc[cat] = []
    acc[cat].push(item)
    return acc
  }, {})

  return (
    <div className={`wink-workflow-scope ${isStudio ? 'wink-workflow-scope--studio' : ''}`}>
      <div
        className={[
          'workflow-editor-root',
          isPreviewOnly ? 'is-preview-only' : '',
          isStudio ? 'is-studio' : '',
          isDragging ? 'is-node-dragging' : '',
          className,
        ].filter(Boolean).join(' ')}
        style={isStudio ? { display: 'flex', flexDirection: 'column' } : undefined}
      >
        {!isPreviewOnly && !isStudio && (
        <aside className="workflow-palette">
          {!readOnly && Object.entries(paletteByCategory).map(([cat, items]) => (
            <div key={cat} className="workflow-palette-group">
              <h4>{NODE_CATEGORIES[cat]?.label || cat}</h4>
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="workflow-palette-item"
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/workflow-node', item.id)
                    e.dataTransfer.effectAllowed = 'move'
                  }}
                  style={{ borderLeft: `3px solid ${item.color}` }}
                >
                  {item.label}
                  <small>{item.description}</small>
                </button>
              ))}
            </div>
          ))}
          {readOnly && <p className="wf-empty-hint wf-empty-hint--compact">只读预览</p>}
        </aside>
        )}

        <div
          ref={canvasWrapRef}
          className="workflow-canvas-wrap"
          onContextMenu={(e) => e.preventDefault()}
          onDoubleClick={onPaneDoubleClick}
        >
          <svg className="wf-flow-defs" aria-hidden="true">
            <defs>
              <linearGradient id="novelos-flow-gradient" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" style={{ stopColor: 'var(--novelos-flow-a)' }} />
                <stop offset="50%" style={{ stopColor: 'var(--novelos-flow-b)' }} />
                <stop offset="100%" style={{ stopColor: 'var(--novelos-flow-a)' }} />
              </linearGradient>
              <linearGradient id="wf-flow-gradient-soft" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="transparent" />
                <stop offset="20%" stopColor="color-mix(in srgb, var(--wf-accent) 55%, transparent)" />
                <stop offset="80%" stopColor="color-mix(in srgb, var(--wf-accent) 55%, transparent)" />
                <stop offset="100%" stopColor="transparent" />
              </linearGradient>
            </defs>
          </svg>
          <ReactFlow
            key={flowLoadKey}
            nodes={nodes}
            edges={edges}
            defaultViewport={{ x: 0, y: 0, zoom: 0.85 }}
            onInit={onFlowInit}
            onNodesChange={
              allowWritingRunDrag
                ? handleWritingRunNodesChange
                : (readOnly ? undefined : (contentLocked ? handleLayoutNodesChange : handleNodesChange))
            }
            onEdgesChange={structureLocked ? undefined : handleEdgesChange}
            onConnect={onConnect}
            onReconnect={structureLocked ? undefined : onReconnect}
            isValidConnection={structureLocked ? undefined : isValidConnection}
            onConnectStart={onConnectStart}
            onNodeClick={onNodeClick}
            onNodeDoubleClick={onNodeDoubleClick}
            onEdgeClick={onEdgeClick}
            onPaneClick={onPaneClick}
            onSelectionChange={onFlowSelectionChange}
            onNodeContextMenu={openNodeContextMenu}
            onEdgeContextMenu={openEdgeContextMenu}
            onPaneContextMenu={openPaneContextMenu}
            onSelectionContextMenu={openSelectionContextMenu}
            onNodeDragStart={onNodeDragStart}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={onNodeDragStop}
            onDrop={onDrop}
            onDragOver={onDragOver}
            zoomOnDoubleClick={false}
            zoomOnScroll={!snippetCanvasActive}
            zoomOnPinch={!snippetCanvasActive}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            defaultEdgeOptions={{
              type: 'workflowEdge',
              animated: isStructurePreview || !(isPreviewOnly || viewInteraction),
            }}
            minZoom={0.2}
            maxZoom={allowViewPanZoom ? 2.2 : 1.6}
            nodesDraggable={!readOnly || allowWritingRunDrag}
            nodeDragThreshold={allowWritingRunDrag ? 6 : 0}
            nodesConnectable={!structureLocked}
            elementsSelectable
            selectionOnDrag={!structureLocked && !snippetCanvasActive && !allowViewPanZoom}
            panOnDrag={allowViewPanZoom ? [0, 1] : (readOnly ? false : [1])}
            panActivationKeyCode={allowViewPanZoom ? undefined : 'Space'}
            selectionMode={SelectionMode.Partial}
            multiSelectionKeyCode={['Control', 'Meta']}
            connectionRadius={28}
            elevateNodesOnSelect
            deleteKeyCode={
              structureLocked || snippetCanvasActive
                ? null
                : ['Delete', 'Backspace']
            }
            edgesFocusable={!structureLocked}
            proOptions={{ hideAttribution: true }}
            disableKeyboardA11y
            ariaLabelConfig={REACT_FLOW_A11Y_LABELS}
          >
            <Background
              gap={allowViewPanZoom || isPreviewOnly ? 16 : 20}
              size={allowViewPanZoom || isPreviewOnly ? 1.35 : 1}
              color={allowViewPanZoom || isPreviewOnly
                ? 'color-mix(in srgb, var(--border-mid, #94a3b8) 55%, transparent)'
                : undefined}
            />
            <Controls showInteractive={false} />
            <MiniMap
              zoomable
              pannable
              nodeStrokeWidth={2}
              nodeColor={(node) => {
                const activeSet = new Set([activeNodeId, ...(activeNodeIds || [])].filter(Boolean))
                if (activeSet.has(node.id)) return '#7c6df0'
                if ((doneNodeIds || []).includes(node.id)) return '#34c759'
                if (node.id === errorNodeId) return '#ff453a'
                return '#aeaeb2'
              }}
              nodeStrokeColor="#ffffff"
              maskColor={isPreviewOnly ? 'rgba(15, 23, 42, 0.28)' : 'rgba(0, 0, 0, 0.5)'}
              maskStrokeColor="rgba(255, 255, 255, 0.25)"
              style={isPreviewOnly ? { width: 118, height: 82 } : { width: 148, height: 104 }}
            />
            {!readOnly && nodes.length > 0 && edges.length === 0 && !bannerDismissed && (
              <Panel position="top-center" className="wf-canvas-connect-banner-panel">
                <WorkflowCanvasConnectBanner visible onDismiss={dismissBanner} />
              </Panel>
            )}
            {!readOnly && <WorkflowSnapGuides guides={snapGuides} />}
            {!structureLocked && canvasSel.nodeCount === 1 && canvasSel.edgeCount === 0 && canvasSel.nodes[0] && (
              <WorkflowNodeFloatingBar
                nodeId={canvasSel.nodes[0].id}
                visible={!isDragging}
                readOnly={readOnly}
                onAction={handleCanvasAction}
              />
            )}
          </ReactFlow>
          {!readOnly && nodes.length === 0 && (
            <div className="wf-canvas-empty-guide-overlay">
              <WorkflowCanvasEmptyGuide visible />
            </div>
          )}
          <WorkflowConnectHint
            visible={!!connectHint}
            x={connectHint?.x}
            y={connectHint?.y}
            onDismiss={dismissHint}
          />
          {!readOnly && (
            <WorkflowQuickInsertPopover
              open={!!quickInsert}
              x={quickInsert?.x}
              y={quickInsert?.y}
              canvasRef={canvasWrapRef}
              onClose={() => setQuickInsert(null)}
              onPick={handleQuickInsertPick}
            />
          )}
          {!readOnly && (
            <WorkflowTemplateDropPopover
              open={!!templateDrop}
              x={templateDrop?.clientX}
              y={templateDrop?.clientY}
              template={templateDrop?.template}
              dropKind={templateDrop?.dropKind || 'workflow'}
              canvasRef={canvasWrapRef}
              onClose={() => setTemplateDrop(null)}
              onPick={handleTemplateDropPick}
            />
          )}
          {!readOnly && (
            <WorkflowCanvasSelectionBar
              nodeCount={canvasSel.nodeCount}
              edgeCount={canvasSel.edgeCount}
              canAlign={canvasSel.nodeCount >= 2}
              canSaveSnippet={canvasSel.nodeCount >= 2 && !contentLocked}
              structureLocked={structureLocked}
              onClear={() => handleCanvasAction('clear-selection')}
              onDelete={() => handleCanvasAction('delete-selection')}
              onAlign={(mode) => handleCanvasAction('align', mode)}
              onLayout={() => handleCanvasAction('auto-layout-selection', layoutPreset)}
              onFocus={() => handleCanvasAction('focus-selection')}
              onSaveAsSnippet={() => setSnippetSaveOpen(true)}
            />
          )}
          <WorkflowSnippetSaveModal
            open={snippetSaveOpen}
            nodeCount={canvasSel.nodeCount}
            edgeCount={canvasSel.edgeCount}
            onSave={handleSaveSnippetSubmit}
            onClose={() => setSnippetSaveOpen(false)}
          />
          <WorkflowCanvasContextMenu
            open={!!contextMenu}
            x={contextMenu?.x}
            y={contextMenu?.y}
            kind={contextMenu?.kind || 'pane'}
            title={contextMenu?.title}
            subtitle={contextMenu?.subtitle}
            nodeCount={contextMenu?.nodeCount || 0}
            edgeCount={contextMenu?.edgeCount || 0}
            canPaste={canPaste}
            edgeLineStyle={contextMenu?.edgeLineStyle}
            edgeLineStyleMixed={contextMenu?.edgeLineStyleMixed}
            edgeAnimated={contextMenu?.edgeAnimated}
            edgeAnimateMixed={contextMenu?.edgeAnimateMixed}
            onAction={handleCanvasAction}
            onQuickInsert={() => {
              if (!contextMenu) return
              const { x: insertX, y: insertY } = contextMenu
              closeContextMenu()
              window.setTimeout(() => {
                openQuickInsertAt(insertX, insertY)
              }, 0)
            }}
            onClose={closeContextMenu}
          />
        </div>

        {!isPreviewOnly && !isStudio && (
        <aside className="workflow-inspector">
          <h4>节点配置</h4>
          {selectedNode ? (
            <>
              <p className="workflow-inspector-selected-name">{selectedNode.data?.label}</p>
              <p className="workflow-inspector-desc">{nodeMeta(selectedNode.data?.nodeType)?.description}</p>
              {selectedNode.data?.nodeType === 'loop' && (
                <label>
                  最大重写次数
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={selectedNode.data?.config?.max_attempts ?? 2}
                    disabled={readOnly}
                    onChange={(e) => updateSelectedConfig('max_attempts', Number(e.target.value))}
                  />
                </label>
              )}
              {selectedNode.data?.nodeType === 'gate' && (
                <label>
                  暂停提示
                  <textarea
                    rows={3}
                    value={selectedNode.data?.config?.message || ''}
                    disabled={readOnly}
                    onChange={(e) => updateSelectedConfig('message', e.target.value)}
                  />
                </label>
              )}
              {(selectedNode.data?.nodeType === 'write'
                || selectedNode.data?.nodeType === 'refine'
                || selectedNode.data?.nodeType === 'logic_check'
                || selectedNode.data?.nodeType === 'state_update') && (
                <label>
                  模型覆盖（可选）
                  <input
                    type="text"
                    placeholder="全局默认配置"
                    value={selectedNode.data?.config?.model_override || ''}
                    disabled={readOnly}
                    onChange={(e) => updateSelectedConfig('model_override', e.target.value)}
                  />
                </label>
              )}
            </>
          ) : (
            <p className="wf-empty-hint wf-empty-hint--compact">点击节点查看配置</p>
          )}
          {!validation.valid && (
            <div className="workflow-errors">
              {validation.errors.map((e) => <div key={e}>{e}</div>)}
            </div>
          )}
        </aside>
        )}
      </div>
    </div>
  )
}

export default function WorkflowEditor(props) {
  return (
    <ReactFlowProvider>
      <WorkflowEditorInner {...props} />
    </ReactFlowProvider>
  )
}
