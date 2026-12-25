import { addEdge } from '@xyflow/react'
import {
  summarizeCanvasSelection,
  patchSelectedEdges,
  deleteCanvasSelection,
  clearCanvasSelection,
  selectConnectedNodes,
  selectLinkedEdges,
  selectAllNodes,
  selectAllEdges,
  selectEdgeEndpoints,
  getSelectedEdges,
} from '../canvasSelection'
import {
  alignSelectedNodes,
  arrangeSelectedCompact,
  bringToFront,
  buildClipboardPayload,
  distributeSelectedNodes,
  duplicateNodes,
  pasteClipboardPayload,
  sendToBack,
} from '../canvasActions'
import { flowToWorkflow, normalizeExpandedSnippetFlowNodes, decorateSnippetFlowEdgeData, isSnippetChildFlowNode } from '../nodeRegistry'
import { validateWorkflowConnection, validateWorkflowDraft, normalizeWorkflowConnection } from '../workflowValidator'
import {
  buildEdgeInputBindingData,
  rewriteInputReference,
  sanitizeInputKey,
  uniqueInputKeyForTarget,
} from '../workflowInputBindings'
import { buildPromptConfigPatch, readPromptSections } from '../workflowAssetConfig'
import { layoutSelectedFlowNodes } from '../workflowUtils'
import { CANVAS_COMMANDS, listCanvasTools } from './commandRegistry'
import { createUndoStack, captureFlowSnapshot } from './undoStack'

function ok(command, data = {}) {
  return { ok: true, command, data }
}

function fail(command, message, extra = {}) {
  return { ok: false, command, error: { code: 'COMMAND_FAILED', message, ...extra } }
}

/**
 * 画布命令运行时 — UI / 快捷键 / 未来 MCP 共用入口
 */
export function createCanvasCommandRuntime(deps) {
  const undoStack = createUndoStack()
  const listeners = new Set()
  let dragSnapshotPushed = false

  const emit = (event, payload) => {
    listeners.forEach((fn) => {
      try { fn(event, payload) } catch { /* noop */ }
    })
  }

  const getFlow = () => ({
    nodes: deps.getNodes(),
    edges: deps.getEdges(),
  })

  const pushUndo = (force = false) => {
    if ((deps.readOnly && !force) || deps.isRestoring?.()) return
    const { nodes, edges } = getFlow()
    undoStack.push({ nodes, edges })
    emit('history_changed')
  }

  const applyFlow = (nodes, edges, meta = {}) => {
    deps.setNodes(nodes)
    deps.setEdges(edges)
    deps.emitChange(nodes, edges, meta)
  }

  const restoreSnapshot = (snapshot, source = 'undo') => {
    if (!snapshot) return fail('undo', '无可恢复快照')
    deps.beginRestore?.()
    try {
      applyFlow(snapshot.nodes, snapshot.edges)
      deps.setSelectedId?.(null)
      deps.emitSelectionChange?.(source)
      emit('history_changed')
      return ok(source === 'redo' ? 'redo' : 'undo')
    } finally {
      deps.endRestore?.()
    }
  }

  const patchEdgesByIds = (requestedIds, patch, command = 'patch-edges') => {
    if (deps.readOnly) return fail(command, '只读模式')
    if (!patch || typeof patch !== 'object') return fail(command, '连线更新内容无效')
    const currentEdges = deps.getEdges()
    const existing = new Set(currentEdges.map((edge) => edge.id))
    const ids = [...new Set(requestedIds || [])].filter((id) => existing.has(id))
    if (!ids.length) return fail(command, '未找到要修改的连线')

    pushUndo()
    const bindingEdge = ids.length === 1
      ? currentEdges.find((edge) => edge.id === ids[0])
      : null
    const oldKey = sanitizeInputKey(bindingEdge?.data?.inputKey || 'input')
    const safePatch = patch?.inputKey !== undefined
      ? {
        ...patch,
        inputKey: bindingEdge
          ? uniqueInputKeyForTarget(
            { edges: currentEdges },
            bindingEdge.target,
            sanitizeInputKey(patch.inputKey, oldKey),
            bindingEdge.id,
          )
          : sanitizeInputKey(patch.inputKey),
      }
      : patch

    const nextEdges = patchSelectedEdges(currentEdges, ids, safePatch)
    let nextNodes = deps.getNodes()
    if (safePatch?.inputKey !== undefined && bindingEdge) {
      const nextKey = sanitizeInputKey(safePatch.inputKey, oldKey)
      if (oldKey !== nextKey) {
        nextNodes = nextNodes.map((node) => {
          if (node.id !== bindingEdge.target) return node
          const config = node.data?.config || {}
          const sections = readPromptSections(config)
          const replaced = Object.fromEntries(
            Object.entries(sections).map(([key, value]) => [
              key,
              rewriteInputReference(value, oldKey, nextKey),
            ]),
          )
          return {
            ...node,
            data: {
              ...(node.data || {}),
              config: { ...config, ...buildPromptConfigPatch(replaced) },
            },
          }
        })
      }
    }
    applyFlow(nextNodes, nextEdges)
    return ok(command, { edgeIds: ids, patch: safePatch })
  }

  const handlers = {
    copy() {
      const payload = buildClipboardPayload(deps.getNodes(), deps.getEdges())
      deps.clipboardRef.current = payload
      deps.setCanPaste?.(!!payload)
      return payload ? ok('copy') : fail('copy', '无选中节点')
    },

    paste(_payload, opts = {}) {
      if (deps.readOnly) return fail('paste', '只读模式')
      const clip = deps.clipboardRef.current
      if (!clip) return fail('paste', '剪贴板为空')
      pushUndo()
      const pos = opts.anchor || deps.getPasteAnchor?.()
      const { nodes: pastedNodes, edges: pastedEdges } = pasteClipboardPayload(
        clip,
        deps.nextNodeId,
        pos,
      )
      if (!pastedNodes.length) return fail('paste', '粘贴失败')
      const nextNodes = [...deps.getNodes().map((n) => ({ ...n, selected: false })), ...pastedNodes]
      const nextEdges = [...deps.getEdges(), ...pastedEdges]
      applyFlow(nextNodes, nextEdges)
      deps.emitSelectionChange?.('paste')
      emit('command_executed', { command: 'paste' })
      return ok('paste', { nodeCount: pastedNodes.length })
    },

    duplicate() {
      if (deps.readOnly) return fail('duplicate', '只读模式')
      pushUndo()
      const { nodes: dupNodes, edges: dupEdges } = duplicateNodes(
        deps.getNodes(),
        deps.getEdges(),
        deps.nextNodeId,
      )
      if (!dupNodes.length) return fail('duplicate', '无选中节点')
      const nextNodes = [...deps.getNodes().map((n) => ({ ...n, selected: false })), ...dupNodes]
      const nextEdges = [...deps.getEdges(), ...dupEdges]
      applyFlow(nextNodes, nextEdges)
      deps.emitSelectionChange?.('duplicate')
      emit('command_executed', { command: 'duplicate' })
      return ok('duplicate')
    },

    'delete-selection'() {
      if (deps.readOnly) return fail('delete-selection', '只读模式')
      pushUndo()
      const result = deleteCanvasSelection(deps.getNodes(), deps.getEdges())
      applyFlow(result.nodes, result.edges)
      deps.setSelectedId?.(null)
      deps.emitSelectionChange?.('delete')
      emit('command_executed', { command: 'delete-selection' })
      return ok('delete-selection')
    },

    'clear-selection'() {
      const cleared = clearCanvasSelection(deps.getNodes(), deps.getEdges())
      deps.setNodes(cleared.nodes)
      deps.setEdges(cleared.edges)
      deps.setSelectedId?.(null)
      deps.emitSelectionChange?.('pane')
      return ok('clear-selection')
    },

    'edge-style'(lineStyle) {
      if (deps.readOnly) return fail('edge-style', '只读模式')
      const ids = getSelectedEdges(deps.getEdges()).map((e) => e.id)
      const ctx = deps.getContextMenu?.()
      const targetIds = ids.length ? ids : (ctx?.edgeId ? [ctx.edgeId] : [])
      if (!targetIds.length) return fail('edge-style', '无选中连线')
      pushUndo()
      const next = patchSelectedEdges(deps.getEdges(), targetIds, { lineStyle })
      deps.setEdges(next)
      deps.emitChange(deps.getNodes(), next)
      return ok('edge-style', { lineStyle })
    },

    'edge-animate'(animated) {
      if (deps.readOnly) return fail('edge-animate', '只读模式')
      const ids = getSelectedEdges(deps.getEdges()).map((e) => e.id)
      if (!ids.length) return fail('edge-animate', '无选中连线')
      pushUndo()
      const next = patchSelectedEdges(deps.getEdges(), ids, { animated })
      deps.setEdges(next)
      deps.emitChange(deps.getNodes(), next)
      return ok('edge-animate', { animated })
    },

    'edge-color'(strokeColor) {
      if (deps.readOnly) return fail('edge-color', '只读模式')
      const ids = getSelectedEdges(deps.getEdges()).map((e) => e.id)
      const ctx = deps.getContextMenu?.()
      const targetIds = ids.length ? ids : (ctx?.edgeId ? [ctx.edgeId] : [])
      if (!targetIds.length) return fail('edge-color', '无选中连线')
      pushUndo()
      const next = patchSelectedEdges(deps.getEdges(), targetIds, { strokeColor: strokeColor || '' })
      deps.setEdges(next)
      deps.emitChange(deps.getNodes(), next)
      return ok('edge-color', { strokeColor })
    },

    'patch-selected-edges'(patch) {
      const ids = getSelectedEdges(deps.getEdges()).map((e) => e.id)
      if (!ids.length) return fail('patch-selected-edges', '无选中连线')
      return patchEdgesByIds(ids, patch, 'patch-selected-edges')
    },

    'bring-front'() {
      if (deps.readOnly) return fail('bring-front', '只读模式')
      pushUndo()
      const ids = deps.getNodes().filter((n) => n.selected).map((n) => n.id)
      const next = bringToFront(deps.getNodes(), ids)
      applyFlow(next, deps.getEdges())
      deps.emitSelectionChange?.('select')
      return ok('bring-front')
    },

    'send-back'() {
      if (deps.readOnly) return fail('send-back', '只读模式')
      pushUndo()
      const ids = deps.getNodes().filter((n) => n.selected).map((n) => n.id)
      const next = sendToBack(deps.getNodes(), ids)
      applyFlow(next, deps.getEdges())
      deps.emitSelectionChange?.('select')
      return ok('send-back')
    },

    align(mode) {
      if (deps.readOnly) return fail('align', '只读模式')
      pushUndo()
      const next = alignSelectedNodes(deps.getNodes(), mode)
      applyFlow(next, deps.getEdges())
      deps.emitSelectionChange?.('select')
      return ok('align', { mode })
    },

    distribute(mode) {
      if (deps.readOnly) return fail('distribute', '只读模式')
      pushUndo()
      const next = distributeSelectedNodes(deps.getNodes(), mode)
      applyFlow(next, deps.getEdges())
      deps.emitSelectionChange?.('select')
      return ok('distribute', { mode })
    },

    'arrange-compact'() {
      if (deps.readOnly) return fail('arrange-compact', '只读模式')
      pushUndo()
      let next = arrangeSelectedCompact(deps.getNodes())
      next = normalizeExpandedSnippetFlowNodes(next)
      applyFlow(next, deps.getEdges())
      deps.emitSelectionChange?.('select')
      return ok('arrange-compact')
    },

    'fit-view'() {
      deps.fitView?.({ padding: 0.22, duration: 280 })
      return ok('fit-view')
    },

    'auto-layout'(preset) {
      if (deps.readOnly) return fail('auto-layout', '只读模式')
      pushUndo()
      deps.onAutoLayout?.(preset || deps.layoutPreset)
      return ok('auto-layout', { preset })
    },

    'auto-layout-selection'(preset) {
      if (deps.readOnly) return fail('auto-layout-selection', '只读模式')
      const selected = deps.getNodes().filter((n) => n.selected)
      if (!selected.length) return fail('auto-layout-selection', '无选中节点')
      if (selected.length < 2) return fail('auto-layout-selection', '至少选择 2 个节点才能布局')
      pushUndo()
      let nextNodes = layoutSelectedFlowNodes(
        deps.getNodes(),
        deps.getEdges(),
        selected,
        preset || deps.layoutPreset,
      )
      nextNodes = normalizeExpandedSnippetFlowNodes(nextNodes)
      applyFlow(nextNodes, deps.getEdges())
      deps.emitSelectionChange?.('select')
      emit('command_executed', { command: 'auto-layout-selection' })
      return ok('auto-layout-selection', { preset, nodeIds: selected.map((n) => n.id) })
    },

    'zoom-in'() {
      deps.zoomIn?.({ duration: 200 })
      return ok('zoom-in')
    },

    'zoom-out'() {
      deps.zoomOut?.({ duration: 200 })
      return ok('zoom-out')
    },

    'zoom-reset'() {
      const vp = deps.getViewport?.() || { x: 0, y: 0, zoom: 1 }
      deps.setViewport?.({ x: vp.x, y: vp.y, zoom: 1 }, { duration: 200 })
      return ok('zoom-reset')
    },

    'focus-selection'() {
      const selNodes = deps.getNodes().filter((n) => n.selected)
      const selEdges = deps.getEdges().filter((e) => e.selected)
      const ids = [
        ...selNodes.map((n) => ({ id: n.id })),
        ...selEdges.flatMap((e) => [{ id: e.source }, { id: e.target }]),
      ]
      if (ids.length) deps.fitView?.({ nodes: ids, padding: 0.35, duration: 320 })
      else deps.fitView?.({ padding: 0.22, duration: 280 })
      return ok('focus-selection')
    },

    'focus-node'({ nodeId: payloadNodeId } = {}) {
      const nodeId = payloadNodeId
        || deps.getContextMenu?.()?.nodeId
        || deps.getNodes().find((n) => n.selected)?.id
      if (!nodeId) return fail('focus-node', '无目标节点')
      const exists = deps.getNodes().some((n) => n.id === nodeId)
      if (!exists) return fail('focus-node', '节点不在画布中')
      deps.setNodes(deps.getNodes().map((n) => ({ ...n, selected: n.id === nodeId })))
      deps.setSelectedId?.(nodeId)
      deps.emitSelectionChange?.('focus-node')
      deps.fitView?.({ nodes: [{ id: nodeId }], padding: 0.45, duration: 320 })
      return ok('focus-node', { nodeId })
    },

    'select-connected'(direction) {
      const nodeId = deps.getContextMenu?.()?.nodeId
        || deps.getNodes().find((n) => n.selected)?.id
      if (!nodeId) return fail('select-connected', '无目标节点')
      const picked = selectConnectedNodes(deps.getNodes(), deps.getEdges(), nodeId, direction || 'all')
      deps.setNodes(picked.nodes)
      deps.setEdges(picked.edges)
      deps.setSelectedId?.(null)
      deps.emitSelectionChange?.('select')
      return ok('select-connected', { direction })
    },

    'select-linked-edges'() {
      const picked = selectLinkedEdges(deps.getNodes(), deps.getEdges())
      deps.setEdges(picked.edges)
      deps.emitSelectionChange?.('select')
      return ok('select-linked-edges')
    },

    'select-all-edges'() {
      const picked = selectAllEdges(deps.getNodes(), deps.getEdges())
      deps.setNodes(picked.nodes)
      deps.setEdges(picked.edges)
      deps.setSelectedId?.(null)
      deps.emitSelectionChange?.('select-all')
      return ok('select-all-edges')
    },

    'select-edge-endpoint'(which) {
      const edgeId = deps.getContextMenu?.()?.edgeId
      if (!edgeId) return fail('select-edge-endpoint', '无目标连线')
      const picked = selectEdgeEndpoints(deps.getNodes(), deps.getEdges(), edgeId, which || 'both')
      deps.setNodes(picked.nodes)
      deps.setEdges(picked.edges)
      deps.emitSelectionChange?.('select')
      return ok('select-edge-endpoint', { which })
    },

    'show-shortcuts'() {
      deps.onShowShortcuts?.()
      return ok('show-shortcuts')
    },

    'open-inspector'() {
      const nodeId = deps.getContextMenu?.()?.nodeId
        || deps.getNodes().find((n) => n.selected)?.id
      const node = deps.getNodes().find((n) => n.id === nodeId)
      if (!node) return fail('open-inspector', '无目标节点')
      deps.setSelectedId?.(node.id)
      const edgeList = deps.getEdges().filter((e) => e.selected)
      deps.onSelectionChange?.({
        nodes: [node],
        edges: edgeList,
        nodeCount: 1,
        edgeCount: edgeList.length,
        mode: edgeList.length ? 'mixed' : 'node',
      }, { source: 'click' })
      return ok('open-inspector', { nodeId: node.id })
    },

    'select-all'() {
      const picked = selectAllNodes(deps.getNodes(), deps.getEdges())
      deps.setNodes(picked.nodes)
      deps.setEdges(picked.edges)
      deps.setSelectedId?.(null)
      deps.emitSelectionChange?.('select-all')
      return ok('select-all')
    },

    undo() {
      const snap = undoStack.undo(captureFlowSnapshot(deps.getNodes(), deps.getEdges()))
      return restoreSnapshot(snap, 'undo')
    },

    redo() {
      const snap = undoStack.redo(captureFlowSnapshot(deps.getNodes(), deps.getEdges()))
      return restoreSnapshot(snap, 'redo')
    },

    'patch-node-data'({ nodeId, patch }) {
      const patchAllowed = deps.canPatchNodeData === true || deps.canPatchNodeData?.() === true
      if ((deps.readOnly && !patchAllowed) || !nodeId) return fail('patch-node-data', '无效参数')
      pushUndo(patchAllowed)
      const next = deps.getNodes().map((n) => {
        if (n.id !== nodeId) return n
        const newData = typeof patch === 'function' ? patch(n.data || {}) : { ...(n.data || {}), ...patch }
        return { ...n, data: newData }
      })
      deps.setNodes(next)
      deps.emitChange(next, deps.getEdges())
      const updated = next.find((n) => n.id === nodeId)
      if (updated) {
        const sel = summarizeCanvasSelection(next, deps.getEdges())
        deps.onSelectionChange?.({
          nodes: [updated],
          edges: sel.edges,
          nodeCount: 1,
          edgeCount: sel.edgeCount,
          mode: sel.edgeCount ? 'mixed' : 'node',
        }, { source: 'patch' })
      }
      emit('command_executed', { command: 'patch-node-data', nodeId })
      return ok('patch-node-data', { nodeId })
    },

    connect(params) {
      if (deps.readOnly) return fail('connect', '只读模式')
      const checked = validateWorkflowConnection(deps.getNodes(), deps.getEdges(), params)
      if (!checked.valid) return fail('connect', checked.message || '连线无效')
      pushUndo()
      const normalized = normalizeWorkflowConnection(deps.getNodes(), params)
      const sourceNode = deps.getNodes().find((n) => n.id === normalized.source)
      const targetNode = deps.getNodes().find((n) => n.id === normalized.target)
      const snippetScope = (
        (sourceNode && isSnippetChildFlowNode(sourceNode))
        || (targetNode && isSnippetChildFlowNode(targetNode))
      ) ? 'internal' : undefined
      const edgeData = decorateSnippetFlowEdgeData(
        normalized.sourceHandle,
        normalized.targetHandle,
        {
          lineStyle: 'bezier',
          animated: true,
          ...buildEdgeInputBindingData(deps.getNodes(), deps.getEdges(), normalized),
          ...(snippetScope ? { _snippetScope: snippetScope } : {}),
          ...(sourceNode?.data?._snippetParentId ? { _snippetParentId: sourceNode.data._snippetParentId } : {}),
          ...(targetNode?.data?._snippetParentId ? { _snippetParentId: targetNode.data._snippetParentId } : {}),
        },
      )
      const next = addEdge({
        ...normalized,
        type: 'workflowEdge',
        animated: edgeData.animated !== false,
        data: edgeData,
      }, deps.getEdges())
      deps.setEdges(next)
      deps.emitChange(deps.getNodes(), next)
      emit('command_executed', { command: 'connect' })
      return ok('connect')
    },

    reconnect({ edgeId, connection }) {
      if (deps.readOnly) return fail('reconnect', '只读模式')
      const currentEdges = deps.getEdges()
      const current = currentEdges.find((edge) => edge.id === edgeId)
      if (!current) return fail('reconnect', '原连线不存在')
      const candidate = { ...connection, id: current.id }
      const checked = validateWorkflowConnection(
        deps.getNodes(),
        currentEdges.filter((edge) => edge.id !== current.id),
        candidate,
      )
      if (!checked.valid) return fail('reconnect', checked.message || '连线无效')

      pushUndo()
      const normalized = normalizeWorkflowConnection(deps.getNodes(), candidate)
      const binding = buildEdgeInputBindingData(
        deps.getNodes(),
        currentEdges.filter((edge) => edge.id !== current.id),
        normalized,
      )
      const next = currentEdges.map((edge) => (
        edge.id === current.id
          ? {
            ...edge,
            ...normalized,
            id: current.id,
            data: {
              ...(edge.data || {}),
              ...binding,
            },
          }
          : edge
      ))
      deps.setEdges(next)
      deps.emitChange(deps.getNodes(), next)
      emit('command_executed', { command: 'reconnect', edgeId: current.id })
      return ok('reconnect', { edgeId: current.id })
    },

    'add-node'({ node, edges: extraEdges = [] }) {
      if (deps.readOnly) return fail('add-node', '只读模式')
      pushUndo()
      const nextNodes = [...deps.getNodes(), node]
      const nextEdges = [...deps.getEdges(), ...extraEdges]
      applyFlow(nextNodes, nextEdges)
      emit('command_executed', { command: 'add-node' })
      return ok('add-node', { nodeId: node.id })
    },

    'insert-subgraph'({ nodes: newNodes, edges: newEdges = [] }) {
      if (deps.readOnly) return fail('insert-subgraph', '只读模式')
      if (!newNodes?.length) return fail('insert-subgraph', '无节点')
      pushUndo()
      const cleared = deps.getNodes().map((n) => ({ ...n, selected: false }))
      const selected = newNodes.map((n) => ({ ...n, selected: true }))
      applyFlow([...cleared, ...selected], [...deps.getEdges(), ...newEdges])
      deps.emitSelectionChange?.('insert-subgraph')
      emit('command_executed', { command: 'insert-subgraph' })
      return ok('insert-subgraph', { nodeCount: newNodes.length })
    },

    'move-nodes'() {
      if (deps.readOnly) return fail('move-nodes', '只读模式')
      applyFlow(deps.getNodes(), deps.getEdges())
      deps.emitSelectionChange?.('select')
      dragSnapshotPushed = false
      emit('command_executed', { command: 'move-nodes' })
      return ok('move-nodes')
    },
  }

  return {
    execute(type, payload, opts) {
      if (!CANVAS_COMMANDS[type] && type !== 'delete') {
        return fail(type, `未知命令: ${type}`)
      }
      const key = type === 'delete' ? 'delete-selection' : type
      const handler = handlers[key]
      if (!handler) return fail(type, `未实现命令: ${type}`)
      try {
        const result = handler(payload, opts)
        if (result?.ok && CANVAS_COMMANDS[key]?.mutates) {
          emit('workflow_changed', { command: key })
        }
        return result
      } catch (e) {
        return fail(type, e?.message || String(e))
      }
    },

    patchNodeData(nodeId, patch) {
      return handlers['patch-node-data']({ nodeId, patch })
    },

    patchSelectedEdges(patch) {
      return handlers['patch-selected-edges'](patch)
    },

    patchEdges(edgeIds, patch) {
      return patchEdgesByIds(edgeIds, patch)
    },

    clearSelection() {
      return handlers['clear-selection']()
    },

    pushUndo,
    clearHistory: () => {
      undoStack.clear()
      dragSnapshotPushed = false
      emit('history_changed')
    },

    onNodeDragStart() {
      if (deps.readOnly || dragSnapshotPushed) return
      pushUndo()
      dragSnapshotPushed = true
    },

    onNodeDragStop() {
      if (deps.readOnly) return
      if (dragSnapshotPushed) {
        handlers['move-nodes']()
      }
      dragSnapshotPushed = false
    },

    undo: () => handlers.undo(),
    redo: () => handlers.redo(),
    canUndo: () => undoStack.canUndo(),
    canRedo: () => undoStack.canRedo(),

    getSnapshot() {
      const { nodes, edges } = getFlow()
      const wf = flowToWorkflow(nodes, edges, {
        id: deps.workflowMeta?.id,
        name: deps.workflowMeta?.name,
        description: deps.workflowMeta?.description,
        template_id: deps.workflowMeta?.template_id,
        preset: deps.workflowMeta?.preset,
        variables: deps.workflowMeta?.variables,
      })
      const validation = validateWorkflowDraft(wf)
      const sel = summarizeCanvasSelection(nodes, edges)
      return {
        workflow: wf,
        validation,
        selection: {
          nodes: sel.nodes,
          edges: sel.edges,
          nodeCount: sel.nodeCount,
          edgeCount: sel.edgeCount,
          mode: sel.mode,
        },
        canUndo: undoStack.canUndo(),
        canRedo: undoStack.canRedo(),
      }
    },

    listTools: listCanvasTools,

    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}
