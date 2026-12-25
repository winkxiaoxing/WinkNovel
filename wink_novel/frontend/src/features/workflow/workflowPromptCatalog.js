/** 工作流节点 → 系统提示词来源映射 */

import {
  getPromptAgentMapping,
  getPromptProjectFile,
  getRefinePromptPreset,
  getWriterPromptPreset,
  listPromptProjectFiles,
  listPromptProjects,
  listRefinePromptPresets,
  listWriterPromptPresets,
} from '../../api'
import { readCreativePrompt } from './workflowAssetConfig'
import { fetchOfficialAssets, inferAssetRootGroup, resolveOfficialAsset } from './workflowAssetMeta'
import { fetchWorkflowAssets } from './workflowAssetsStore'

export const NODE_PROMPT_SOURCE = {
  write: { kind: 'writer', label: '写作提示词库' },
  refine: { kind: 'refine', label: '润色提示词库' },
  block_outline: { kind: 'project', agentKey: 'block_outline', label: '块纲提示词工程' },
  logic_check: { kind: 'project', agentKey: 'quality_check', label: '检验提示词工程' },
  state_update: { kind: 'project', agentKey: 'state_update', label: '状态更新提示词工程' },
}

export const INPUT_PORT_META = {
  plan: { label: '章节规划', desc: '章节卡 / 块纲，来自规划类上游节点', icon: '📋' },
  context: { label: '近章正文', desc: '前 N 章已定稿正文（存在总长度上限）', icon: '📚' },
  state: { label: '世界状态', desc: '实体、伏笔与世界观快照', icon: '🌍' },
  hint: { label: '用户指令', desc: '本次写作的补充要求', icon: '💬' },
  body: { label: '正文内容', desc: '上游写作或润色产出的正文', icon: '✍' },
  verdict: { label: '检验结果', desc: '逻辑检验节点的判定输出', icon: '🔍' },
}

export function getPromptSourceForNodeType(nodeType) {
  return NODE_PROMPT_SOURCE[nodeType] || null
}

function displayName(filename) {
  return String(filename || '').replace(/\.md$/i, '')
}

async function loadWriterPresets() {
  const res = await listWriterPromptPresets()
  const presets = res?.data?.presets || []
  return presets.map((p) => ({
    id: p.filename,
    kind: 'writer',
    label: displayName(p.filename),
    meta: p.active ? '当前启用' : '',
    group: p.group_name || '写作提示词',
  }))
}

async function loadRefinePresets() {
  const res = await listRefinePromptPresets()
  const presets = res?.data?.presets || []
  return presets.map((p) => ({
    id: p.filename,
    kind: 'refine',
    label: displayName(p.filename),
    meta: p.active ? '当前启用' : '',
    group: '润色提示词',
  }))
}

async function loadProjectPresets(agentKey) {
  const [projectsRes, mappingRes] = await Promise.all([
    listPromptProjects(),
    getPromptAgentMapping(),
  ])
  const projects = projectsRes?.data?.projects || []
  const mapping = mappingRes?.data?.mapping || {}
  const projectId = mapping[agentKey]
  if (!projectId) return []
  const project = projects.find((p) => p.id === projectId)
  if (!project) return []
  const filesRes = await listPromptProjectFiles(projectId)
  const fileList = filesRes?.data?.files || []
  return fileList.map((f) => {
    const key = typeof f === 'string' ? f : f.key || f.id || f.name
    return {
      id: `${projectId}::${key}`,
      kind: 'project',
      label: displayName(key),
      meta: project.name || projectId,
      group: project.name || '提示词工程',
      projectId,
      fileKey: key,
    }
  })
}

async function loadAssetPresets(nodeType) {
  const [assets, official] = await Promise.all([
    fetchWorkflowAssets(),
    fetchOfficialAssets().catch(() => []),
  ])
  const merged = [...official, ...assets]
  return merged
    .filter((a) => {
      if (a.nodeType !== nodeType) return false
      return !!readCreativePrompt(a.config)
    })
    .map((a) => {
      const root = inferAssetRootGroup(a)
      const isOfficial = a.isOfficial || a.source === 'official'
      return {
        id: isOfficial ? `official:${a.id}` : `asset:${a.id}`,
        kind: 'asset',
        label: a.name,
        meta: isOfficial ? '官方' : root.label,
        group: '创作资产',
        assetId: a.id,
        isOfficial,
      }
    })
}

/** 拉取节点可用的系统提示词列表 */
export async function listPromptOptionsForNode(nodeType) {
  const source = getPromptSourceForNodeType(nodeType)
  const groups = []
  try {
    const assets = await loadAssetPresets(nodeType)
    if (assets.length) {
      groups.push({ id: 'assets', label: '创作资产', items: assets })
    }
    if (source?.kind === 'writer') {
      const items = await loadWriterPresets()
      if (items.length) groups.push({ id: 'writer', label: source.label, items })
    } else if (source?.kind === 'refine') {
      const items = await loadRefinePresets()
      if (items.length) groups.push({ id: 'refine', label: source.label, items })
    } else if (source?.kind === 'project') {
      const items = await loadProjectPresets(source.agentKey)
      if (items.length) groups.push({ id: 'project', label: source.label, items })
    }
  } catch {
    // ignore — picker shows empty
  }
  return groups
}

/** 选中项后加载提示词正文（再拆分为 input system 与 task user） */
export async function resolvePromptContent(item) {
  if (!item) return { creative: '' }
  if (item.kind === 'writer') {
    const res = await getWriterPromptPreset(item.id)
    return { creative: res?.data?.content || '' }
  }
  if (item.kind === 'refine') {
    const res = await getRefinePromptPreset(item.id)
    return { creative: res?.data?.content || '' }
  }
  if (item.kind === 'project') {
    const res = await getPromptProjectFile(item.projectId, item.fileKey)
    return { creative: res?.data?.content || '' }
  }
  if (item.kind === 'asset') {
    if (item.isOfficial || String(item.id || '').startsWith('official:')) {
      const official = await resolveOfficialAsset(item.assetId)
      return { creative: readCreativePrompt(official?.config) }
    }
    const assets = await fetchWorkflowAssets()
    const asset = assets.find((a) => a.id === item.assetId)
    return { creative: readCreativePrompt(asset?.config) }
  }
  return { creative: '' }
}
