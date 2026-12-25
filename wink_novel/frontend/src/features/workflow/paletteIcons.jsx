/**
 * 创作组件库 — 统一 SVG 图标映射
 */
import {
  IconAssets,
  IconCheck,
  IconLayers,
  IconSpark,
  IconTemplates,
  IconWrite,
  IconInput,
  IconInspect,
  IconOptimize,
  IconOutput,
  IconBranch,
  IconSnippet,
  IconList,
  IconTimeline,
  IconGrid,
  IconPlay,
  IconSave,
  IconWorkflows,
} from './WorkflowIcons'

const SECTION_ICONS = {
  input: IconInput,
  generation: IconWrite,
  check: IconInspect,
  optimize: IconOptimize,
  output: IconOutput,
  components: IconLayers,
}

const NODE_TYPE_ICONS = {
  chapter_plan: IconList,
  recent_chapters: IconTimeline,
  world_state: IconGrid,
  user_hint: IconSpark,
  scene_context: IconInput,
  block_outline: IconList,
  transform_agent: IconSpark,
  character_agent: IconWrite,
  write: IconWrite,
  judge_agent: IconInspect,
  logic_check: IconInspect,
  condition: IconBranch,
  loop: IconBranch,
  refine: IconOptimize,
  editor_agent: IconOptimize,
  gate: IconPlay,
  state_update: IconSave,
  snapshot: IconSave,
  start: IconPlay,
  end: IconCheck,
  snippet: IconSnippet,
}

const KIND_ICONS = {
  snippet: IconSnippet,
  template: IconTemplates,
  asset: IconAssets,
  workflow: IconWorkflows,
}

/** @param {{ kind?: string, nodeType?: string, sectionId?: string, icon?: string }} item */
export function resolvePaletteIcon(item) {
  if (!item) return IconSpark
  if (item.kind === 'template') return IconTemplates
  if (item.kind === 'snippet') return IconSnippet
  if (item.nodeType && NODE_TYPE_ICONS[item.nodeType]) return NODE_TYPE_ICONS[item.nodeType]
  if (item.sectionId && SECTION_ICONS[item.sectionId]) return SECTION_ICONS[item.sectionId]
  if (item.kind && KIND_ICONS[item.kind]) return KIND_ICONS[item.kind]
  return IconSpark
}

export function PaletteIcon({ item, size = 18, className = '' }) {
  const Icon = resolvePaletteIcon(item)
  return <Icon size={size} className={className} />
}

export { SECTION_ICONS, NODE_TYPE_ICONS, KIND_ICONS }
