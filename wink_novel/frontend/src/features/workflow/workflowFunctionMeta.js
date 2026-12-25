/** 工作流功能分类 — 对齐 nodeLibrarySchema.LIBRARY_SECTIONS（创作组件库） */

import { LIBRARY_SECTIONS, getNodeSectionId } from './nodeLibrarySchema'
import { getTemplateMeta, TEMPLATE_GENRES } from './workflowTemplateMeta'

const WORKFLOW_SECTIONS = LIBRARY_SECTIONS.filter((s) => s.id !== 'components')

export const WORKFLOW_SECTION_IDS = WORKFLOW_SECTIONS.map((s) => s.id)

/** @deprecated 名称保留兼容；Tab 已与 LIBRARY_SECTIONS 对齐 */
export const WORKFLOW_FUNCTION_TABS = [
  { id: 'all', label: '全部' },
  ...WORKFLOW_SECTIONS.map((s) => ({
    id: s.id,
    label: s.label,
    icon: s.icon,
    color: s.color,
  })),
]

const TEMPLATE_FN_TO_SECTION = {
  plan: 'input',
  write: 'generation',
  refine: 'optimize',
  logic: 'check',
  state: 'output',
  control: 'check',
  manual: 'input',
}

/** manifest.json 中的 category 字段（题材/推荐，非库内分区） */
const MANIFEST_CATEGORIES = new Set(['featured', 'fast', 'polish', 'manual', 'genre', 'all'])

const LEGACY_ROOT_TO_SECTION = {
  transform: 'generation',
  editor: 'optimize',
  judge: 'check',
  character: 'generation',
  plan: 'input',
  write: 'generation',
  refine: 'optimize',
  state: 'output',
  logic: 'check',
}

const SECTION_ORDER = ['input', 'generation', 'check', 'optimize', 'output']

function uniqueSections(sectionIds) {
  const seen = new Set()
  const out = []
  for (const id of sectionIds) {
    const norm = normalizeWorkflowSection(id)
    if (!seen.has(norm)) {
      seen.add(norm)
      out.push(norm)
    }
  }
  return out
}

export function normalizeWorkflowSection(sectionId) {
  const id = String(sectionId || '').trim()
  if (WORKFLOW_SECTION_IDS.includes(id)) return id
  if (LEGACY_ROOT_TO_SECTION[id]) return LEGACY_ROOT_TO_SECTION[id]
  return 'generation'
}

function collectNodeTypes(item, workflow) {
  const fromItem = item?.node_types || item?.nodeTypes
  if (Array.isArray(fromItem) && fromItem.length) return fromItem.filter(Boolean)
  const fromWorkflow = (workflow?.nodes || []).map((n) => n.type).filter(Boolean)
  return fromWorkflow
}

function sectionsFromNodeTypes(types) {
  if (!types?.length) return []
  return uniqueSections(types.map((t) => getNodeSectionId(t)))
}

function pickPrimarySection(sections) {
  if (!sections.length) return 'generation'
  for (const id of SECTION_ORDER) {
    if (sections.includes(id)) return id
  }
  return sections[0]
}

function dominantSectionFromNodeTypes(types) {
  if (!types?.length) return null
  const counts = {}
  for (const t of types) {
    const s = getNodeSectionId(t)
    counts[s] = (counts[s] || 0) + 1
  }
  let best = 'generation'
  let bestCount = 0
  for (const [id, count] of Object.entries(counts)) {
    if (count > bestCount) {
      bestCount = count
      best = id
    }
  }
  return best
}

/** 从模板 meta、节点类型或显式字段推断全部相关库内分区，用于筛选 */
export function inferWorkflowSections(item, workflow) {
  const explicit = item?.sectionId || item?.librarySection
  if (explicit) return [normalizeWorkflowSection(explicit)]

  const rawCategory = item?.rootGroup || item?.root_group || item?.category
  if (rawCategory && !MANIFEST_CATEGORIES.has(rawCategory)) {
    const mapped = normalizeWorkflowSection(rawCategory)
    if (WORKFLOW_SECTION_IDS.includes(mapped) || LEGACY_ROOT_TO_SECTION[rawCategory]) {
      return [mapped]
    }
  }

  const meta = getTemplateMeta(item?.id)
  const fromMeta = (meta.functions || [])
    .map((fn) => TEMPLATE_FN_TO_SECTION[fn])
    .filter(Boolean)
  if (fromMeta.length) return uniqueSections(fromMeta)

  const nodeTypes = collectNodeTypes(item, workflow)
  const fromNodes = sectionsFromNodeTypes(nodeTypes)
  if (fromNodes.length) return fromNodes

  return ['generation']
}

/** @deprecated 保留旧名；返回值现为 section id */
export function inferWorkflowRootGroups(item, workflow) {
  return inferWorkflowSections(item, workflow)
}

/** 列表分组用的主分区（节点占比最高，否则按 pipeline 顺序） */
export function inferWorkflowRootGroup(item, workflow) {
  const sections = inferWorkflowSections(item, workflow)
  const nodeTypes = collectNodeTypes(item, workflow)
  const dominant = dominantSectionFromNodeTypes(nodeTypes)
  if (dominant && sections.includes(dominant)) return dominant
  return pickPrimarySection(sections)
}

export function getWorkflowGenreLabel(item) {
  const meta = getTemplateMeta(item?.id)
  return TEMPLATE_GENRES.find((g) => g.id === meta.genre)?.label || '通用'
}

export function getWorkflowGenreId(item) {
  const explicit = item?.genre || item?.genre_id || item?.metadata?.genre
  if (explicit && TEMPLATE_GENRES.some((g) => g.id === explicit)) return explicit
  return getTemplateMeta(item?.id).genre || 'general'
}

export function workflowMatchesRootGroup(item, rootId, workflow) {
  if (!rootId || rootId === 'all') return true
  const sectionId = normalizeWorkflowSection(rootId)
  return inferWorkflowSections(item, workflow).includes(sectionId)
}

export function workflowMatchesGenre(item, genreId) {
  if (!genreId || genreId === 'all') return true
  return getWorkflowGenreId(item) === genreId
}

/** @deprecated 保留旧名；返回 LIBRARY_SECTIONS 元数据 */
export function getRootGroupMeta(sectionId) {
  const norm = normalizeWorkflowSection(sectionId)
  const section = LIBRARY_SECTIONS.find((s) => s.id === norm)
  if (!section) return null
  return {
    id: section.id,
    label: section.label,
    icon: section.icon,
    color: section.color,
    description: section.description,
  }
}
