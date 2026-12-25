/** 官方模板 / 官方组件的本地隐藏列表（从界面移除，非物理删除） */

import { persistWorkflowWorkspaceSection } from './workflowWorkspaceSync'

const STORAGE_KEY = 'winknovel:wfHiddenOfficial:v1'

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const data = raw ? JSON.parse(raw) : null
    if (!data || typeof data !== 'object') {
      return { presets: [], assets: [], nodes: [] }
    }
    return {
      presets: Array.isArray(data.presets) ? data.presets.filter(Boolean) : [],
      assets: Array.isArray(data.assets) ? data.assets.filter(Boolean) : [],
      nodes: Array.isArray(data.nodes) ? data.nodes.filter(Boolean) : [],
    }
  } catch {
    return { presets: [], assets: [], nodes: [] }
  }
}

function save(data) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
    const deleted = (() => {
      try {
        return JSON.parse(localStorage.getItem('winknovel:wfDeletedCatalogTemplates:v1') || '[]')
      } catch {
        return []
      }
    })()
    const chapterWriteModes = {}
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index) || ''
      if (!key.startsWith('wink.chapterWriteMode.')) continue
      chapterWriteModes[key.slice('wink.chapterWriteMode.'.length)] = localStorage.getItem(key) === 'workflow' ? 'workflow' : 'traditional'
    }
    persistWorkflowWorkspaceSection('preferences', {
      hidden_official: data,
      deleted_catalog_templates: Array.isArray(deleted) ? deleted : [],
      chapter_write_modes: chapterWriteModes,
    }).catch(() => {})
  } catch {
    // workspace 同步模块会统一提示保存错误
  }
}

export function getHiddenOfficialPresetIds() {
  return new Set(load().presets)
}

export function getHiddenOfficialAssetIds() {
  return new Set(load().assets)
}

export function getHiddenOfficialNodeIds() {
  return new Set(load().nodes)
}

export function hideOfficialPreset(presetId) {
  const id = String(presetId || '').trim()
  if (!id) return
  const data = load()
  if (!data.presets.includes(id)) {
    data.presets = [...data.presets, id]
    save(data)
  }
}

export function hideOfficialAsset(assetId) {
  const id = String(assetId || '').trim()
  if (!id) return
  const data = load()
  if (!data.assets.includes(id)) {
    data.assets = [...data.assets, id]
    save(data)
  }
}

export function hideOfficialNode(nodeType) {
  const id = String(nodeType || '').trim()
  if (!id) return
  const data = load()
  if (!data.nodes.includes(id)) {
    data.nodes = [...data.nodes, id]
    save(data)
  }
}

export function filterHiddenPresets(items) {
  const hidden = getHiddenOfficialPresetIds()
  return (items || []).filter((item) => item?.id && !hidden.has(item.id))
}

export function filterHiddenOfficialAssets(items) {
  const hidden = getHiddenOfficialAssetIds()
  return (items || []).filter((item) => item?.id && !hidden.has(item.id))
}

export function filterHiddenOfficialNodes(nodeTypes) {
  const hidden = getHiddenOfficialNodeIds()
  return (nodeTypes || []).filter((nodeType) => nodeType && !hidden.has(nodeType))
}

export function getHiddenOfficialCounts() {
  const data = load()
  return {
    presets: data.presets.length,
    assets: data.assets.length,
    nodes: data.nodes.length,
    total: data.presets.length + data.assets.length + data.nodes.length,
  }
}

export function restoreAllHiddenPresets() {
  const data = load()
  data.presets = []
  save(data)
}

export function restoreAllHiddenAssets() {
  const data = load()
  data.assets = []
  data.nodes = []
  save(data)
}

export function restoreAllHiddenOfficial() {
  save({ presets: [], assets: [], nodes: [] })
}
