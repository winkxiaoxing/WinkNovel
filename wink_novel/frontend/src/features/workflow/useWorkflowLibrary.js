import { useCallback, useEffect, useMemo, useState } from 'react'
import { listWorkflowTemplates } from '../../api'
import { buildLibraryTree } from './nodeLibrarySchema'
import { fetchOfficialAssets, listOfficialAssets } from './workflowAssetMeta'
import { fetchWorkflowAssets } from './workflowAssetsStore'
import {
  getRecentAssetIds,
  getRecentSnippetIds,
} from './workflowActivityStore'
import { filterHiddenOfficialAssets, filterHiddenPresets, getHiddenOfficialNodeIds } from './workflowHiddenStore'
import { listWorkflowSnippets } from './workflowSnippetsStore'

/** 创作中心组件库与「创作组件」页共享的数据源 */
export function useWorkflowLibrary({ hiddenTick = 0 } = {}) {
  const [userAssets, setUserAssets] = useState([])
  const [officialAssets, setOfficialAssets] = useState([])
  const [snippets, setSnippets] = useState([])
  const [templates, setTemplates] = useState({ presets: [], custom: [] })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  const refreshSnippets = useCallback(() => {
    setSnippets(listWorkflowSnippets())
  }, [])

  const refresh = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const [assetList, officialList, tplRes] = await Promise.all([
        fetchWorkflowAssets().catch(() => []),
        fetchOfficialAssets().catch(() => listOfficialAssets()),
        listWorkflowTemplates().catch(() => ({ data: { presets: [], custom: [] } })),
      ])
      setUserAssets(Array.isArray(assetList) ? assetList : [])
      setOfficialAssets(Array.isArray(officialList) ? officialList : [])
      setTemplates({
        presets: filterHiddenPresets(tplRes?.data?.presets || []),
        custom: tplRes?.data?.custom || [],
      })
      refreshSnippets()
    } catch (e) {
      setLoadError(e?.message || '加载组件库失败')
    } finally {
      setLoading(false)
    }
  }, [refreshSnippets])

  useEffect(() => {
    refresh()
  }, [refresh, hiddenTick])

  const allAssets = useMemo(() => [
    ...filterHiddenOfficialAssets(officialAssets, hiddenTick),
    ...userAssets.map((a) => ({ ...a, source: 'user', isOfficial: false })),
  ], [officialAssets, userAssets, hiddenTick])

  const buildTree = useCallback(({
    contentType = 'novel_chapter',
    tab = 'all',
    query = '',
    includeAgents = true,
    includeSnippets = true,
    includeWorkflows = true,
    includeBuiltins = false,
  } = {}) => buildLibraryTree({
    contentType,
    tab,
    query,
    includeAgents,
    includeSnippets,
    includeWorkflows,
    includeBuiltins,
    assets: allAssets,
    snippets,
    presets: templates.presets,
    customWorkflows: templates.custom,
    recentAssetIds: getRecentAssetIds(12),
    recentSnippetIds: getRecentSnippetIds(12),
    hiddenNodeTypes: getHiddenOfficialNodeIds(hiddenTick),
  }), [allAssets, snippets, templates.presets, templates.custom, hiddenTick])

  const totalItemCount = useMemo(() => {
    const tree = buildTree({ tab: 'all' })
    return tree.reduce((n, sec) => n + sec.count, 0)
  }, [buildTree])

  return {
    loading,
    loadError,
    userAssets,
    allAssets,
    snippets,
    templates,
    refresh,
    refreshSnippets,
    buildTree,
    totalItemCount,
  }
}
