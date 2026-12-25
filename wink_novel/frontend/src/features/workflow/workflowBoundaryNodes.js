/**
 * 流程边界节点 — start/end 为每个工作流的固定锚点（对齐 workflow-vision.md §四）
 */

import { COPY } from './workflowCopy.js'
import { NODE_TYPES } from './nodeRegistry.js'
import {
  DEFAULT_GLOBAL_VARIABLE_KEYS,
  DEFAULT_PAST_PLOT_SUMMARIES_WINDOW,
  MAX_RECENT_CHAPTERS_WINDOW,
  clampPastPlotSummariesWindow,
  clampRecentChaptersWindow,
  isLegacyAllGlobalVariableSelection,
  normalizeGlobalVariableKeys,
} from './workflowGlobalVariables.js'

export const PROTECTED_NODE_TYPES = new Set(['start', 'end'])
export const START_NODE_ID = 'n_start'
export const END_NODE_ID = 'n_end'

export function isProtectedNodeType(nodeType) {
  return PROTECTED_NODE_TYPES.has(nodeType)
}

export function isProtectedNode(node) {
  return isProtectedNodeType(node?.type || node?.data?.nodeType)
}

/** 节点库可拖入的内置「流程节点」列表（已停用，恒为空）。 */
export const PALETTE_BUILTIN_NODES = []

/**
 * 已退役、不再作为可添加「流程节点」出现的类型。
 * 类型定义仍保留在 NODE_TYPES，旧工作流 / 官方模板 / Agent 预设可继续加载执行。
 * 开始/结束不在此列（画布锚点，由 ensureWorkflowBoundaryNodes 管理）。
 */
export const RETIRED_PALETTE_NODE_TYPES = new Set([
  'block_outline',
  'write',
  'transform_agent',
  'character_agent',
  'judge_agent',
  'editor_agent',
  'logic_check',
  'refine',
  'state_update',
  'scene_context',
  'gate',
  'condition',
  'loop',
  'snippet',
  'chapter_plan',
  'recent_chapters',
  'world_state',
  'user_hint',
  'style_samples',
  'text_input',
  'snapshot',
])

/** 仍注册于 NODE_TYPES、可加载旧模板，但不在节点库展示 */
export const LEGACY_HIDDEN_NODE_TYPES = new Set([
  'snapshot',
])

export function isPaletteBuiltinNode(nodeType) {
  return PALETTE_BUILTIN_NODES.includes(nodeType)
}

export function isRetiredPaletteNodeType(nodeType) {
  const id = String(nodeType || '').trim()
  if (!id || isProtectedNodeType(id)) return false
  return RETIRED_PALETTE_NODE_TYPES.has(id)
}

export function createBlankWorkflow(overrides = {}) {
  const startConfig = {
    ...(NODE_TYPES.start?.defaultConfig || {}),
    recent_chapters_window: MAX_RECENT_CHAPTERS_WINDOW,
    past_plot_summaries_window: DEFAULT_PAST_PLOT_SUMMARIES_WINDOW,
  }
  return {
    id: 'custom_blank',
    name: COPY.blankStrategy,
    description: '从空白画布开始搭建',
    scope: 'chapter',
    version: 1,
    content_type: 'custom',
    preset: false,
    nodes: [
      {
        id: START_NODE_ID,
        type: 'start',
        position: { x: 80, y: 220 },
        config: startConfig,
      },
      {
        id: END_NODE_ID,
        type: 'end',
        position: { x: 560, y: 220 },
        config: { write_back: 'auto' },
      },
    ],
    edges: [],
    ...overrides,
  }
}

/** 确保工作流含 start/end；缺失时自动补全（旧模板兼容） */
export function ensureWorkflowBoundaryNodes(workflow) {
  if (!workflow) return workflow
  let migrated = false
  const nodes = [...(workflow.nodes || [])].map((node) => {
    if (node?.type !== 'start') return node
    const cfg = node.config || {}
    const dataCfg = node.data?.config || {}
    const selected = Array.isArray(cfg.context_fields)
      ? cfg.context_fields
      : dataCfg.context_fields
    const shouldMigrate = !Array.isArray(selected) || isLegacyAllGlobalVariableSelection(selected)
    if (!shouldMigrate) return node
    migrated = true
    const nextConfig = {
      ...(NODE_TYPES.start?.defaultConfig || {}),
      ...cfg,
      context_fields: DEFAULT_GLOBAL_VARIABLE_KEYS,
    }
    const nextDataConfig = node.data?.config
      ? {
        ...node.data.config,
        context_fields: DEFAULT_GLOBAL_VARIABLE_KEYS,
      }
      : undefined
    return {
      ...node,
      config: nextConfig,
      ...(nextDataConfig ? { data: { ...node.data, config: nextDataConfig } } : {}),
    }
  })
  const sourceOnlyNodeIds = new Set(
    nodes
      .filter((node) => {
        const nodeType = node?.data?.nodeType || node?.type || ''
        return nodeType === 'start' || nodeType === 'style_samples' || nodeType === 'text_input'
      })
      .map((node) => String(node.id)),
  )
  const rawEdges = workflow.edges || []
  const edges = rawEdges.filter((edge) => !sourceOnlyNodeIds.has(String(edge?.target || '')))
  if (edges.length !== rawEdges.length) migrated = true
  let changed = migrated

  if (!nodes.some((n) => n.type === 'start')) {
    const startConfig = {
      ...(NODE_TYPES.start?.defaultConfig || {}),
      recent_chapters_window: MAX_RECENT_CHAPTERS_WINDOW,
      past_plot_summaries_window: DEFAULT_PAST_PLOT_SUMMARIES_WINDOW,
    }
    const minX = nodes.length
      ? Math.min(...nodes.map((n) => n.position?.x ?? 0))
      : 80
    nodes.unshift({
      id: START_NODE_ID,
      type: 'start',
      position: { x: Math.max(40, minX - 300), y: 220 },
      config: startConfig,
    })
    changed = true
  }
  if (!nodes.some((n) => n.type === 'end')) {
    const maxX = nodes.length
      ? Math.max(...nodes.map((n) => (n.position?.x ?? 0) + 260))
      : 560
    nodes.push({
      id: END_NODE_ID,
      type: 'end',
      position: { x: maxX + 40, y: 220 },
      config: { write_back: 'auto' },
    })
    changed = true
  }

  return changed ? { ...workflow, nodes, edges } : workflow
}

export function normalizeWorkflowGlobalInputs(workflow) {
  if (!workflow) return workflow
  const start = (workflow.nodes || []).find((node) => node.type === 'start')
  const startKeys = normalizeGlobalVariableKeys(start?.config?.context_fields, DEFAULT_GLOBAL_VARIABLE_KEYS)
  const startSet = new Set(startKeys)
  const startRecentWindow = clampRecentChaptersWindow(start?.config?.recent_chapters_window)
  const startSummaryWindow = clampPastPlotSummariesWindow(
    start?.config?.past_plot_summaries_window,
  )
  let changed = false
  const nodes = (workflow.nodes || []).map((node) => {
    const cfg = node.config || {}
    const nextFields = Array.isArray(cfg.context_fields)
      ? normalizeGlobalVariableKeys(cfg.context_fields, []).filter((key) => startSet.has(key))
      : null
    const nextRecentWindow = node.type === 'start'
      ? startRecentWindow
      : (cfg.recent_chapters_window == null
        ? null
        : clampRecentChaptersWindow(cfg.recent_chapters_window, startRecentWindow))
    const nextSummaryWindow = node.type === 'start'
      ? startSummaryWindow
      : (cfg.past_plot_summaries_window == null
        ? null
        : clampPastPlotSummariesWindow(
          cfg.past_plot_summaries_window,
          startSummaryWindow,
        ))
    const fieldsUnchanged = nextFields == null || (
      nextFields.length === cfg.context_fields.length
      && nextFields.every((key, index) => key === cfg.context_fields[index])
    )
    const windowUnchanged = nextRecentWindow == null || nextRecentWindow === cfg.recent_chapters_window
    const summaryWindowUnchanged = nextSummaryWindow == null
      || nextSummaryWindow === cfg.past_plot_summaries_window
    if (fieldsUnchanged && windowUnchanged && summaryWindowUnchanged) {
      return node
    }
    changed = true
    return {
      ...node,
      config: {
        ...cfg,
        ...(nextFields == null ? {} : { context_fields: nextFields }),
        ...(nextRecentWindow == null ? {} : { recent_chapters_window: nextRecentWindow }),
        ...(nextSummaryWindow == null ? {} : {
          past_plot_summaries_window: nextSummaryWindow,
        }),
      },
    }
  })
  return changed ? { ...workflow, nodes } : workflow
}
