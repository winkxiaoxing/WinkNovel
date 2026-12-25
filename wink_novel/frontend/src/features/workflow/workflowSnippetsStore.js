/** 流程片段 — 浏览器本地存储（多 Agent 折叠块） */

import { persistWorkflowWorkspaceSection } from './workflowWorkspaceSync'

const STORAGE_KEY = 'winknovel:workflowSnippets:v1'

function loadAll() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const data = raw ? JSON.parse(raw) : null
    return Array.isArray(data?.snippets) ? data.snippets : []
  } catch {
    return []
  }
}

function saveAll(snippets) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ snippets }))
    persistWorkflowWorkspaceSection('snippets', snippets).catch(() => {})
  } catch {
    // workspace 同步模块会统一提示保存错误
  }
}

export function generateSnippetId(name = '') {
  const slug = String(name || 'snippet')
    .trim()
    .slice(0, 24)
    .replace(/[^\w\u4e00-\u9fff-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'snippet'
  return `snippet_${slug}_${Date.now().toString(36)}`
}

export function listWorkflowSnippets() {
  return loadAll().sort((a, b) => {
    const ta = new Date(a.updatedAt || a.createdAt || 0).getTime()
    const tb = new Date(b.updatedAt || b.createdAt || 0).getTime()
    return tb - ta
  })
}

export function getWorkflowSnippet(id) {
  return loadAll().find((s) => s.id === id) || null
}

export function saveWorkflowSnippet(snippet) {
  if (!snippet?.id) throw new Error('片段缺少 id')
  const now = new Date().toISOString()
  const list = loadAll()
  const idx = list.findIndex((s) => s.id === snippet.id)
  const next = {
    ...snippet,
    nodes: Array.isArray(snippet.nodes) ? snippet.nodes : [],
    edges: Array.isArray(snippet.edges) ? snippet.edges : [],
    createdAt: snippet.createdAt || now,
    updatedAt: now,
  }
  if (idx >= 0) list[idx] = { ...list[idx], ...next }
  else list.unshift(next)
  saveAll(list)
  return next
}

export function deleteWorkflowSnippet(id) {
  saveAll(loadAll().filter((s) => s.id !== id))
}

export function toggleWorkflowSnippetFavorite(id) {
  const item = getWorkflowSnippet(id)
  if (!item) return null
  return saveWorkflowSnippet({ ...item, favorite: !item.favorite })
}
