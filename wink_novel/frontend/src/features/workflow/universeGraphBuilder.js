/**
 * 宇宙图谱数据聚合 — 把小说 / 工作流 / 分组 / 资产聚合为一张创作资产网络
 * 纯前端聚合（无后端 /universe/graph 时的落地方案，见 NOVELOS_EXECUTION_PLAN 阶段 2.3）
 */
import { getChapterWorkflow, listNovels } from '../../api'
import { fetchWorkflowAssets } from './workflowAssetsStore'
import { getWorkflowGroups } from './workflowGroupsStore'
import { ASSET_ROOT_GROUPS, inferAssetRootGroup } from './workflowAssetRootGroups'
import { inferWorkflowRootGroup } from './workflowFunctionMeta'

const MAX_NOVEL_BINDINGS = 16

export const UNIVERSE_NODE_TYPES = {
  core: { label: 'Novel Core', radius: 34 },
  novel: { label: '小说', radius: 20 },
  workflow: { label: '工作流', radius: 16 },
  group: { label: '分组', radius: 12 },
  asset: { label: '资产', radius: 9 },
}

function novelDisplayName(n) {
  return String(n?.display_name || n?.name || '') || '未命名小说'
}

function novelProgress(n) {
  const done = Number(n?.completed_chapters) || 0
  const total = Number(n?.config?.chapters) || 0
  return {
    done,
    total,
    ratio: total > 0 ? Math.min(1, done / total) : 0,
  }
}

/** 纯函数建图，方便测试与复用 */
export function buildUniverseGraph({ novels = [], templates = {}, assets = [], groups = null, bindings = {} }) {
  const nodes = []
  const edges = []
  const nodeIds = new Set()

  const addNode = (node) => {
    if (nodeIds.has(node.id)) return
    nodeIds.add(node.id)
    nodes.push(node)
  }
  const addEdge = (source, target, relation) => {
    if (!nodeIds.has(source) || !nodeIds.has(target)) return
    edges.push({ id: `${source}->${target}:${relation}`, source, target, relation })
  }

  addNode({
    id: 'core',
    type: 'core',
    label: 'Novel Core',
    sub: 'AI 创作中枢',
    ref: null,
  })

  for (const g of ASSET_ROOT_GROUPS) {
    addNode({
      id: `fn:${g.id}`,
      type: 'function',
      label: g.label,
      sub: g.description,
      ref: g.id,
      color: g.color,
      icon: g.icon,
      rootGroup: g.id,
    })
    addEdge('core', `fn:${g.id}`, 'clusters')
  }

  const groupData = groups || getWorkflowGroups()
  const usedGroupIds = new Set(Object.values(groupData.assignments || {}))
  for (const g of groupData.groups || []) {
    if (!usedGroupIds.has(g.id)) continue
    addNode({
      id: `grp:${g.id}`,
      type: 'group',
      label: g.name,
      sub: '创作分组',
      ref: g.id,
      color: g.color,
    })
    addEdge('core', `grp:${g.id}`, 'organizes')
  }

  const presets = templates.presets || []
  const custom = templates.custom || []
  for (const t of [...custom, ...presets]) {
    const isPreset = presets.some((p) => p.id === t.id)
    const rootGroup = inferWorkflowRootGroup(t)
    const fnHub = `fn:${rootGroup}`
    addNode({
      id: `wf:${t.id}`,
      type: 'workflow',
      label: t.name || t.id,
      sub: `${t.node_count ?? 0} 节点 · ${isPreset ? '官方' : '自定义'}`,
      ref: t.id,
      preset: isPreset,
      nodeCount: Number(t.node_count) || 0,
      description: t.description || '',
      rootGroup,
      color: ASSET_ROOT_GROUPS.find((g) => g.id === rootGroup)?.color,
    })
    const gid = groupData.assignments?.[t.id]
    if (gid && nodeIds.has(`grp:${gid}`)) {
      addEdge(`grp:${gid}`, `wf:${t.id}`, 'contains')
    }
    if (nodeIds.has(fnHub)) {
      addEdge(fnHub, `wf:${t.id}`, 'powers')
    } else {
      addEdge('core', `wf:${t.id}`, 'powers')
    }
  }

  const templateIds = new Set([...presets, ...custom].map((t) => t.id))
  for (const n of novels) {
    const name = novelDisplayName(n)
    const progress = novelProgress(n)
    addNode({
      id: `novel:${n?.name || name}`,
      type: 'novel',
      label: name,
      sub: progress.total
        ? `${progress.done}/${progress.total} 章 · ${Math.round(progress.ratio * 100)}%`
        : `${progress.done} 章`,
      ref: n?.name || name,
      progress,
      theme: n?.config?.theme || '',
      genre: n?.config?.type || '',
    })
    addEdge('core', `novel:${n?.name || name}`, 'creates')

    const bound = bindings[n?.name]
    const boundId = bound?.template_id || bound?.id
    if (boundId && templateIds.has(boundId)) {
      addEdge(`novel:${n?.name || name}`, `wf:${boundId}`, 'drives')
    }
  }

  for (const a of assets) {
    const root = inferAssetRootGroup(a)
    addNode({
      id: `asset:${a.id}`,
      type: 'asset',
      label: a.name || '未命名资产',
      sub: root.label || a.nodeType || '创作资产',
      ref: a.id,
      nodeType: a.nodeType,
      rootGroup: root.id,
      favorite: !!a.favorite,
    })
    // 资产按可注入节点类型挂到包含该类型的工作流上（限自定义，避免边爆炸）
    let attached = false
    for (const t of custom) {
      if (!a.nodeType) break
      const wfNode = `wf:${t.id}`
      if (nodeIds.has(wfNode) && (t.tags || []).includes(a.nodeType)) {
        addEdge(wfNode, `asset:${a.id}`, 'fuels')
        attached = true
        break
      }
    }
    const fnHub = `fn:${root.id}`
    if (!attached && nodeIds.has(fnHub)) {
      addEdge(fnHub, `asset:${a.id}`, 'stores')
    } else if (!attached) {
      addEdge('core', `asset:${a.id}`, 'stores')
    }
  }

  return {
    nodes,
    edges,
    stats: {
      novels: novels.length,
      workflows: presets.length + custom.length,
      assets: assets.length,
      edges: edges.length,
    },
  }
}

/** 拉取全部宇宙数据（优先后端 API，失败则前端聚合） */
export async function loadUniverseData(templates) {
  try {
    const { getUniverseGraph } = await import('../../api')
    const res = await getUniverseGraph()
    const payload = res?.data
    if (payload?.nodes?.length) {
      return {
        nodes: payload.nodes,
        edges: payload.edges || [],
        stats: payload.meta || {},
      }
    }
  } catch {
    // fallback to client aggregation
  }

  const [novelsRes, assetsRes] = await Promise.allSettled([
    listNovels(),
    fetchWorkflowAssets(),
  ])
  const novels = novelsRes.status === 'fulfilled' ? (novelsRes.value?.data?.novels || []) : []
  const assets = assetsRes.status === 'fulfilled' ? (assetsRes.value || []) : []

  const bindings = {}
  const targets = novels.slice(0, MAX_NOVEL_BINDINGS)
  const bindingResults = await Promise.allSettled(
    targets.map((n) => getChapterWorkflow(n?.name)),
  )
  bindingResults.forEach((res, i) => {
    if (res.status === 'fulfilled' && res.value?.data?.workflow) {
      bindings[targets[i]?.name] = res.value.data.workflow
    }
  })

  return buildUniverseGraph({ novels, templates, assets, bindings })
}
