import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getGatewayInfo } from '../../api'
import { ModelPickerField } from '../../components/ModelPickerModal'
import { subscribeLlmConfigChanged } from '../../llmConfigEvents'
import { getInjectionSchemaForNodeType } from './agentInjectionSchema'
import { nodeMeta, NODE_LAYERS, NODE_CATEGORIES, NODE_TYPES } from './nodeRegistry'
import { isProtectedNodeType } from './workflowBoundaryNodes'
import { readCreativePrompt } from './workflowAssetConfig'
import WorkflowPromptSectionsField from './WorkflowPromptSectionsField'
import { INPUT_PORT_META } from './workflowPromptCatalog'
import WorkflowInspectorSection from './WorkflowInspectorSection'
import WorkflowEdgeInspector from './WorkflowEdgeInspector'
import { IconChevronLeft } from './WorkflowIcons'
import { COPY } from './workflowCopy'
import WorkflowSnippetInspectorPanel from './WorkflowSnippetInspectorPanel'
import { formatInputReference, sanitizeInputKey } from './workflowInputBindings'
import {
  GLOBAL_VARIABLES,
  VISIBLE_GLOBAL_VARIABLE_KEYS,
  clampPastPlotSummariesWindow,
  clampRecentChaptersWindow,
  getEnabledGlobalVariables,
  normalizeGlobalVariableKeys,
} from './workflowGlobalVariables'

const START_SYSTEM_INPUTS = [
  {
    key: 'novel_name',
    label: '小说名',
    icon: '▣',
    desc: '运行工作流时由当前小说环境自动填充，通用流水线不可手动配置。',
  },
  {
    key: 'chapter_number',
    label: '章节号',
    icon: '№',
    desc: '运行工作流时由当前章节环境自动填充，决定本次上下文读取范围。',
  },
]

function ContextPortRow({ portKey, meta, tag = '输入', showCode = false }) {
  const info = meta || INPUT_PORT_META[portKey] || {}
  return (
    <div className="wf-ctx-port-row">
      <span className="wf-ctx-port-icon">{info.icon || '•'}</span>
      <div className="wf-ctx-port-main">
        <strong>{info.label || portKey}</strong>
        {showCode && portKey && info.label !== portKey && (
          <code className="wf-ctx-port-code">{portKey}</code>
        )}
        {!showCode && portKey && info.label !== portKey && (
          <code className="wf-ctx-port-code wf-ctx-port-code--hover">{portKey}</code>
        )}
        {info.desc && <span>{info.desc}</span>}
      </div>
      <span className={`wf-io-var-tag ${tag === '输出' ? 'is-output' : ''}`}>{tag}</span>
    </div>
  )
}

function LocalInputBindingCard({ link, readOnly, onPatch }) {
  const [labelDraft, setLabelDraft] = useState(link.inputLabel || '')
  const [keyDraft, setKeyDraft] = useState(link.inputKey || 'input')

  useEffect(() => {
    setLabelDraft(link.inputLabel || '')
  }, [link.inputLabel])

  useEffect(() => {
    setKeyDraft(link.inputKey || 'input')
  }, [link.inputKey])

  const commitLabel = () => {
    const next = labelDraft.trim()
    if (next === String(link.inputLabel || '').trim()) return
    onPatch?.({ inputLabel: next })
  }

  const commitKey = () => {
    const next = sanitizeInputKey(keyDraft, link.inputKey || 'input')
    setKeyDraft(next)
    if (next === link.inputKey) return
    onPatch?.({ inputKey: next })
  }

  return (
    <article className="wf-local-input-card">
      <header className="wf-local-input-card-head">
        <span className="wf-local-input-card-icon" aria-hidden>→</span>
        <div>
          <strong>{link.sourceLabel}</strong>
          <span>{link.sourcePortLabel} → {link.targetPortLabel}</span>
        </div>
        <span className="wf-io-var-tag">局部</span>
      </header>

      <div className="wf-local-input-fields">
        <label className="wf-local-input-field">
          <span>显示名称 <em>说明该输入的用途</em></span>
          <input
            type="text"
            maxLength={80}
            value={labelDraft}
            disabled={readOnly}
            placeholder="例如：正文初稿"
            onChange={(event) => setLabelDraft(event.target.value)}
            onBlur={commitLabel}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
            }}
          />
        </label>
        <label className="wf-local-input-field">
          <span>引用变量 <em>修改后同步更新 Prompt 引用</em></span>
          <span className="wf-local-input-key-control">
            <code>inputs.</code>
            <input
              type="text"
              maxLength={64}
              value={keyDraft}
              disabled={readOnly}
              placeholder="draft"
              onChange={(event) => setKeyDraft(event.target.value.replace(/[^a-zA-Z0-9_]/g, ''))}
              onBlur={commitKey}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
            />
          </span>
        </label>
      </div>

      <div className="wf-local-input-reference">
        <span>输入说明中可直接引用</span>
        <code>{formatInputReference(keyDraft || link.inputKey || 'input')}</code>
      </div>
    </article>
  )
}

function GlobalVariableRow({
  variable,
  enabled,
  readOnly,
  count,
  disabledReason = '',
  onDisabledClick,
  onToggle,
  onCountChange,
  maxCount,
}) {
  const isDisabled = !!readOnly
  return (
    <div
      className={`wf-injection-row wf-injection-row--rich wf-global-var-row ${enabled ? 'is-on' : 'is-off'} ${disabledReason ? 'is-disabled-by-start' : ''}`}
      onKeyDown={(event) => {
        if (!disabledReason || (event.key !== 'Enter' && event.key !== ' ')) return
        event.preventDefault()
        onDisabledClick?.(disabledReason, event)
      }}
    >
      <label
        className="wf-injection-toggle"
        title={disabledReason || undefined}
        onPointerDown={(event) => {
          if (!disabledReason || isDisabled) return
          event.preventDefault()
          event.stopPropagation()
          onDisabledClick?.(disabledReason, event)
        }}
      >
        <input
          type="checkbox"
          checked={enabled}
          disabled={isDisabled || !!disabledReason}
          onChange={(e) => {
            if (disabledReason) return
            onToggle?.(variable.key, e.target.checked)
          }}
        />
        <span className="wf-injection-toggle-ui" />
      </label>
      <div className="wf-injection-row-main">
        <strong>{variable.icon} {variable.label}</strong>
        <span>{disabledReason || variable.desc}</span>
        <code className="wf-injection-key">{variable.key}</code>
      </div>
      <div className="wf-injection-row-meta">
        {enabled && <span className="wf-io-var-tag is-global">全局</span>}
        {variable.hasCount && enabled && (
          <label className="wf-injection-count">
            <input
              type="number"
              min={variable.min ?? 0}
              max={maxCount ?? variable.max ?? 20}
              value={count ?? variable.defaultCount ?? 1}
              disabled={readOnly}
              onChange={(e) => onCountChange?.(
                variable.countKey,
                Math.max(
                  variable.min ?? 1,
                  Math.min(maxCount ?? variable.max ?? 20, Number(e.target.value) || variable.defaultCount || 1),
                ),
              )}
            />
            <span>{variable.countLabel || '条'}</span>
          </label>
        )}
      </div>
    </div>
  )
}

function InjectionFieldRow({ field, config, readOnly, onPatch, onPatchEnabled }) {
  const countKey = `inj_${field.key}`
  const enabledKey = `inj_enabled_${field.key}`
  const count = config?.[countKey] ?? field.defaultCount
  const enabled = config?.[enabledKey] !== false

  return (
    <div className={`wf-injection-row wf-injection-row--rich ${enabled ? 'is-on' : 'is-off'}`}>
      <label className="wf-injection-toggle">
        <input
          type="checkbox"
          checked={enabled}
          disabled={readOnly}
          onChange={(e) => onPatchEnabled?.(enabledKey, e.target.checked)}
        />
        <span className="wf-injection-toggle-ui" />
      </label>
      <div className="wf-injection-row-main">
        <strong>{field.label}</strong>
        {field.desc && <span>{field.desc}</span>}
        <code className="wf-injection-key">{field.key}</code>
      </div>
      <div className="wf-injection-row-meta">
        {field.required && <span className="wf-io-var-tag">必填</span>}
        {field.hasCount && enabled && (
          <label className="wf-injection-count">
            <input
              type="number"
              min={field.min ?? 0}
              max={field.max ?? 20}
              value={count}
              disabled={readOnly}
              onChange={(e) => onPatch?.(countKey, Number(e.target.value))}
            />
            <span>{field.countLabel || '条'}</span>
          </label>
        )}
      </div>
    </div>
  )
}

function collapseDeltaRunLogs(logs = []) {
  const rows = []
  let deltaCount = 0
  let deltaChars = 0
  let firstDelta = null
  let lastDelta = null
  const flush = () => {
    if (!deltaCount) return
    rows.push({
      ...(lastDelta || firstDelta || {}),
      type: 'stream',
      message: `流式输出 ${deltaCount} 段 · ${deltaChars} 字`,
      delta_count: deltaCount,
      delta_chars: deltaChars,
    })
    deltaCount = 0
    deltaChars = 0
    firstDelta = null
    lastDelta = null
  }
  for (const ev of logs || []) {
    if (ev?.type === 'delta') {
      firstDelta ||= ev
      lastDelta = ev
      deltaCount += 1
      deltaChars += String(ev.delta || '').length
      continue
    }
    flush()
    rows.push(ev)
  }
  flush()
  return rows
}

export default function WorkflowNodeInspector({
  selectedNode,
  workflow = null,
  snippetLibraryPreview = null,
  workflowLibraryPreview = null,
  readOnly = false,
  previewMode = false,
  selectionCount = 0,
  edgeCount = 0,
  edgeLineStyle = 'bezier',
  edgeLineStyleMixed = false,
  edgeAnimated = true,
  edgeAnimateMixed = false,
  edgeStrokeColor = '',
  edgeColorMixed = false,
  edgeStrokeWidth = 0,
  edgeWidthMixed = false,
  edgeDashStyle = 'solid',
  edgeDashMixed = false,
  edgeStrokeOpacity = 0,
  edgeOpacityMixed = false,
  edgeSmoothRadius = 12,
  edgeRadiusMixed = false,
  edgeShowArrow = true,
  edgeArrowMixed = false,
  edgeAnimSpeed = 'normal',
  edgeAnimSpeedMixed = false,
  edgeLabel = '',
  edgeLabelMixed = false,
  onPatchEdges,
  onPatchInputBinding,
  className = '',
  runLogs = [],
  onPatchConfig,
  onPatchConfigBundle,
  onPatchLabel,
  onOpenWorkflowInWorkbench,
  onClose,
}) {
  const [tab, setTab] = useState('config')
  const [inferenceOpen, setInferenceOpen] = useState(false)
  const [gatewayInfo, setGatewayInfo] = useState(null)
  const [fieldToast, setFieldToast] = useState(null)
  const fieldToastTimerRef = useRef(null)
  const fieldFadeTimerRef = useRef(null)
  const inspectorRootRef = useRef(null)
  const effectiveReadOnly = readOnly || previewMode
  const rootClass = `wf-inspector ${previewMode ? 'wf-inspector--preview' : ''} ${className}`.trim()
  const displayRunLogs = useMemo(() => collapseDeltaRunLogs(runLogs), [runLogs])

  useEffect(() => {
    setTab('config')
  }, [selectedNode?.id, snippetLibraryPreview?.id, workflowLibraryPreview?.id])

  useEffect(() => () => {
    if (fieldToastTimerRef.current) window.clearTimeout(fieldToastTimerRef.current)
    if (fieldFadeTimerRef.current) window.clearTimeout(fieldFadeTimerRef.current)
  }, [])

  useEffect(() => {
    getGatewayInfo()
      .then((res) => setGatewayInfo(res?.data || null))
      .catch(() => setGatewayInfo(null))
  }, [])

  useEffect(() => subscribeLlmConfigChanged((detail) => {
    // 全局 Agent 变更不影响本页网关目录；目录同步优先用事件载荷
    if (detail?.reason === 'global-agent-models') return
    if (detail?.gatewayInfo) {
      setGatewayInfo(detail.gatewayInfo)
      return
    }
    if (detail?.reason === 'catalog-sync') return
    getGatewayInfo()
      .then((res) => setGatewayInfo(res?.data || null))
      .catch(() => { /* keep previous */ })
  }), [])

  const showFieldToast = (message, event) => {
    if (!message) return
    if (fieldToastTimerRef.current) window.clearTimeout(fieldToastTimerRef.current)
    if (fieldFadeTimerRef.current) window.clearTimeout(fieldFadeTimerRef.current)
    const x = typeof event?.clientX === 'number' ? event.clientX : window.innerWidth - 220
    const y = typeof event?.clientY === 'number' ? event.clientY : 160
    setFieldToast({ message, x, y, key: Date.now(), phase: 'in' })
    fieldToastTimerRef.current = window.setTimeout(() => {
      setFieldToast((prev) => (prev ? { ...prev, phase: 'out' } : null))
      fieldFadeTimerRef.current = window.setTimeout(() => {
        setFieldToast(null)
        fieldFadeTimerRef.current = null
      }, 320)
      fieldToastTimerRef.current = null
    }, 1000)
  }

  const snippetContext = useMemo(() => {
    if (selectedNode?.data?._snippetInner) return null
    if (selectedNode?.data?.nodeType === 'snippet') {
      const cfg = selectedNode.data?.config || {}
      const blockSource = cfg.sourceType === 'workflow'
        ? { templateId: cfg.templateId || '', isOfficial: !!cfg.isOfficial }
        : null
      return {
        snippet: selectedNode.data?.snippet || {},
        title: selectedNode.data?.label,
        description: cfg.description || '',
        blockSource,
        onTitleChange: (v) => onPatchLabel?.(selectedNode.id, v),
        onDescriptionChange: (v) => onPatchConfig?.(selectedNode.id, 'description', v),
        fromLibrary: false,
      }
    }
    return null
  }, [selectedNode, onPatchLabel, onPatchConfig])

  const snippetLibraryPreviewMode = !!snippetLibraryPreview && !selectedNode
  const workflowLibraryPreviewMode = !!workflowLibraryPreview && !selectedNode
  const libraryPreviewTabs = [
    ['config', '创作配置'],
    ['inputs', '输入数据'],
    ['outputs', '输出数据'],
  ]

  const nodeType = selectedNode?.data?.nodeType || ''
  const meta = useMemo(() => nodeMeta(nodeType) || {}, [nodeType])
  const config = useMemo(
    () => selectedNode?.data?.config || {},
    [selectedNode?.data?.config],
  )
  const functionDefinition = config.function_definition || meta.functionDefinition || {}
  const layerColor = NODE_LAYERS[meta.layer]?.color || '#7c3aed'
  const layerLabel = isProtectedNodeType(nodeType) ? '流程边界' : (NODE_LAYERS[meta.layer]?.label || '')
  const isAgent = !!meta.agent
  const temperature = config.temperature ?? 0.7
  const maxTokens = config.max_tokens ?? 4000
  const injectionSchema = getInjectionSchemaForNodeType(nodeType)
  const isSnippetInner = !!selectedNode?.data?._snippetInner
  const startNode = useMemo(
    () => (workflow?.nodes || []).find((n) => n.type === 'start') || null,
    [workflow?.nodes],
  )
  const startConfig = useMemo(() => ({
    ...(NODE_TYPES.start?.defaultConfig || {}),
    ...(startNode?.config || {}),
    ...(startNode?.data?.config || {}),
  }), [startNode])
  const startEnabledGlobals = useMemo(
    () => getEnabledGlobalVariables(nodeType === 'start' ? config : startConfig),
    [nodeType, config, startConfig],
  )
  const startEnabledGlobalKeys = useMemo(
    () => startEnabledGlobals.map((item) => item.key),
    [startEnabledGlobals],
  )
  const visibleGlobalVariables = useMemo(
    () => VISIBLE_GLOBAL_VARIABLE_KEYS
      .map((key) => GLOBAL_VARIABLES.find((item) => item.key === key))
      .filter(Boolean),
    [],
  )
  const startRecentChaptersWindow = clampRecentChaptersWindow(startConfig.recent_chapters_window)
  const startPastPlotSummariesWindow = clampPastPlotSummariesWindow(
    startConfig.past_plot_summaries_window,
  )
  const nodeGlobalKeys = useMemo(() => {
    if (nodeType === 'start') return normalizeGlobalVariableKeys(config.context_fields)
    return normalizeGlobalVariableKeys(config.context_fields, meta.defaultConfig?.context_fields || startEnabledGlobalKeys)
      .filter((key) => startEnabledGlobalKeys.includes(key))
  }, [nodeType, config.context_fields, meta.defaultConfig, startEnabledGlobalKeys])
  const localInputLinks = useMemo(() => {
    if (!selectedNode?.id) return []
    const isInner = !!selectedNode?.data?._snippetInner
    const parentId = selectedNode?.data?._snippetParentId
    let nodes = []
    let edges = []
    if (isInner && parentId && workflow) {
      const parent = (workflow.nodes || []).find((n) => n.id === parentId)
      nodes = parent?.snippet?.nodes || []
      edges = (parent?.snippet?.edges || []).filter((e) => e.target === selectedNode.id)
    } else if (workflow) {
      nodes = workflow.nodes || []
      edges = (workflow.edges || []).filter((e) => e.target === selectedNode.id)
    }
    return edges.map((edge) => {
      const source = nodes.find((n) => n.id === edge.source)
      if (source?.type === 'start') return null
      const sourceMeta = nodeMeta(source?.type) || {}
      const targetPort = edge.targetHandle || edge.target_handle || meta.inputs?.[0] || 'in'
      const sourcePort = edge.sourceHandle || edge.source_handle || sourceMeta.outputs?.[0] || 'out'
      const portMeta = INPUT_PORT_META[targetPort] || {}
      return {
        id: edge.id,
        parentId: isInner ? parentId : '',
        targetNodeId: selectedNode.id,
        sourceLabel: source?.data?.label || sourceMeta.label || edge.source,
        sourcePortLabel: sourceMeta.outputLabels?.[sourcePort] || INPUT_PORT_META[sourcePort]?.label || sourcePort,
        targetPortLabel: portMeta.label || targetPort,
        inputKey: sanitizeInputKey(
          edge.data?.inputKey
          || source?.config?.output_slot
          || source?.data?.config?.output_slot
          || sourcePort
          || 'input',
        ),
        inputLabel: edge.data?.inputLabel || source?.data?.label || sourceMeta.label || edge.source,
      }
    }).filter(Boolean)
  }, [workflow, selectedNode?.id, selectedNode?.data?._snippetInner, selectedNode?.data?._snippetParentId, meta.inputs])
  const localOutputLinks = useMemo(() => {
    if (!selectedNode?.id) return []
    const isInner = !!selectedNode?.data?._snippetInner
    const parentId = selectedNode?.data?._snippetParentId
    let nodes = []
    let edges = []
    if (isInner && parentId && workflow) {
      const parent = (workflow.nodes || []).find((n) => n.id === parentId)
      nodes = parent?.snippet?.nodes || []
      edges = (parent?.snippet?.edges || []).filter((e) => e.source === selectedNode.id)
    } else if (workflow) {
      nodes = workflow.nodes || []
      edges = (workflow.edges || []).filter((e) => e.source === selectedNode.id)
    }
    return edges.map((edge) => {
      const target = nodes.find((n) => n.id === edge.target)
      const targetMeta = nodeMeta(target?.type) || {}
      const sourcePort = edge.sourceHandle || edge.source_handle || meta.outputs?.[0] || 'out'
      const targetPort = edge.targetHandle || edge.target_handle || targetMeta.inputs?.[0] || 'in'
      const portMeta = INPUT_PORT_META[targetPort] || {}
      return {
        id: edge.id,
        targetLabel: target?.data?.label || targetMeta.label || edge.target,
        sourcePortLabel: meta.outputLabels?.[sourcePort] || INPUT_PORT_META[sourcePort]?.label || sourcePort,
        targetPortLabel: portMeta.label || targetPort,
      }
    })
  }, [workflow, selectedNode?.id, selectedNode?.data?._snippetInner, selectedNode?.data?._snippetParentId, meta.outputs, meta.outputLabels])

  const patch = (key, value) => {
    if (!selectedNode?.id || effectiveReadOnly) return
    onPatchConfig?.(selectedNode.id, key, value)
  }

  const patchGlobalVariable = (key, enabled) => {
    const current = nodeType === 'start'
      ? normalizeGlobalVariableKeys(config.context_fields)
      : normalizeGlobalVariableKeys(config.context_fields, meta.defaultConfig?.context_fields || startEnabledGlobalKeys)
    const next = enabled
      ? [...current, key]
      : current.filter((item) => item !== key)
    patch('context_fields', normalizeGlobalVariableKeys(next, []).filter((item) => (
      nodeType === 'start' || startEnabledGlobalKeys.includes(item)
    )))
  }

  const patchPromptBundle = (bundle) => {
    if (!selectedNode?.id || !bundle || effectiveReadOnly) return
    if (onPatchConfigBundle) {
      onPatchConfigBundle(selectedNode.id, bundle)
      return
    }
    Object.entries(bundle).forEach(([key, value]) => {
      onPatchConfig?.(selectedNode.id, key, value)
    })
  }

  const modelSummary = config.model_override
    ? '节点自定义模型'
    : (meta?.agent ? `${meta.agent} · 全局默认配置` : '全局默认配置')
  const promptSummary = config.prompt_preset_label
    || (readCreativePrompt(config) ? '已配置节点提示词' : '未填写')
  // 只要选中了连线（含与节点混合选中），右侧优先显示连线编辑面板
  if (edgeCount > 0 && !snippetLibraryPreview && !workflowLibraryPreview) {
    return (
      <WorkflowEdgeInspector
        className={previewMode ? 'wf-inspector--preview' : ''}
        edgeCount={edgeCount}
        nodeCount={selectionCount}
        readOnly={effectiveReadOnly}
        lineStyle={edgeLineStyle}
        lineStyleMixed={edgeLineStyleMixed}
        animated={edgeAnimated}
        animateMixed={edgeAnimateMixed}
        strokeColor={edgeStrokeColor}
        colorMixed={edgeColorMixed}
        strokeWidth={edgeStrokeWidth}
        widthMixed={edgeWidthMixed}
        dashStyle={edgeDashStyle}
        dashMixed={edgeDashMixed}
        strokeOpacity={edgeStrokeOpacity}
        opacityMixed={edgeOpacityMixed}
        smoothStepRadius={edgeSmoothRadius}
        radiusMixed={edgeRadiusMixed}
        showArrow={edgeShowArrow}
        arrowMixed={edgeArrowMixed}
        animSpeed={edgeAnimSpeed}
        animSpeedMixed={edgeAnimSpeedMixed}
        edgeLabel={edgeLabel}
        labelMixed={edgeLabelMixed}
        onPatch={onPatchEdges}
        onClose={onClose}
      />
    )
  }

  if (!selectedNode && selectionCount > 1) {
    return (
      <aside className={`${rootClass} wf-inspector--multi`}>
        {onClose && (
          <button type="button" className="wf-inspector-close" onClick={onClose} aria-label="关闭">
            <IconChevronLeft size={18} />
          </button>
        )}
        <div className="wf-inspector-empty-inner">
          <div className="wf-inspector-empty-icon">▢</div>
          <p>已选中 {selectionCount} 个节点</p>
          <span>可框选或按住 Ctrl 多选，一起拖动、对齐或按 Delete 删除。左键单击单个节点可打开配置。</span>
        </div>
      </aside>
    )
  }

  if (workflowLibraryPreviewMode) {
    const wfSnippet = {
      nodes: workflowLibraryPreview.nodes || [],
      edges: workflowLibraryPreview.edges || [],
    }
    const wfBlockSource = {
      templateId: workflowLibraryPreview.id,
      isOfficial: !!workflowLibraryPreview.isOfficial,
    }
    const openPrefetched = onOpenWorkflowInWorkbench && workflowLibraryPreview?.id
      ? () => onOpenWorkflowInWorkbench(
        workflowLibraryPreview.id,
        workflowLibraryPreview.name || workflowLibraryPreview.id,
        {
          prefetched: {
            id: workflowLibraryPreview.id,
            name: workflowLibraryPreview.name,
            description: workflowLibraryPreview.description,
            nodes: workflowLibraryPreview.nodes,
            edges: workflowLibraryPreview.edges,
            isOfficial: workflowLibraryPreview.isOfficial,
          },
        },
      )
      : undefined

    return (
      <aside className={`${rootClass} wf-inspector--preview`}>
        <div className="wf-inspector-preview-banner" role="status">
          <span className="wf-inspector-preview-lock" aria-hidden>🔒</span>
          <span>只读预览</span>
          <em>拖入画布可作为组件块</em>
        </div>
        <div className="wf-inspector-header">
          {onClose && (
            <button type="button" className="wf-inspector-close" onClick={onClose} aria-label="关闭">
              <IconChevronLeft size={18} />
            </button>
          )}
          <div className="wf-inspector-tabs">
            {libraryPreviewTabs.map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`wf-inspector-tab ${tab === id ? 'is-active' : ''}`}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {tab === 'config' && (
          <div className="wf-inspector-scroll-wrap is-preview">
            <div className="wf-inspector-preview-overlay" aria-hidden>
              <span className="wf-inspector-preview-watermark">只读预览</span>
            </div>
            <WorkflowSnippetInspectorPanel
              tab="config"
              snippet={wfSnippet}
              title={workflowLibraryPreview.name}
              description={workflowLibraryPreview.description || ''}
              blockSource={wfBlockSource}
              readOnly
              previewMode
              libraryPreview
              hideHero={false}
              loading={!!workflowLibraryPreview.loading}
              onOpenInWorkbench={openPrefetched}
            />
          </div>
        )}
        {tab === 'outputs' && (
          <WorkflowSnippetInspectorPanel
            tab="vars"
            snippet={wfSnippet}
            title={workflowLibraryPreview.name}
            description={workflowLibraryPreview.description || ''}
            blockSource={wfBlockSource}
            readOnly
            previewMode
            libraryPreview
          />
        )}
        {tab === 'inputs' && (
          <div className="wf-inspector-scroll-wrap is-preview">
            <div className="wf-inspector-body">
              <p className="wf-inspector-hint">工作流组件拖入画布后可查看输入数据来源</p>
            </div>
          </div>
        )}
      </aside>
    )
  }

  if (snippetLibraryPreviewMode) {
    const snippetPreview = snippetLibraryPreview || { nodes: [], edges: [] }
    return (
      <aside className={`${rootClass} wf-inspector--preview`}>
        <div className="wf-inspector-preview-banner" role="status">
          <span className="wf-inspector-preview-lock" aria-hidden>🔒</span>
          <span>只读预览</span>
          <em>拖入画布后可编辑配置</em>
        </div>
        <div className="wf-inspector-header">
          {onClose && (
            <button type="button" className="wf-inspector-close" onClick={onClose} aria-label="关闭">
              <IconChevronLeft size={18} />
            </button>
          )}
          <div className="wf-inspector-tabs">
            {libraryPreviewTabs.map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`wf-inspector-tab ${tab === id ? 'is-active' : ''}`}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {tab === 'config' && (
          <div className="wf-inspector-scroll-wrap is-preview">
            <div className="wf-inspector-preview-overlay" aria-hidden>
              <span className="wf-inspector-preview-watermark">只读预览</span>
            </div>
            <WorkflowSnippetInspectorPanel
              tab="config"
              snippet={snippetPreview}
              title={snippetPreview.name}
              description={snippetPreview.description || ''}
              readOnly
              previewMode
              libraryPreview
              hideHero={false}
            />
          </div>
        )}
        {tab === 'outputs' && (
          <WorkflowSnippetInspectorPanel
            tab="vars"
            snippet={snippetPreview}
            title={snippetPreview.name}
            description={snippetPreview.description || ''}
            readOnly
            previewMode
            libraryPreview
          />
        )}
        {tab === 'inputs' && (
          <div className="wf-inspector-scroll-wrap is-preview">
            <div className="wf-inspector-body">
              <p className="wf-inspector-hint">流程片段拖入画布后可查看输入数据来源</p>
            </div>
          </div>
        )}
      </aside>
    )
  }

  if (snippetContext) {
    return (
      <aside className={`${rootClass} wf-inspector--snippet-node`}>
        <div className="wf-inspector-header">
          {onClose && (
            <button type="button" className="wf-inspector-close" onClick={onClose} aria-label="关闭">
              <IconChevronLeft size={18} />
            </button>
          )}
          <div className="wf-inspector-tabs">
            {[
              ['config', '创作配置'],
              ['outputs', '输出数据'],
              ['log', '执行日志'],
            ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`wf-inspector-tab ${tab === id ? 'is-active' : ''}`}
                onClick={() => setTab(id)}
              >
                {label}
                {id === 'log' && displayRunLogs.length > 0 && (
                  <span className="wf-inspector-tab-badge">{displayRunLogs.length}</span>
                )}
              </button>
            ))}
          </div>
        </div>
        <div className="wf-inspector-scroll-wrap">
          <WorkflowSnippetInspectorPanel
            tab={tab === 'outputs' ? 'vars' : tab}
            snippet={snippetContext.snippet}
            title={snippetContext.title}
            description={snippetContext.description}
            blockSource={snippetContext.blockSource}
            readOnly={effectiveReadOnly}
            previewMode={false}
            libraryPreview={false}
            hideHero={false}
            runLogs={displayRunLogs}
            onTitleChange={snippetContext.onTitleChange}
            onDescriptionChange={snippetContext.onDescriptionChange}
          />
        </div>
      </aside>
    )
  }

  if (!selectedNode) {
    return (
      <aside className={`${rootClass} wf-inspector--empty`}>
        {onClose && (
          <button type="button" className="wf-inspector-close" onClick={onClose} aria-label="关闭">
            <IconChevronLeft size={18} />
          </button>
        )}
        <div className="wf-inspector-empty-inner">
          <div className="wf-inspector-empty-icon">✎</div>
          <p>Agent 配置</p>
          <span>选择画布中的创作节点，在此编辑职责说明、创作指令与输入输出</span>
        </div>
      </aside>
    )
  }

  const inspectorTabs = previewMode
    ? [
      ['config', '创作配置'],
      ['inputs', '输入数据'],
      ['outputs', '输出数据'],
    ]
    : [
      ['config', '创作配置'],
      ['inputs', '输入数据'],
      ['outputs', '输出数据'],
      ['log', '执行日志'],
    ]

  return (
    <aside className={rootClass} ref={inspectorRootRef}>
      {previewMode && (
        <div className="wf-inspector-preview-banner" role="status">
          <span className="wf-inspector-preview-lock" aria-hidden>🔒</span>
          <span>只读预览</span>
          <em>拖入画布后可编辑配置</em>
        </div>
      )}
      <div className="wf-inspector-header">
        {onClose && (
          <button type="button" className="wf-inspector-close" onClick={onClose} aria-label="关闭面板">
            <IconChevronLeft size={18} />
          </button>
        )}
        <div className="wf-inspector-tabs">
          {inspectorTabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`wf-inspector-tab ${tab === id ? 'is-active' : ''}`}
              onClick={() => setTab(id)}
            >
              {label}
              {id === 'log' && displayRunLogs.length > 0 && (
                <span className="wf-inspector-tab-badge">{displayRunLogs.length}</span>
              )}
            </button>
          ))}
        </div>
      </div>
      {fieldToast && createPortal(
        <div
          key={fieldToast.key}
          className={`wf-field-click-toast ${fieldToast.phase === 'out' ? 'is-fading' : ''}`}
          style={{ left: fieldToast.x, top: fieldToast.y }}
          role="status"
        >
          <span className="wf-field-click-toast-icon" aria-hidden>!</span>
          <span className="wf-field-click-toast-text">{fieldToast.message}</span>
        </div>,
        document.body,
      )}

      {tab === 'config' && (
        <div className={`wf-inspector-scroll-wrap ${previewMode ? 'is-preview' : ''}`}>
          {previewMode && (
            <div className="wf-inspector-preview-overlay" aria-hidden>
              <span className="wf-inspector-preview-watermark">只读预览</span>
            </div>
          )}
          <div className="wf-inspector-body">
          <div className="wf-inspector-hero" style={{ '--wf-node-accent': layerColor }}>
            <span className="wf-inspector-node-icon">{meta.icon || '•'}</span>
            <div className="wf-inspector-hero-text">
              <div className="wf-inspector-hero-badges">
                {selectedNode.data?._snippetInner && (
                  <span className="wf-inspector-snippet-crumb">
                    {selectedNode.data?._snippetParentLabel || '流程片段'}
                  </span>
                )}
                {layerLabel && <span className="wf-inspector-layer-badge">{layerLabel}</span>}
                {isProtectedNodeType(nodeType) && (
                  <span className="wf-inspector-protected-badge">不可删除</span>
                )}
                {meta.category && (
                  <span className="wf-inspector-cat-badge">
                    {NODE_CATEGORIES[meta.category]?.label || meta.category}
                  </span>
                )}
              </div>
              <div className="wf-inspector-node-title">{selectedNode.data?.label || meta.label}</div>
              <div className="wf-inspector-node-desc">{meta.description}</div>
            </div>
          </div>

          {functionDefinition.objective && (
            <WorkflowInspectorSection
              sectionId="function-definition"
              defaultOpen
              summary="官方功能定义与验收标准"
            >
              <div className="wf-field wf-field--light">
                <span>服务目标</span>
                <div className="wf-field-readonly">{functionDefinition.objective}</div>
              </div>
              <div className="wf-field wf-field--light">
                <span>事实边界</span>
                <div className="wf-field-readonly">{functionDefinition.fact_boundary || '不得无依据改变已确认事实'}</div>
              </div>
              <div className="wf-field wf-field--light">
                <span>成功判据</span>
                <div className="wf-field-readonly">
                  {(functionDefinition.success_criteria || []).map((item) => `• ${item}`).join('\n') || '按节点任务完整交付'}
                </div>
              </div>
              <div className="wf-field wf-field--light">
                <span>交付要求</span>
                <div className="wf-field-readonly">{functionDefinition.output_contract || '按节点说明交付'}</div>
              </div>
            </WorkflowInspectorSection>
          )}

          {/* —— 1. 创作配置（默认展开） —— */}
          <WorkflowInspectorSection sectionId="basic" defaultOpen summary={selectedNode.data?.label || meta.label}>
            <label className="wf-field wf-field--light">
              <span>节点名称</span>
              <input
                type="text"
                value={selectedNode.data?.label || meta.label || ''}
                disabled={effectiveReadOnly}
                onChange={(e) => onPatchLabel?.(selectedNode.id, e.target.value)}
              />
            </label>
            {meta.step && (
              <div className="wf-field wf-field--light">
                <span>工作流步骤</span>
                <div className="wf-field-readonly"><code>{meta.step}</code></div>
              </div>
            )}
            {nodeType === 'recent_chapters' && (
              <label className="wf-field wf-field--light">
                <span>近章窗口（章数）</span>
                <input
                  type="number"
                  min={1}
                  max={3}
                  value={config.window ?? 3}
                  disabled={effectiveReadOnly}
                  onChange={(e) => patch('window', clampRecentChaptersWindow(e.target.value))}
                />
              </label>
            )}
            {nodeType === 'style_samples' && (
              <label className="wf-field wf-field--light">
                <span>风格样本文本（最多 30000 字符）</span>
                <textarea
                  rows={14}
                  maxLength={30000}
                  value={config.sample_text || ''}
                  disabled={effectiveReadOnly}
                  placeholder="粘贴同一目标风格下的若干正文片段。建议选择具有代表性的叙述、对白和场景，删除章节标题、作者说明及无关广告。"
                  onChange={(e) => patch('sample_text', e.target.value)}
                />
                <small>{String(config.sample_text || '').length} / 30000；样本只发送给与本节点直接相连的节点。</small>
              </label>
            )}
            {nodeType === 'text_input' && (
              <>
                <label className="wf-field wf-field--light">
                  <span>输入名称</span>
                  <input
                    type="text"
                    value={config.input_label || '长文本输入'}
                    disabled={effectiveReadOnly}
                    onChange={(e) => patch('input_label', e.target.value)}
                  />
                </label>
                <label className="wf-field wf-field--light">
                  <span>输入文本（最多 100000 字符）</span>
                  <textarea
                    rows={14}
                    maxLength={100000}
                    value={config.input_text || ''}
                    disabled={effectiveReadOnly}
                    placeholder="粘贴需要改编、分析或转换的原文。该内容只会发送给与本节点相连的下游节点。"
                    onChange={(e) => patch('input_text', e.target.value)}
                  />
                  <small>{String(config.input_text || '').length} / 100000；文本只沿局部连线传递。</small>
                </label>
              </>
            )}
            {nodeType === 'loop' && (
              <label className="wf-field wf-field--light">
                <span>最大重写次数</span>
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={config.max_attempts ?? 2}
                  disabled={effectiveReadOnly}
                  onChange={(e) => patch('max_attempts', Number(e.target.value))}
                />
              </label>
            )}
            {nodeType === 'gate' && (
              <label className="wf-field wf-field--light">
                <span>暂停提示</span>
                <textarea
                  rows={3}
                  value={config.message || ''}
                  disabled={effectiveReadOnly}
                  onChange={(e) => patch('message', e.target.value)}
                />
              </label>
            )}
            {nodeType === 'condition' && (
              <div className="wf-field-grid">
                <label className="wf-field wf-field--light">
                  <span>判断字段</span>
                  <input
                    value={config.field || 'verdict'}
                    disabled={effectiveReadOnly}
                    onChange={(e) => patch('field', e.target.value)}
                  />
                </label>
                <label className="wf-field wf-field--light">
                  <span>通过值</span>
                  <input
                    value={config.pass_value || 'pass'}
                    disabled={effectiveReadOnly}
                    onChange={(e) => patch('pass_value', e.target.value)}
                  />
                </label>
              </div>
            )}
          </WorkflowInspectorSection>

          {nodeType === 'start' && (
            <div className="wf-inspector-hint wf-inspector-hint--callout">
              「开始」会执行系统上下文程序，把当前小说状态组装成全局变量。
              这里开启的变量，才会出现在中间节点的全局输入配置中。
            </div>
          )}
          {nodeType === 'end' && (
            <div className="wf-inspector-hint wf-inspector-hint--callout">
              「结束」会接收直接上游节点输出，并按写回策略覆盖写入当前章节正文。建议上游连接「编辑 Agent」的整合结果。
            </div>
          )}

          {/* —— 2. 高级参数（默认折叠，降低技术权重） —— */}
          <WorkflowInspectorSection
            sectionId="model"
            empty={!isAgent}
            defaultOpen={false}
            summary={modelSummary}
          >
            <div className="wf-inspector-model-card">
              <div className="wf-inspector-model-agent">
                <span>关联 Agent</span>
                <strong>{meta.agent}</strong>
              </div>
              <label className="wf-field wf-field--light">
                <span>推理模型</span>
                <ModelPickerField
                  id={`wf-node-model-${selectedNode.id}`}
                  value={config.model_override || ''}
                  onChange={(v) => patch('model_override', v)}
                  gatewayInfo={gatewayInfo}
                  disabled={effectiveReadOnly}
                  placeholder="全局默认配置"
                  clearable
                  title="选择节点模型"
                />
              </label>
              <div className={`wf-inspector-nested-fold ${inferenceOpen ? 'is-open' : ''}`}>
                <button
                  type="button"
                  className="wf-inspector-nested-fold-head"
                  onClick={() => setInferenceOpen((v) => !v)}
                  aria-expanded={inferenceOpen}
                >
                  <span>{COPY.inferenceParams}</span>
                  <span className="wf-inspector-nested-fold-summary">
                    {COPY.creativity} {temperature} · {COPY.outputLimit} {maxTokens}
                  </span>
                </button>
                {inferenceOpen && (
                  <div className="wf-inspector-nested-fold-body">
                    <label className="wf-field wf-field--light wf-field--slider">
                      <span className="wf-slider-head">
                        {COPY.creativity}
                        <em>{temperature}</em>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.1}
                        value={temperature}
                        disabled={effectiveReadOnly}
                        onChange={(e) => patch('temperature', Number(e.target.value))}
                      />
                    </label>
                    <label className="wf-field wf-field--light">
                      <span>{COPY.outputLimit}</span>
                      <input
                        type="number"
                        min={500}
                        max={16000}
                        step={500}
                        value={maxTokens}
                        disabled={effectiveReadOnly}
                        onChange={(e) => patch('max_tokens', Number(e.target.value))}
                      />
                    </label>
                  </div>
                )}
              </div>
            </div>
          </WorkflowInspectorSection>

          {/* —— 3. 节点提示词（Agent 默认展开） —— */}
          <WorkflowInspectorSection
            sectionId="prompt"
            empty={!isAgent}
            defaultOpen={isAgent}
            summary={promptSummary}
          >
            <WorkflowPromptSectionsField
              config={config}
              disabled={effectiveReadOnly}
              onPatch={patchPromptBundle}
              inputVariables={localInputLinks.map((link) => ({
                key: link.inputKey,
                label: link.inputLabel,
                reference: formatInputReference(link.inputKey),
              }))}
              expandSubtitle={selectedNode.data?.label || meta.label}
              expandIcon={meta.icon || '✎'}
              inspectorRootRef={inspectorRootRef}
            />
          </WorkflowInspectorSection>

          </div>
        </div>
      )}

      {tab === 'inputs' && (
        <div className={`wf-inspector-scroll-wrap ${previewMode ? 'is-preview' : ''}`}>
          {previewMode && (
            <div className="wf-inspector-preview-overlay" aria-hidden>
              <span className="wf-inspector-preview-watermark">只读预览</span>
            </div>
          )}
          <div className="wf-inspector-body">

            {nodeType === 'start' && (
              <div className="wf-ctx-block">
                <div className="wf-ctx-block-title">系统输入（固定）</div>
                <div className="wf-ctx-port-list">
                  {START_SYSTEM_INPUTS.map((item) => (
                    <ContextPortRow
                      key={item.key}
                      portKey={item.key}
                      meta={item}
                      tag="系统"
                      showCode
                    />
                  ))}
                </div>
              </div>
            )}

            {nodeType !== 'start' && nodeType !== 'end' && !isSnippetInner && (
              <div className="wf-ctx-block">
                <div className="wf-ctx-block-title">全局输入（来自开始节点输出）</div>
                <p className="wf-inspector-hint">
                  选择本节点运行时要读取的上下文。未在开始节点输出中开启的变量不可选择。
                  开始节点限定最大读取范围，本节点可按需选择不超过该上限的数量。
                </p>
                <div className="wf-injection-list">
                  {visibleGlobalVariables.map((variable) => {
                    const allowedByStart = startEnabledGlobalKeys.includes(variable.key)
                    return (
                      <GlobalVariableRow
                        key={variable.key}
                        variable={variable}
                        enabled={nodeGlobalKeys.includes(variable.key)}
                        count={variable.key === 'recent_chapters'
                          ? clampRecentChaptersWindow(
                            config[variable.countKey] ?? startRecentChaptersWindow,
                            startRecentChaptersWindow,
                          )
                          : (variable.key === 'past_plot_summaries'
                            ? clampPastPlotSummariesWindow(
                              config[variable.countKey] ?? startPastPlotSummariesWindow,
                              startPastPlotSummariesWindow,
                            )
                            : config[variable.countKey])}
                        readOnly={effectiveReadOnly}
                        disabledReason={allowedByStart ? '' : `开始节点未输出「${variable.label}」`}
                        onDisabledClick={showFieldToast}
                        onToggle={patchGlobalVariable}
                        onCountChange={patch}
                        maxCount={variable.key === 'recent_chapters'
                          ? startRecentChaptersWindow
                          : (variable.key === 'past_plot_summaries'
                            ? startPastPlotSummariesWindow
                            : undefined)}
                      />
                    )
                  })}
                </div>
              </div>
            )}

            {injectionSchema && !isSnippetInner && (
              <div className="wf-ctx-block">
                <div className="wf-ctx-block-title">
                  {injectionSchema.icon} 系统注入兼容项
                </div>
                <p className="wf-inspector-hint">
                  兼容旧版 Agent 注入参数；新的上下文选择请优先使用全局输入。
                </p>
                <div className="wf-injection-list">
                  {injectionSchema.fields.map((field) => (
                    <InjectionFieldRow
                      key={field.key}
                      field={field}
                      config={config}
                      readOnly={effectiveReadOnly}
                      onPatch={patch}
                      onPatchEnabled={patch}
                    />
                  ))}
                </div>
              </div>
            )}

            {nodeType !== 'start' && (
              <div className="wf-ctx-block wf-local-input-block">
                <div className="wf-ctx-block-title">局部输入（连线传入）</div>
                <p className="wf-inspector-hint wf-inspector-hint--compact">
                  {isSnippetInner
                    ? '片段内部节点通过连线接收上游输出；可在这里设置每条输入的名称与 Prompt 引用变量。'
                    : '每条入线对应一个真实上游输出；可在这里设置名称与 Prompt 引用变量。'}
                </p>
                {localInputLinks.length > 0 ? (
                  <div className="wf-local-input-list">
                    {localInputLinks.map((link) => (
                      <LocalInputBindingCard
                        key={link.id}
                        link={link}
                        readOnly={effectiveReadOnly}
                        onPatch={(bindingPatch) => onPatchInputBinding?.({
                          edgeId: link.id,
                          parentId: link.parentId,
                          targetNodeId: link.targetNodeId,
                        }, bindingPatch)}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="wf-empty-hint wf-empty-hint--compact">暂无局部输入；连接上游节点后会自动显示</p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'outputs' && (
        <div className={`wf-inspector-scroll-wrap ${previewMode ? 'is-preview' : ''}`}>
          {previewMode && (
            <div className="wf-inspector-preview-overlay" aria-hidden>
              <span className="wf-inspector-preview-watermark">只读预览</span>
            </div>
          )}
          <div className="wf-inspector-body">
            <div className="wf-inspector-hint wf-inspector-hint--callout">
              {nodeType === 'start'
                ? '开始节点输出全局变量。这里开启的上下文，会成为所有中间节点可选择的全局输入。'
                : nodeType === 'end'
                  ? '结束节点没有继续向下游传递的变量，它负责把直接上游结果覆盖保存为当前章节正文。'
                  : '中间节点输出局部变量。只有通过连线连接到下游节点时，才会成为下游局部输入。'}
            </div>

            {nodeType === 'start' && (
              <div className="wf-ctx-block">
                <div className="wf-ctx-block-title">全局变量输出（上下文）</div>
                <div className="wf-injection-list">
                  {visibleGlobalVariables.map((variable) => (
                    <GlobalVariableRow
                      key={variable.key}
                      variable={variable}
                      enabled={nodeGlobalKeys.includes(variable.key)}
                      count={config[variable.countKey]}
                      readOnly={effectiveReadOnly}
                      onToggle={patchGlobalVariable}
                      onCountChange={patch}
                    />
                  ))}
                </div>
              </div>
            )}

            {nodeType === 'end' && (
              <div className="wf-ctx-block">
                <div className="wf-ctx-block-title">系统保存输出</div>
                <label className="wf-field wf-field--light">
                  <span>写回策略</span>
                  <select
                    value={config.write_back || 'auto'}
                    disabled={effectiveReadOnly}
                    onChange={(e) => patch('write_back', e.target.value)}
                  >
                    <option value="auto">自动写回</option>
                    <option value="false">仅保存运行记录</option>
                    <option value="true">强制写回系统</option>
                  </select>
                </label>
                <div className="wf-ctx-port-list">
                  <ContextPortRow
                    portKey="system_save"
                    meta={{
                      label: '保存到小说系统',
                      desc: '接收直接上游局部输入，以覆盖方式保存为当前章节正文。',
                      icon: '■',
                    }}
                    tag="保存"
                  />
                </div>
              </div>
            )}

            {nodeType !== 'start' && nodeType !== 'end' && (
              <div className="wf-ctx-block">
                <div className="wf-ctx-block-title">局部变量输出</div>
                <div className="wf-var-table">
                  {(meta.outputs || []).map((out) => (
                    <div key={out} className="wf-var-card">
                      <code>{meta.outputLabels?.[out] || out}</code>
                      <span>局部输出 · {meta.label}</span>
                    </div>
                  ))}
                </div>
                {!meta.outputs?.length && <p className="wf-empty-hint wf-empty-hint--compact">此节点无局部输出变量</p>}
              </div>
            )}

            {nodeType !== 'end' && (
              <div className="wf-ctx-block">
                <div className="wf-ctx-block-title">下游引用</div>
                {localOutputLinks.length > 0 ? (
                  <div className="wf-ctx-port-list">
                    {localOutputLinks.map((link) => (
                      <ContextPortRow
                        key={link.id}
                        portKey={link.sourcePortLabel}
                        meta={{
                          label: link.sourcePortLabel,
                          desc: `${link.targetLabel} · ${link.targetPortLabel}`,
                          icon: '→',
                        }}
                        tag="下游"
                      />
                    ))}
                  </div>
                ) : (
                  <p className="wf-empty-hint wf-empty-hint--compact">暂无下游引用；连接到下游节点后会自动显示</p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'log' && (
        <div className="wf-inspector-body">
          {displayRunLogs.length > 0 ? (
            <div className="wf-log-table">
              {displayRunLogs.map((ev, i) => (
                <div
                  key={`${ev.ts || i}-${ev.type}`}
                  className={`wf-log-row ${ev.type === 'error' ? 'is-error' : ev.type === 'progress' ? 'is-active' : ev.type === 'step_done' ? 'is-done' : ev.type === 'stream' ? 'is-stream' : ''}`}
                >
                  <span className="wf-log-row-type">{ev.type}</span>
                  <span className="wf-log-row-msg">{ev.message || '—'}</span>
                  <span className="wf-log-row-meta">
                    {ev.duration_ms != null && <em>{ev.duration_ms}ms</em>}
                    {ev.ts && <em>{String(ev.ts).slice(11, 19)}</em>}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="wf-log-empty">
              <p>暂无运行记录</p>
              <span>试运行或章节生成后，此节点的日志将显示在此</span>
            </div>
          )}
        </div>
      )}
    </aside>
  )
}
