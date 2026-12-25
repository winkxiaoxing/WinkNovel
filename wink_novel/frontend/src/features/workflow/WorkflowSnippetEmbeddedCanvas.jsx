import { useCallback, useEffect, useMemo, useRef } from 'react'
import {
  ReactFlow,
  Controls,
  ReactFlowProvider,
  addEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useUpdateNodeInternals,
} from '@xyflow/react'
import WorkflowEmbeddedNode from './WorkflowEmbeddedNode'
import WorkflowSnippetEdgeAnchor from './WorkflowSnippetEdgeAnchor'
import WorkflowEdge from './WorkflowEdge'
import { buildEdgeInputBindingData } from './workflowInputBindings'
import { flowToWorkflow, nodeMeta, workflowToFlow } from './nodeRegistry'
import { isProtectedNodeType } from './workflowBoundaryNodes'
import {
  SNIPPET_PORT_IN_ID,
  SNIPPET_PORT_OUT_ID,
  isSnippetPortType,
  prepareSnippetForEmbeddedCanvas,
  serializeSnippetFromEmbeddedCanvas,
} from './workflowSnippetUtils'
import { validateWorkflowConnection } from './workflowValidator'

const nodeTypes = {
  embeddedNode: WorkflowEmbeddedNode,
  snippetEdgeAnchor: WorkflowSnippetEdgeAnchor,
}

const edgeTypes = { workflowEdge: WorkflowEdge }

const ANCHOR_SIZE = 12
const AGENT_W = 260
const AGENT_H = 168

function decorateInnerEdge(edge) {
  const isIo = edge.source === SNIPPET_PORT_IN_ID || edge.target === SNIPPET_PORT_OUT_ID
  return {
    ...edge,
    data: {
      ...(edge.data || {}),
      edgeScope: isIo ? 'snippet-io' : 'snippet-internal',
      ioDirection: edge.source === SNIPPET_PORT_IN_ID
        ? 'in'
        : edge.target === SNIPPET_PORT_OUT_ID
          ? 'out'
          : undefined,
    },
  }
}

function snippetToFlow(snippet, previewWidth, previewHeight) {
  const prepared = prepareSnippetForEmbeddedCanvas(snippet, previewWidth, previewHeight)
  const flow = workflowToFlow({
    nodes: prepared.nodes,
    edges: prepared.edges,
  })
  return {
    nodes: flow.nodes.map((n) => {
      const nodeType = n.data?.nodeType || ''
      if (isSnippetPortType(nodeType)) {
        return {
          ...n,
          type: 'snippetEdgeAnchor',
          draggable: false,
          selectable: false,
          connectable: true,
          width: ANCHOR_SIZE,
          height: ANCHOR_SIZE,
          measured: { width: ANCHOR_SIZE, height: ANCHOR_SIZE },
          data: {
            ...n.data,
            anchorKind: nodeType === 'snippet_port_in' ? 'in' : 'out',
          },
        }
      }
      return {
        ...n,
        type: 'embeddedNode',
        width: AGENT_W,
        height: AGENT_H,
        measured: { width: AGENT_W, height: AGENT_H },
      }
    }),
    edges: flow.edges.map(decorateInnerEdge),
  }
}

function displayInnerNodeLabel(node) {
  const nodeType = node?.data?.nodeType || node?.type || ''
  return node?.data?.label || nodeMeta(nodeType)?.label || nodeType || node?.id || '节点'
}

function enrichInnerFlow(nodes, edges) {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const incoming = new Map()
  const outgoing = new Map()
  for (const edge of edges) {
    if (!edge?.source || !edge?.target) continue
    const source = byId.get(edge.source)
    const target = byId.get(edge.target)
    const sourceItem = {
      nodeId: edge.source,
      edgeId: edge.id,
      label: displayInnerNodeLabel(source),
    }
    const targetItem = {
      nodeId: edge.target,
      edgeId: edge.id,
      label: displayInnerNodeLabel(target),
    }
    incoming.set(edge.target, [...(incoming.get(edge.target) || []), sourceItem])
    outgoing.set(edge.source, [...(outgoing.get(edge.source) || []), targetItem])
  }
  return nodes.map((n) => ({
    ...n,
    data: {
      ...n.data,
      embeddedInSnippet: true,
      flowLinks: {
        inputs: incoming.get(n.id) || [],
        outputs: outgoing.get(n.id) || [],
      },
    },
  }))
}

function blockEventToParent(event) {
  event.stopPropagation()
}

function shouldBlockToParent(event) {
  const target = event.target
  if (!(target instanceof Element)) return true
  if (target.closest('.react-flow__resize-control')) return false
  if (target.closest('.wf-snippet-node-resizer-handle')) return false
  if (target.closest('.wf-snippet-embedded-canvas .react-flow__node')) return false
  if (target.closest('.wf-snippet-embedded-canvas .react-flow__edge')) return false
  if (target.closest('.wf-snippet-embedded-canvas .react-flow__handle')) return false
  if (target.closest('.wf-snippet-embedded-canvas .react-flow__pane')) return false
  return true
}

function EmbeddedNodeInternalsSync({ nodeIds, refreshKey }) {
  const updateNodeInternals = useUpdateNodeInternals()
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      nodeIds.forEach((id) => updateNodeInternals(id))
    })
    const timer = window.setTimeout(() => {
      nodeIds.forEach((id) => updateNodeInternals(id))
    }, 60)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [nodeIds, refreshKey, updateNodeInternals])
  return null
}

function SnippetCanvasInner({
  snippet,
  parentNodeId,
  readOnly = false,
  height = 200,
  previewWidth = 536,
  previewHeight = 200,
  selectedInnerNodeId = '',
  onSnippetChange,
  onInnerNodeSelect,
  onCanvasActiveChange,
}) {
  const containerRef = useRef(null)
  const draggingRef = useRef(false)
  const skipSyncRef = useRef(false)
  const seededRef = useRef(false)
  const { getNodes, getEdges, deleteElements, setViewport } = useReactFlow()

  const initial = useMemo(
    () => snippetToFlow(snippet, previewWidth, previewHeight),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [parentNodeId],
  )

  const [nodes, setNodes, onNodesChange] = useNodesState(initial.nodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState(initial.edges)

  // Only refresh internals when node geometry changes. Re-measuring during
  // viewport zoom makes embedded edge anchors drift away from their handles.
  const internalsRefreshKey = `${previewWidth}:${previewHeight}:${nodes.length}`

  const fitInnerCanvas = useCallback(() => {
    setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 0 })
  }, [setViewport])

  useEffect(() => {
    fitInnerCanvas()
  }, [fitInnerCanvas, parentNodeId, previewHeight, previewWidth])

  useEffect(() => {
    if (skipSyncRef.current) {
      skipSyncRef.current = false
      return
    }
    if (draggingRef.current) return
    const next = snippetToFlow(snippet, previewWidth, previewHeight)
    setNodes(enrichInnerFlow(
      next.nodes.map((n) => ({
        ...n,
        selected: n.id === selectedInnerNodeId,
      })),
      next.edges,
    ))
    setEdges(next.edges)
  }, [previewHeight, previewWidth, snippet, selectedInnerNodeId, setNodes, setEdges])

  useEffect(() => {
    if (seededRef.current || readOnly) return
    const prepared = prepareSnippetForEmbeddedCanvas(snippet, previewWidth, previewHeight)
    const serialized = serializeSnippetFromEmbeddedCanvas(prepared)
    const currentEdges = snippet?.edges || []
    const hasIoEdges = currentEdges.some(
      (e) => e.source === SNIPPET_PORT_IN_ID || e.target === SNIPPET_PORT_OUT_ID,
    )
    if (!hasIoEdges && prepared.edges.length > currentEdges.length) {
      seededRef.current = true
      skipSyncRef.current = true
      onSnippetChange?.(parentNodeId, serialized)
    }
  }, [onSnippetChange, parentNodeId, previewHeight, previewWidth, readOnly, snippet])

  useEffect(() => {
    seededRef.current = false
  }, [parentNodeId])

  const persistSnippet = useCallback((nextNodes, nextEdges) => {
    const wf = flowToWorkflow(nextNodes, nextEdges)
    const serialized = serializeSnippetFromEmbeddedCanvas({
      nodes: wf.nodes,
      edges: wf.edges,
    })
    skipSyncRef.current = true
    onSnippetChange?.(parentNodeId, serialized)
  }, [onSnippetChange, parentNodeId])

  const commitGraph = useCallback((nextNodes, nextEdges) => {
    const enriched = enrichInnerFlow(nextNodes, nextEdges)
    persistSnippet(enriched, nextEdges)
    return enriched
  }, [persistSnippet])

  const isDeletableNode = useCallback((node) => {
    if (!node) return false
    if (node.id === SNIPPET_PORT_IN_ID || node.id === SNIPPET_PORT_OUT_ID) return false
    if (node.type === 'snippetEdgeAnchor') return false
    const nodeType = node.data?.nodeType || node.type || ''
    return !isProtectedNodeType(nodeType) && !isSnippetPortType(nodeType)
  }, [])

  const handleNodesChange = useCallback((changes) => {
    if (readOnly) return
    const filtered = changes.filter((c) => {
      if (c.type === 'remove') {
        const node = nodes.find((n) => n.id === c.id)
        return isDeletableNode(node)
      }
      if (c.type === 'position') {
        const node = nodes.find((n) => n.id === c.id)
        if (
          node?.type === 'snippetEdgeAnchor'
          || node?.id === SNIPPET_PORT_IN_ID
          || node?.id === SNIPPET_PORT_OUT_ID
        ) {
          return false
        }
      }
      return true
    })
    if (!filtered.length) return

    if (filtered.some((c) => c.type === 'position' && c.dragging)) {
      draggingRef.current = true
    }
    onNodesChange(filtered)

    const removedIds = filtered
      .filter((c) => c.type === 'remove')
      .map((c) => c.id)
    const hasPositionEnd = filtered.some((c) => c.type === 'position' && c.dragging === false)

    if (removedIds.length) {
      draggingRef.current = false
      if (removedIds.includes(selectedInnerNodeId)) {
        onInnerNodeSelect?.(parentNodeId, '')
      }
      setEdges((eds) => {
        const nextEdges = eds.filter((e) => (
          !removedIds.includes(e.source) && !removedIds.includes(e.target)
        ))
        setNodes((nds) => commitGraph(nds, nextEdges))
        return nextEdges
      })
      return
    }

    if (hasPositionEnd) {
      draggingRef.current = false
      setEdges((eds) => {
        setNodes((nds) => commitGraph(nds, eds))
        return eds
      })
    }
  }, [
    commitGraph,
    isDeletableNode,
    nodes,
    onInnerNodeSelect,
    onNodesChange,
    parentNodeId,
    readOnly,
    selectedInnerNodeId,
    setEdges,
    setNodes,
  ])

  const handleEdgesChange = useCallback((changes) => {
    if (readOnly) return
    onEdgesChange(changes)
    if (changes.some((c) => c.type === 'remove')) {
      setEdges((eds) => {
        setNodes((nds) => commitGraph(nds, eds))
        return eds
      })
    }
  }, [commitGraph, onEdgesChange, readOnly, setEdges, setNodes])

  const handleConnect = useCallback((params) => {
    if (readOnly) return
    const checked = validateWorkflowConnection(nodes, edges, params)
    if (!checked.valid) return
    setEdges((eds) => {
      const nextEdges = addEdge(decorateInnerEdge({
        ...params,
        type: 'workflowEdge',
        animated: true,
        data: {
          lineStyle: 'bezier',
          animated: true,
          ...buildEdgeInputBindingData(nodes, eds, params),
        },
      }), eds)
      setNodes((nds) => commitGraph(nds, nextEdges))
      return nextEdges
    })
  }, [commitGraph, edges, nodes, readOnly, setEdges, setNodes])

  const handleDeleteSelection = useCallback(() => {
    if (readOnly) return
    const selectedNodes = getNodes().filter((n) => n.selected && isDeletableNode(n))
    const selectedNodeIds = new Set(selectedNodes.map((n) => n.id))
    const selectedEdges = getEdges().filter((e) => (
      e.selected || selectedNodeIds.has(e.source) || selectedNodeIds.has(e.target)
    ))
    if (!selectedNodes.length && !selectedEdges.length) return
    if (selectedNodes.some((n) => n.id === selectedInnerNodeId)) {
      onInnerNodeSelect?.(parentNodeId, '')
    }
    deleteElements({ nodes: selectedNodes, edges: selectedEdges })
    window.requestAnimationFrame(() => {
      const nds = getNodes()
      const eds = getEdges()
      setNodes(commitGraph(nds, eds))
      setEdges(eds)
    })
  }, [
    commitGraph,
    deleteElements,
    getEdges,
    getNodes,
    isDeletableNode,
    onInnerNodeSelect,
    parentNodeId,
    readOnly,
    selectedInnerNodeId,
    setEdges,
    setNodes,
  ])

  const handleNodeClick = useCallback((event, node) => {
    blockEventToParent(event)
    if (node.type === 'snippetEdgeAnchor') return
    onInnerNodeSelect?.(parentNodeId, node.id)
    setNodes((nds) => nds.map((n) => ({ ...n, selected: n.id === node.id })))
    setEdges((eds) => eds.map((e) => ({ ...e, selected: false })))
  }, [onInnerNodeSelect, parentNodeId, setEdges, setNodes])

  const handleEdgeClick = useCallback((event, edge) => {
    blockEventToParent(event)
    onInnerNodeSelect?.(parentNodeId, '')
    setEdges((eds) => eds.map((e) => ({ ...e, selected: e.id === edge.id })))
    setNodes((nds) => nds.map((n) => ({ ...n, selected: false })))
  }, [onInnerNodeSelect, parentNodeId, setEdges, setNodes])

  const handlePaneClick = useCallback((event) => {
    blockEventToParent(event)
    onInnerNodeSelect?.(parentNodeId, '')
    setNodes((nds) => nds.map((n) => ({ ...n, selected: false })))
    setEdges((eds) => eds.map((e) => ({ ...e, selected: false })))
  }, [onInnerNodeSelect, parentNodeId, setEdges, setNodes])

  const handleKeyDown = useCallback((event) => {
    if (readOnly) return
    if (event.key !== 'Delete' && event.key !== 'Backspace') return
    event.preventDefault()
    event.stopPropagation()
    handleDeleteSelection()
  }, [handleDeleteSelection, readOnly])

  useEffect(() => {
    if (readOnly) return undefined
    const onDocumentKeyDown = (event) => {
      const root = containerRef.current
      if (!root?.contains(event.target)) return
      if (event.key !== 'Delete' && event.key !== 'Backspace') return
      const tag = String(event.target?.tagName || '').toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || event.target?.isContentEditable) return
      event.preventDefault()
      event.stopPropagation()
      handleDeleteSelection()
    }
    document.addEventListener('keydown', onDocumentKeyDown, true)
    return () => document.removeEventListener('keydown', onDocumentKeyDown, true)
  }, [handleDeleteSelection, readOnly])

  const focusCanvas = useCallback(() => {
    containerRef.current?.focus({ preventScroll: true })
  }, [])

  const handleFocusIn = useCallback(() => {
    onCanvasActiveChange?.(true)
  }, [onCanvasActiveChange])

  const handleFocusOut = useCallback((event) => {
    if (containerRef.current?.contains(event.relatedTarget)) return
    onCanvasActiveChange?.(false)
  }, [onCanvasActiveChange])

  const agentCount = nodes.filter((n) => n.type === 'embeddedNode').length

  if (!agentCount) {
    return (
      <div className="wf-snippet-embedded-canvas wf-snippet-embedded-canvas--empty nodrag" style={{ height }}>
        <span>空流程</span>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className="wf-snippet-embedded-canvas"
      style={{ height }}
      tabIndex={readOnly ? -1 : 0}
      role="application"
      aria-label="片段内嵌画布"
      onMouseDown={(e) => {
        if (shouldBlockToParent(e)) blockEventToParent(e)
        onCanvasActiveChange?.(true)
        focusCanvas()
      }}
      onPointerDown={(e) => {
        if (shouldBlockToParent(e)) blockEventToParent(e)
      }}
      onPointerEnter={() => onCanvasActiveChange?.(true)}
      onPointerLeave={() => onCanvasActiveChange?.(false)}
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={handleKeyDown}
      onFocus={focusCanvas}
      onFocusCapture={handleFocusIn}
      onBlurCapture={handleFocusOut}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onConnect={handleConnect}
        onNodeClick={handleNodeClick}
        onEdgeClick={handleEdgeClick}
        onPaneClick={handlePaneClick}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        elementsSelectable={!readOnly}
        edgesFocusable={!readOnly}
        elevateNodesOnSelect={false}
        panOnDrag={[1, 2]}
        panActivationKeyCode="Space"
        panOnScroll={false}
        preventScrolling
        zoomOnScroll={!readOnly}
        zoomOnPinch={!readOnly}
        zoomOnDoubleClick={false}
        selectionOnDrag={false}
        selectNodesOnDrag={false}
        deleteKeyCode={null}
        multiSelectionKeyCode={null}
        connectionRadius={24}
        proOptions={{ hideAttribution: true }}
        minZoom={0.55}
        maxZoom={1.35}
        nodeOrigin={[0, 0]}
        defaultEdgeOptions={{ type: 'workflowEdge', animated: true }}
      >
        <EmbeddedNodeInternalsSync
          nodeIds={nodes.map((n) => n.id)}
          refreshKey={internalsRefreshKey}
        />
        <Controls
          showInteractive={false}
          position="bottom-right"
          className="wf-snippet-embedded-controls"
        />
      </ReactFlow>
    </div>
  )
}

export default function WorkflowSnippetEmbeddedCanvas(props) {
  return (
    <ReactFlowProvider>
      <SnippetCanvasInner {...props} />
    </ReactFlowProvider>
  )
}

export function snippetInnerNodeToInspectorNode(parentNode, innerNode) {
  if (!parentNode || !innerNode) return null
  const meta = nodeMeta(innerNode.type) || {}
  return {
    id: innerNode.id,
    data: {
      nodeType: innerNode.type,
      label: innerNode.data?.label || meta.label || innerNode.type,
      config: innerNode.config || {},
      _snippetInner: true,
      _snippetParentId: parentNode.id,
      _snippetParentLabel: parentNode.data?.label || parentNode.label || '流程片段',
    },
  }
}
