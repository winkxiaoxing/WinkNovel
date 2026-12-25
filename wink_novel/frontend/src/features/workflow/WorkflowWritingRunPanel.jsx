import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import WorkflowEditor from './WorkflowEditor'
import WorkflowDock from './WorkflowDock'
import { NODE_TYPES } from './nodeRegistry'
import { validateWorkflow } from './workflowValidator'
import { aggregateRunInsights } from './WorkflowRunInsights'
import { formatApiErrorMessage, getWorkflowPet, updateWorkflowPet } from '../../api'
import {
  PET_STATES,
  DEFAULT_PET_INTERACTION,
  DEFAULT_ACTIVITY_PREFERENCES,
  normalizeActivityPreferences,
} from './workflowPet/petConstants'
import {
  pickPetChatter,
  pickWalkLine,
  pickArriveLine,
  pickGestureLine,
  hydrateInteractionLines,
} from './workflowPet/petSpeech'
import { publicPetImage, isPetGifSrc } from './workflowPet/spriteUtils'
import PackedFramePlayer from './workflowPet/runtime/PackedFramePlayer'
import PetAppearanceManager from './workflowPet/manager/PetAppearanceManager'
import useWorkflowPetActivity from './workflowPet/runtime/useWorkflowPetActivity'
import { motionDuration } from './workflowPet/runtime/petBehavior'
import './workflow.css'

const STORAGE_KEY = 'wink.workflowWritingRunPanel.v2'
const LAYOUT_VERSION = 3
const DEFAULT_SIZE = { width: 880, height: 560 }
const MIN_SIZE = { width: 540, height: 380 }
const DEFAULT_DOCK = 176
const MIN_DOCK = 120
const MAX_DOCK = 320
const VIEWPORT_GAP = 16
const DEFAULT_FAB_SIZE = { width: 128, height: 220 }
const PET_SIZE_HINTS = {
  small: { width: 104, height: 180 },
  normal: DEFAULT_FAB_SIZE,
  large: { width: 152, height: 260 },
}
const PET_SETTINGS_NAV = [
  ['basic', '基础', '显示与活动'],
  ['status', '状态', '碎碎念与互动'],
  ['appearance', '形象', '原型与动作'],
]

/** 状态页语料主题：一次只编辑一项，避免满屏文本框。 */
const PET_STATUS_TOPICS = [
  {
    group: '状态',
    items: [
      { key: 'idle_lines', label: '待机', hint: '空闲时偶尔说的话，每行一句', fixedKey: null },
      { key: 'busy_lines', label: '工作中', hint: '工作流执行中的碎碎念，每行一句', fixedKey: null },
      { key: 'done_lines', label: '完成', hint: '运行成功后的话术，每行一句', fixedKey: null },
      { key: 'error_lines', label: '异常', hint: '出错时的话术，每行一句', fixedKey: null },
    ],
  },
  {
    group: '移动',
    items: [
      {
        key: 'walk_lines',
        label: '开跑',
        hint: '开始走动时随机抽取，每行一句',
        fixedKey: 'walk_line',
        fixedLabel: '开跑固定句',
        fixedPlaceholder: '让我去这里看看！',
        toggleKey: 'announce_walk',
        toggleLabel: '开跑时说话',
      },
      {
        key: 'arrive_lines',
        label: '到站',
        hint: '走到目标后随机抽取，每行一句',
        fixedKey: 'arrive_line',
        fixedLabel: '到站固定句',
        fixedPlaceholder: '到啦，这边还不错嘛。',
        toggleKey: 'announce_arrive',
        toggleLabel: '到站时说话',
      },
    ],
  },
  {
    group: '互动',
    items: [
      {
        key: 'click_lines',
        label: '点击',
        hint: '戳一戳时随机抽取（关闭「点击开画布」时生效）',
        fixedKey: 'click_line',
        fixedLabel: '点击固定句',
        fixedPlaceholder: '可选',
      },
      {
        key: 'drag_lines',
        label: '拖拽',
        hint: '拖动宠物时随机抽取，每行一句',
        fixedKey: 'drag_line',
        fixedLabel: '拖拽固定句',
        fixedPlaceholder: '可选',
      },
      {
        key: 'drop_lines',
        label: '放下',
        hint: '拖放结束时随机抽取，每行一句',
        fixedKey: 'drop_line',
        fixedLabel: '放下固定句',
        fixedPlaceholder: '可选',
      },
    ],
  },
]
const PET_STATUS_TOPIC_FLAT = PET_STATUS_TOPICS.flatMap((group) => group.items)

function readActivityPreferences(data = {}) {
  return normalizeActivityPreferences(data.activity_preferences || data.desktop_preferences)
}

/** 精简四态：空闲 / 工作 / 完成 / 异常 */
function workflowPetState({ running, hasError, ended }) {
  if (hasError) return 'error'
  if (ended) return 'done'
  if (running) return 'busy'
  return 'idle'
}

function extractPetContextSnippet(raw, maxLen = 26) {
  const text = String(raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*`|_~]/g, ' ')
    .replace(/\[|\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length < 10) return ''
  const tail = text.slice(-160)
  const parts = tail.split(/[。！？!?；;\n]/).map((s) => s.trim()).filter((s) => s.length >= 6)
  let pick = parts[parts.length - 1] || tail
  pick = pick.replace(/^[,，、．.\-—～~]+/, '').trim()
  if (pick.length > maxLen) pick = `…${pick.slice(-(maxLen - 1))}`
  return pick
}

function buildContextChatter({ petState, snippet, nodeLabel, stageHint, chatterTick = 0 }) {
  const label = String(nodeLabel || '').trim()
  const hint = String(stageHint || '').trim()
  const stageLine = hint && hint.length >= 2 && hint !== label
    ? (hint.length > 28 ? `${hint.slice(0, 27)}…` : hint)
    : (label ? `在跑「${label.length > 16 ? `${label.slice(0, 15)}…` : label}」` : '')

  let snippetLine = ''
  if (snippet) {
    if (petState === 'busy') {
      const lines = [
        `写到：「${snippet}」`,
        `刚写出：${snippet}`,
        `这段在往下走：「${snippet}」`,
        `盯着：${snippet}`,
        `灵感片段：「${snippet}」`,
        `笔尖停在：${snippet}`,
      ]
      snippetLine = lines[Math.abs(chatterTick) % lines.length]
    } else {
      const lines = [
        `读到：${snippet}`,
        `嗯，「${snippet}」……`,
        `回味一下：${snippet}`,
      ]
      snippetLine = lines[Math.abs(chatterTick) % lines.length]
    }
  }

  if (stageLine && snippetLine) {
    const shortStage = stageLine.length > 14 ? `${stageLine.slice(0, 13)}…` : stageLine
    return `${shortStage} · ${snippetLine}`
  }
  return stageLine || snippetLine || ''
}

function buildPetSpeechScript({
  petState,
  running,
  hasError,
  ended,
  chatterTick = 0,
  currentNodeId = '',
  nodeLabel = '',
  stageHint = '',
  liveSnippet = '',
  contentBucket = 0,
  customLines = {},
}) {
  if (hasError) {
    return {
      key: `error:${chatterTick}`,
      lines: [pickPetChatter('error', chatterTick, customLines)],
    }
  }
  if (ended) {
    return {
      key: `done:${chatterTick}`,
      lines: [pickPetChatter('done', chatterTick, customLines)],
    }
  }
  if (!running) {
    return {
      key: `idle:${chatterTick}`,
      lines: [pickPetChatter('idle', chatterTick, customLines)],
    }
  }
  const mood = petState || 'busy'
  const stageSig = String(stageHint || nodeLabel || '').replace(/\s+/g, ' ').slice(0, 48)
  const liveLine = buildContextChatter({
    petState: mood,
    snippet: liveSnippet,
    nodeLabel,
    stageHint,
    chatterTick: chatterTick + contentBucket,
  })
  if (liveLine) {
    return {
      key: `live:${mood}:${currentNodeId || 'x'}:s${stageSig}:c${contentBucket}`,
      lines: [liveLine],
      fast: true,
    }
  }
  return {
    key: `run:${mood}:${currentNodeId || 'x'}:${chatterTick}`,
    lines: [pickPetChatter(mood, chatterTick + String(currentNodeId || '').length, customLines)],
    fast: true,
  }
}

function clampSettingsPos(x, y, width = 960, height = 720) {
  if (typeof window === 'undefined') return { x, y }
  const maxX = Math.max(12, window.innerWidth - Math.min(width, window.innerWidth - 24) - 12)
  const maxY = Math.max(12, window.innerHeight - Math.min(height, window.innerHeight - 24) - 12)
  return {
    x: Math.round(Math.min(maxX, Math.max(12, x))),
    y: Math.round(Math.min(maxY, Math.max(12, y))),
  }
}

function defaultSettingsPos() {
  if (typeof window === 'undefined') return { x: 80, y: 80 }
  const width = Math.min(960, window.innerWidth - 32)
  const height = Math.min(720, window.innerHeight - 40)
  return clampSettingsPos(
    (window.innerWidth - width) / 2,
    (window.innerHeight - height) / 2,
    width,
    height,
  )
}

function clampSize(width, height) {
  if (typeof window === 'undefined') return { width, height }
  const maxW = Math.max(1, window.innerWidth - VIEWPORT_GAP * 2)
  const maxH = Math.max(1, window.innerHeight - VIEWPORT_GAP * 2)
  const minW = Math.min(MIN_SIZE.width, maxW)
  const minH = Math.min(MIN_SIZE.height, maxH)
  return {
    width: Math.round(Math.min(maxW, Math.max(minW, Number(width) || minW))),
    height: Math.round(Math.min(maxH, Math.max(minH, Number(height) || minH))),
  }
}

function defaultPanelSize() {
  if (typeof window === 'undefined') return { ...DEFAULT_SIZE }
  return clampSize(
    Math.min(1040, window.innerWidth * 0.72),
    Math.min(680, window.innerHeight * 0.72),
  )
}

function clampPos(x, y, size = DEFAULT_SIZE) {
  if (typeof window === 'undefined') return { x, y }
  const fitted = clampSize(size?.width, size?.height)
  const maxX = Math.max(VIEWPORT_GAP, window.innerWidth - fitted.width - VIEWPORT_GAP)
  const maxY = Math.max(VIEWPORT_GAP, window.innerHeight - fitted.height - VIEWPORT_GAP)
  return {
    x: Math.round(Math.min(maxX, Math.max(VIEWPORT_GAP, Number(x) || VIEWPORT_GAP))),
    y: Math.round(Math.min(maxY, Math.max(VIEWPORT_GAP, Number(y) || VIEWPORT_GAP))),
  }
}

function clampFabPos(x, y, width = DEFAULT_FAB_SIZE.width, height = DEFAULT_FAB_SIZE.height) {
  if (typeof window === 'undefined') return { x, y }
  // 避开顶栏/生成工具条，减少桌宠挡住「生成下一章」等按钮
  const topSafe = Math.max(VIEWPORT_GAP, 96)
  const maxX = Math.max(VIEWPORT_GAP, window.innerWidth - width - VIEWPORT_GAP)
  const maxY = Math.max(topSafe, window.innerHeight - height - VIEWPORT_GAP)
  return {
    x: Math.round(Math.min(maxX, Math.max(VIEWPORT_GAP, x))),
    y: Math.round(Math.min(maxY, Math.max(topSafe, y))),
  }
}

function petSizeHint(size) {
  return PET_SIZE_HINTS[size] || DEFAULT_FAB_SIZE
}

function fitPetFrameSize(size, aspectRatio) {
  const bounds = petSizeHint(size)
  const aspect = Math.max(0.18, Math.min(2.4, Number(aspectRatio) || (bounds.width / bounds.height)))
  let width = bounds.width
  let height = width / aspect
  if (height > bounds.height) {
    height = bounds.height
    width = height * aspect
  }
  return {
    width: Math.max(36, Math.round(width)),
    height: Math.max(52, Math.round(height)),
  }
}

function clampDock(height, panelHeight) {
  const minByPanel = (panelHeight || 560) < 420 ? 80 : MIN_DOCK
  const maxByPanel = Math.max(minByPanel, Math.floor((panelHeight || 560) * 0.55))
  const max = Math.min(MAX_DOCK, maxByPanel)
  return Math.round(Math.min(max, Math.max(minByPanel, height)))
}

function defaultPosition(size) {
  if (typeof window === 'undefined') return { x: 48, y: 48 }
  return clampPos(
    (window.innerWidth - size.width) / 2,
    (window.innerHeight - size.height) / 2,
    size,
  )
}

function defaultFabPosition() {
  if (typeof window === 'undefined') return { x: 18, y: 18 }
  return clampFabPos(
    window.innerWidth - DEFAULT_FAB_SIZE.width - 18,
    window.innerHeight - DEFAULT_FAB_SIZE.height - 18,
  )
}

function loadLayout() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw)
    return data && typeof data === 'object' ? data : null
  } catch {
    return null
  }
}

function saveLayout(partial) {
  try {
    const prev = loadLayout() || {}
    const next = JSON.stringify({ ...prev, ...partial, layoutVersion: LAYOUT_VERSION })
    localStorage.setItem(STORAGE_KEY, next)
    sessionStorage.setItem(STORAGE_KEY, next)
  } catch {
    /* ignore */
  }
}

function activeLabel(run, workflow) {
  const id = run?.activeNodeId || run?.activeNodeIds?.[0] || ''
  if (!id) return ''
  const node = (workflow?.nodes || []).find((n) => n.id === id)
  const meta = NODE_TYPES[node?.type] || {}
  return node?.data?.label || meta.label || id
}

export default function WorkflowWritingRunPanel({
  open = false,
  mode = 'expanded',
  onModeChange,
  onClose,
  workflow = null,
  run = null,
  workflowLabel = '',
  stageMessage = '',
  focusNodeId = '',
  runSummary = null,
  chapterBody = '',
  liveNodeStreams = null,
  petSettingsRequest = null,
  onStopRun,
  onResumeRun,
  canResume = false,
  runActionBusy = false,
}) {
  const panelVisible = mode !== 'minimized'
  const saved = useMemo(() => loadLayout(), [])
  const hasCurrentLayout = saved?.layoutVersion === LAYOUT_VERSION
  const [size, setSize] = useState(() => {
    const s = hasCurrentLayout ? saved?.size : null
    const initial = s || defaultPanelSize()
    return clampSize(initial.width, initial.height)
  })
  const [pos, setPos] = useState(() => {
    const initial = (hasCurrentLayout ? saved?.size : null) || defaultPanelSize()
    const s = clampSize(initial.width, initial.height)
    if (hasCurrentLayout && saved?.pos) return clampPos(saved.pos.x, saved.pos.y, s)
    return defaultPosition(s)
  })
  const [fabPos, setFabPos] = useState(() => {
    if (saved?.fabPos) return clampFabPos(saved.fabPos.x, saved.fabPos.y)
    return defaultFabPosition()
  })
  const [dockOpen, setDockOpen] = useState(() => saved?.dockOpen !== false)
  const [dockHeight, setDockHeight] = useState(() => clampDock(saved?.dockHeight || DEFAULT_DOCK, size.height))
  const [dockTab, setDockTab] = useState('run')
  const [selectedNodeId, setSelectedNodeId] = useState('')
  const [fullscreen, setFullscreen] = useState(false)
  const [petConfig, setPetConfig] = useState({
    name: '小墨',
    images: {},
    animations: {},
    show_task: true,
    size: 'normal',
    interaction: { ...DEFAULT_PET_INTERACTION },
    activity_preferences: { ...DEFAULT_ACTIVITY_PREFERENCES },
    active_pack_id: 'default',
    packs: [],
  })
  const [petSettingsOpen, setPetSettingsOpen] = useState(false)
  const [petSettingsMenuOpen, setPetSettingsMenuOpen] = useState(false)
  const [petSettingsSection, setPetSettingsSection] = useState('basic')
  const [statusTopicKey, setStatusTopicKey] = useState('idle_lines')
  const [petSaving, setPetSaving] = useState(false)
  const [petSaveError, setPetSaveError] = useState('')
  const [petPackBusy, setPetPackBusy] = useState(false)
  const [petSpeech, setPetSpeech] = useState({ cueKey: '', typed: '', lineIndex: 0, logs: [], speaking: false })
  const [petImageLayer, setPetImageLayer] = useState({ current: '', previous: '', fading: false })
  const [petChatterTick, setPetChatterTick] = useState(0)
  const [petReact, setPetReact] = useState(false)
  const [petGesture, setPetGesture] = useState('')
  const [petFrameAspect, setPetFrameAspect] = useState(DEFAULT_FAB_SIZE.width / DEFAULT_FAB_SIZE.height)
  const [petForceSpeech, setPetForceSpeech] = useState(null)
  const [petSettingsPos, setPetSettingsPos] = useState(null)
  const [petDragging, setPetDragging] = useState(false)
  const petSpeechTimerRef = useRef(null)
  const petImageFadeRef = useRef(null)
  const settingsModalRef = useRef(null)
  const settingsDragRef = useRef(null)
  const petPrevStateRef = useRef('')
  const petLiveSpeechHoldRef = useRef({ speech: null, at: 0, nodeId: '', mood: '', stageSig: '' })
  const petGestureTimerRef = useRef(null)
  const dragRef = useRef(null)
  const resizeRef = useRef(null)
  const splitRef = useRef(null)
  const fabDragRef = useRef(null)
  const panelRef = useRef(null)
  const dockRef = useRef(null)
  const fabRef = useRef(null)
  const petRef = useRef(null)
  const petConfigRef = useRef(petConfig)
  const petSaveQueueRef = useRef(Promise.resolve())
  const petSaveVersionRef = useRef(0)
  petConfigRef.current = petConfig
  const posRef = useRef(pos)
  posRef.current = pos
  const sizeRef = useRef(size)
  sizeRef.current = size
  const fabPosRef = useRef(fabPos)
  if (!petDragging) fabPosRef.current = fabPos
  const restoredLayoutRef = useRef(null)

  useEffect(() => {
    let live = true
    getWorkflowPet().then((res) => {
      if (live && res.data) {
        setPetConfig({
          ...res.data,
          animations: res.data.animations || {},
          interaction: hydrateInteractionLines({
            ...DEFAULT_PET_INTERACTION,
            ...(res.data.interaction || {}),
          }),
          activity_preferences: readActivityPreferences(res.data),
          packs: Array.isArray(res.data.packs) ? res.data.packs : [],
        })
      }
    }).catch(() => {})
    return () => { live = false }
  }, [])

  useEffect(() => {
    if (!petSettingsRequest?.key) return
    const section = ['basic', 'status', 'appearance'].includes(petSettingsRequest.section)
      ? petSettingsRequest.section
      : 'basic'
    setPetSettingsSection(section)
    setPetSettingsPos((previous) => previous || defaultSettingsPos())
    setPetSettingsMenuOpen(false)
    setPetSettingsOpen(true)
  }, [petSettingsRequest?.key, petSettingsRequest?.section])

  const validation = useMemo(
    () => (workflow ? validateWorkflow(workflow) : { valid: true, errors: [], warnings: [] }),
    [workflow],
  )
  const rawEvents = useMemo(
    () => (Array.isArray(run?.events) ? run.events : []),
    [run?.events],
  )
  const normalizedEvents = useMemo(() => {
    const activeId = String(run?.activeNodeId || run?.activeNodeIds?.[0] || '').trim()
    let lastNodeId = ''
    return rawEvents.map((ev) => {
      if (!ev) return ev
      const explicitNodeId = String(ev.workflow_node || '').trim()
      if (explicitNodeId) {
        lastNodeId = explicitNodeId
        return ev
      }
      if (ev.type === 'delta' || ev.type === 'progress' || ev.type === 'step_done' || ev.type === 'error') {
        const inferredNodeId = lastNodeId || activeId
        if (inferredNodeId) return { ...ev, workflow_node: inferredNodeId }
      }
      return ev
    })
  }, [rawEvents, run?.activeNodeId, run?.activeNodeIds])

  const enrichedEvents = useMemo(() => {
    const list = normalizedEvents
    if (!panelVisible) return list
    const body = String(chapterBody || '').trim()
    if (!body) return list
    return list.map((ev) => {
      if (ev?.type !== 'step_done') return ev
      if (String(ev.step || '') !== 'write') return ev
      if (String(ev.output_preview || '').trim().length >= 80) return ev
      return { ...ev, output_preview: body.slice(0, 8000) }
    })
  }, [normalizedEvents, chapterBody, panelVisible])

  const insights = useMemo(
    () => (panelVisible ? aggregateRunInsights(enrichedEvents, workflow) : { doneCount: 0 }),
    [panelVisible, enrichedEvents, workflow],
  )

  const enrichedNodeRunMap = useMemo(() => {
    const base = { ...(run?.nodeRunMap || {}) }
    // 从已归属节点的事件完整重建输出，再与 ingest 结果取更长者，避免重复拼接
    const rebuilt = {}
    for (const ev of normalizedEvents) {
      if (!ev) continue
      const ids = String(ev.workflow_node || '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
      if (!ids.length) continue
      for (const id of ids) {
        const cur = rebuilt[id] || {
          status: 'waiting',
          output: '',
          message: '',
          error: '',
          deltaCount: 0,
        }
        if (ev.type === 'progress') {
          rebuilt[id] = {
            ...cur,
            status: 'active',
            message: String(ev.message || cur.message || ''),
          }
        } else if (ev.type === 'delta' && ev.delta) {
          const nextOut = `${String(cur.output || '')}${String(ev.delta)}`
          rebuilt[id] = {
            ...cur,
            status: 'active',
            output: nextOut.length > 8000 ? nextOut.slice(-8000) : nextOut,
            deltaCount: (cur.deltaCount || 0) + 1,
          }
        } else if (ev.type === 'step_done') {
          let output = String(cur.output || '')
          if (ev.output_preview) {
            const preview = String(ev.output_preview || '')
            if (!output || preview.length >= output.length) output = preview
          }
          rebuilt[id] = {
            ...cur,
            status: 'done',
            message: String(ev.message || cur.message || ''),
            output: output.length > 8000 ? output.slice(-8000) : output,
          }
        } else if (ev.type === 'error') {
          const error = String(ev.message || ev.error || cur.error || '').trim()
          rebuilt[id] = { ...cur, status: 'error', error, message: error || cur.message }
        }
      }
    }
    for (const [id, rec] of Object.entries(rebuilt)) {
      const cur = base[id] || {}
      const rebuiltOut = String(rec.output || '')
      const curOut = String(cur.output || '')
      base[id] = {
        ...cur,
        ...rec,
        status: rec.status === 'done' || rec.status === 'error' ? rec.status : (cur.status || rec.status),
        output: rebuiltOut.length >= curOut.length ? rebuiltOut : curOut,
        message: rec.message || cur.message || '',
        error: rec.error || cur.error || '',
        deltaCount: Math.max(rec.deltaCount || 0, cur.deltaCount || 0),
      }
    }
    // 轮询 generation.node_streams：服务端 delta 不落日志时的实时通道
    const streams = liveNodeStreams && typeof liveNodeStreams === 'object' ? liveNodeStreams : null
    if (streams) {
      const doneSetForStream = new Set(run?.doneNodeIds || [])
      for (const [rawId, text] of Object.entries(streams)) {
        const id = String(rawId || '').trim()
        const liveOut = String(text || '')
        if (!id || !liveOut) continue
        const cur = base[id] || {}
        const curOut = String(cur.output || '')
        if (liveOut.length < curOut.length && doneSetForStream.has(id)) continue
        base[id] = {
          ...cur,
          status: doneSetForStream.has(id)
            ? (cur.status || 'done')
            : (cur.status === 'done' || cur.status === 'error' ? cur.status : 'active'),
          output: liveOut.length >= curOut.length ? liveOut.slice(-8000) : curOut,
          message: cur.message || '生成中',
          deltaCount: Math.max(cur.deltaCount || 0, Math.max(1, Math.ceil(liveOut.length / 48))),
        }
      }
    }
    // 后端 delta 不落日志，靠编辑器里的实时正文补齐写作节点「展开输出」
    const body = String(chapterBody || '').trim()
    if (!body || !workflow?.nodes?.length) return base
    const activeSet = new Set([run?.activeNodeId, ...((run?.activeNodeIds || []))].filter(Boolean))
    const doneSet = new Set(run?.doneNodeIds || [])
    const writeNodes = workflow.nodes.filter((node) => node?.type === 'write' && node?.id)
    let liveWriteIds = writeNodes.filter((node) => activeSet.has(node.id)).map((node) => node.id)
    if (!liveWriteIds.length && run?.running) {
      const fromEvents = [...normalizedEvents].reverse().find((ev) => (
        String(ev?.step || '') === 'write' && String(ev?.workflow_node || '').trim()
      ))
      if (fromEvents) {
        liveWriteIds = [String(fromEvents.workflow_node).split(',')[0].trim()]
      } else {
        const pending = writeNodes.filter((node) => !doneSet.has(node.id))
        if (pending.length === 1) liveWriteIds = [pending[0].id]
        else if (writeNodes.length === 1) liveWriteIds = [writeNodes[0].id]
        else if (pending.length) liveWriteIds = [pending[0].id]
      }
    }
    for (const id of liveWriteIds) {
      if (!id || doneSet.has(id)) continue
      const cur = base[id]
      const curOut = String(cur?.output || '')
      // 正文流与 node_streams 取更长者
      const nextOut = body.length >= curOut.length ? body.slice(-8000) : curOut
      base[id] = {
        ...(cur || {}),
        status: 'active',
        message: cur?.message || '正文生成中',
        output: nextOut,
        deltaCount: Math.max(cur?.deltaCount || 0, Math.max(1, Math.ceil(nextOut.length / 48))),
      }
    }
    for (const node of writeNodes) {
      const id = node.id
      if (liveWriteIds.includes(id)) continue
      const cur = base[id]
      if (!cur || cur.status !== 'done') continue
      if (String(cur.output || '').trim().length >= 80) continue
      base[id] = { ...cur, output: body.slice(-8000) }
    }
    return base
  }, [run?.nodeRunMap, run?.activeNodeId, run?.activeNodeIds, run?.doneNodeIds, run?.running, workflow, chapterBody, normalizedEvents, liveNodeStreams])

  const canvasNodeRunMap = useMemo(() => {
    const activeSet = new Set([run?.activeNodeId, ...((run?.activeNodeIds || []))].filter(Boolean))
    const doneSet = new Set(run?.doneNodeIds || [])
    const errorId = String(run?.errorNodeId || '')
    const map = {}
    for (const node of workflow?.nodes || []) {
      const id = String(node?.id || '')
      if (!id) continue
      const previous = enrichedNodeRunMap[id] || {}
      const output = String(previous.output || '').trim()
      const leanOutput = output.length > 5000 ? `...\n\n${output.slice(-5000)}` : output
      const forceActive = previous.status === 'active' && !doneSet.has(id) && id !== errorId
      if (id === errorId) {
        map[id] = {
          ...previous,
          status: 'error',
          error: previous.error || run?.lastErrorMessage || '执行失败',
          output: leanOutput || previous.output,
        }
      } else if (activeSet.has(id) || forceActive) {
        map[id] = {
          ...previous,
          status: 'active',
          message: previous.message || activeLabel(run, workflow) || '执行中',
          output: leanOutput || previous.output,
        }
      } else if (doneSet.has(id)) {
        map[id] = {
          ...previous,
          status: 'done',
          message: previous.message || '完成',
          output: leanOutput || previous.output,
        }
      } else if (run?.activeNodeId || (run?.activeNodeIds || []).length || doneSet.size || errorId || run?.running) {
        map[id] = {
          ...previous,
          status: previous.status || 'pending',
          message: previous.message || '等待执行',
          output: leanOutput || previous.output,
        }
      }
    }
    return map
  }, [workflow, enrichedNodeRunMap, run])

  const petRuntime = useMemo(() => {
    const running = !!run?.running
    const current = activeLabel(run, workflow)
    const currentNode = (() => {
      const id = run?.activeNodeId || run?.activeNodeIds?.[0] || ''
      return (workflow?.nodes || []).find((node) => node.id === id) || null
    })()
    const totalNodes = workflow?.nodes?.length || 0
    const doneCount = insights.doneCount || (run?.doneNodeIds || []).length
    const hasError = !!run?.errorNodeId || !!run?.lastErrorMessage || runSummary?.status === 'error'
    const hasRunData = !!run?.hasRunData || !!runSummary || rawEvents.length > 0 || doneCount > 0
    const idle = !running && !hasError && !hasRunData
    const ended = !running && !hasError && hasRunData
    const petState = workflowPetState({ running, hasError, ended })
    const petImage = publicPetImage(petConfig.images?.[petState] || petConfig.images?.idle || '')
    const petAnimation = petConfig.animations?.[petState] || null
    const pct = totalNodes > 0
      ? Math.min(100, Math.round((doneCount / totalNodes) * 100))
      : (running ? 8 : ended ? 100 : 0)
    const chapterHint = runSummary?.chapter ? `第 ${runSummary.chapter} 章` : ''
    const activeId = String(currentNode?.id || '')
    const liveRaw = String(
      (activeId && canvasNodeRunMap?.[activeId]?.output)
      || (activeId && enrichedNodeRunMap?.[activeId]?.output)
      || chapterBody
      || '',
    ).trim()
    const stageHint = String(
      stageMessage
      || (activeId && canvasNodeRunMap?.[activeId]?.message)
      || current
      || '',
    ).trim()
    const ix = { ...DEFAULT_PET_INTERACTION, ...(petConfig.interaction || {}) }
    const liveSnippet = ix.enable_context_chatter === false || ix.redact_context_chatter === true
      ? ''
      : extractPetContextSnippet(liveRaw)
    const stageKey = String(stageHint || current || '').replace(/\s+/g, ' ').slice(0, 48)
    // 约每 180 字换一档语境摘句；阶段文案变化也会推动说话
    const contentBucket = liveRaw.length < 24 ? 0 : Math.floor(liveRaw.length / 180)
    const speechCandidate = petForceSpeech || buildPetSpeechScript({
      petState,
      running,
      hasError,
      ended,
      chatterTick: petChatterTick,
      currentNodeId: activeId,
      nodeLabel: current,
      stageHint: ix.enable_context_chatter === false ? '' : stageHint,
      liveSnippet,
      contentBucket,
      customLines: ix,
    })
    // 节点/情绪立刻换句；阶段文案约 1.6 秒、正文进度约 4.5 秒节流
    let speech = speechCandidate
    if (!petForceSpeech && speechCandidate?.key?.startsWith('live:')) {
      const hold = petLiveSpeechHoldRef.current
      const nodeChanged = hold.nodeId !== activeId
      const moodChanged = hold.mood !== petState
      const stageChanged = hold.stageSig !== stageKey
      const elapsed = Date.now() - (hold.at || 0)
      const isContentOnly =
        String(speechCandidate.key) !== String(hold.speech?.key)
        && !stageChanged
        && !nodeChanged
        && !moodChanged
      const minGap = isContentOnly ? 4500 : 1600
      if (
        !nodeChanged
        && !moodChanged
        && !stageChanged
        && hold.speech?.key?.startsWith('live:')
        && hold.speech.key !== speechCandidate.key
        && elapsed < minGap
      ) {
        speech = hold.speech
      } else if (hold.speech?.key !== speechCandidate.key || nodeChanged || moodChanged || stageChanged) {
        petLiveSpeechHoldRef.current = {
          speech: speechCandidate,
          at: Date.now(),
          nodeId: activeId,
          mood: petState,
          stageSig: stageKey,
        }
        speech = speechCandidate
      } else {
        speech = hold.speech || speechCandidate
      }
    } else if (!petForceSpeech) {
      petLiveSpeechHoldRef.current = {
        speech: speechCandidate,
        at: Date.now(),
        nodeId: activeId,
        mood: petState,
        stageSig: stageKey,
      }
    }
    return {
      running,
      current,
      currentNode,
      totalNodes,
      doneCount,
      hasError,
      hasRunData,
      idle,
      ended,
      petState,
      petImage,
      petAnimation,
      petIsGif: isPetGifSrc(petImage),
      pct,
      chapterHint,
      speech,
      liveSnippet,
      interaction: ix,
    }
  }, [
    run,
    workflow,
    insights.doneCount,
    runSummary,
    rawEvents.length,
    petConfig.images,
    petConfig.animations,
    petConfig.interaction,
    petChatterTick,
    petForceSpeech,
    canvasNodeRunMap,
    enrichedNodeRunMap,
    chapterBody,
    stageMessage,
  ])

  const announcePetAction = useCallback((action, meta = {}) => {
    if (petConfig.show_task === false) return
    const ix = { ...DEFAULT_PET_INTERACTION, ...(petConfig.interaction || {}) }
    if (action === 'walk') {
      if (ix.announce_walk === false) return
      const line = pickWalkLine(ix, Date.now() + (meta.facing || 0))
      setPetForceSpeech({ key: `walk:${Date.now()}`, lines: [line], fast: true })
      if (petGestureTimerRef.current) window.clearTimeout(petGestureTimerRef.current)
      petGestureTimerRef.current = window.setTimeout(() => {
        setPetForceSpeech(null)
        petGestureTimerRef.current = null
      }, 2200)
      return
    }
    if (action === 'stand' && meta.reason === 'arrive') {
      if (ix.announce_arrive === false) return
      const line = pickArriveLine(ix, Date.now())
      setPetForceSpeech({ key: `arrive:${Date.now()}`, lines: [line], fast: true })
      if (petGestureTimerRef.current) window.clearTimeout(petGestureTimerRef.current)
      petGestureTimerRef.current = window.setTimeout(() => {
        setPetForceSpeech(null)
        petGestureTimerRef.current = null
      }, 2000)
    }
  }, [petConfig.interaction, petConfig.show_task])

  const petDisplaySize = useMemo(
    () => fitPetFrameSize(petConfig.size, petFrameAspect),
    [petConfig.size, petFrameAspect],
  )
  const handlePetFrameMetrics = useCallback(({ width, height }) => {
    if (!(width > 0 && height > 0)) return
    const nextAspect = width / height
    setPetFrameAspect((current) => (Math.abs(current - nextAspect) < 0.003 ? current : nextAspect))
  }, [])

  const petActivity = useWorkflowPetActivity({
    enabled: open && mode === 'minimized',
    taskState: petRuntime.petState,
    dragging: petDragging,
    interaction: petGesture === 'drag' || petGesture === 'drop' ? 'walk' : petGesture,
    petConfig,
    fabPos,
    setFabPos,
    petSizeHint: petDisplaySize,
    onActionChange: announcePetAction,
  })
  const setPetFacing = petActivity.setFacing

  useEffect(() => {
    if (mode !== 'minimized' || !petRef.current) return
    petRef.current.style.left = `${fabPos.x}px`
    petRef.current.style.top = `${fabPos.y}px`
  }, [fabPos.x, fabPos.y, mode])

  useEffect(() => {
    saveLayout({ fabPos })
  }, [fabPos])

  useEffect(() => {
    const next = publicPetImage(petActivity.displayImage || petRuntime.petImage || '')
    setPetImageLayer((prev) => {
      if (!next) return { current: '', previous: '', fading: false }
      if (!prev.current) return { current: next, previous: '', fading: false }
      if (prev.current === next) return prev
      return { current: next, previous: prev.current, fading: true }
    })
    if (petImageFadeRef.current) window.clearTimeout(petImageFadeRef.current)
    petImageFadeRef.current = window.setTimeout(() => {
      setPetImageLayer((prev) => (prev.fading ? { ...prev, previous: '', fading: false } : prev))
    }, 480)
    return () => {
      if (petImageFadeRef.current) window.clearTimeout(petImageFadeRef.current)
    }
  }, [petActivity.displayImage, petRuntime.petImage])

  const petSpeechScriptRef = useRef(petRuntime.speech)
  petSpeechScriptRef.current = petRuntime.speech

  useEffect(() => {
    const script = petSpeechScriptRef.current
    if (!script?.key) return undefined
    if (petSpeechTimerRef.current) {
      window.clearTimeout(petSpeechTimerRef.current)
      petSpeechTimerRef.current = null
    }

    let cancelled = false
    let charIndex = 0
    let lineIndex = 0
    const lines = script.lines?.length ? script.lines : ['……']

    setPetSpeech((prev) => ({
      cueKey: script.key,
      typed: '',
      lineIndex: 0,
      logs: prev.cueKey && prev.cueKey !== script.key && prev.typed
        ? [...prev.logs, prev.typed].filter(Boolean).slice(-1)
        : (prev.cueKey === script.key ? prev.logs : []),
      speaking: true,
    }))

    const tick = () => {
      if (cancelled) return
      const line = lines[lineIndex] || ''
      if (charIndex < line.length) {
        charIndex += 1
        const typed = line.slice(0, charIndex)
        setPetSpeech((prev) => ({ ...prev, typed, speaking: true }))
        const ch = line[charIndex - 1]
        const fast = Boolean(script.fast)
        const delay = fast
          ? (/[，。！？、…~～]/.test(ch) ? 42 : /\s/.test(ch) ? 12 : 16)
          : (/[，。！？、…~～]/.test(ch) ? 100 : /\s/.test(ch) ? 32 : 42)
        petSpeechTimerRef.current = window.setTimeout(tick, delay)
        return
      }
      if (lineIndex < lines.length - 1) {
        petSpeechTimerRef.current = window.setTimeout(() => {
          if (cancelled) return
          setPetSpeech((prev) => ({
            ...prev,
            logs: [...prev.logs, line].filter(Boolean).slice(-1),
            typed: '',
            lineIndex: lineIndex + 1,
            speaking: true,
          }))
          lineIndex += 1
          charIndex = 0
          petSpeechTimerRef.current = window.setTimeout(tick, 260)
        }, 1100)
        return
      }
      setPetSpeech((prev) => ({ ...prev, speaking: false }))
    }

    petSpeechTimerRef.current = window.setTimeout(tick, 160)
    return () => {
      cancelled = true
      if (petSpeechTimerRef.current) {
        window.clearTimeout(petSpeechTimerRef.current)
        petSpeechTimerRef.current = null
      }
    }
  }, [petRuntime.speech.key])

  useEffect(() => {
    if (!open || mode !== 'minimized') return undefined
    // 执行中也保持轻量心跳：阶段长时间无变化时仍偶尔说话；阶段/节点变化仍靠 speech.key 即时刷新
    const base = Number(petRuntime.interaction?.chatter_interval_sec) || 15
    const sec = petRuntime.running
      ? Math.max(5, Math.min(12, Math.round(base * 0.45)))
      : Math.max(12, Math.min(60, base))
    const id = window.setInterval(() => {
      setPetChatterTick((n) => n + 1)
    }, sec * 1000)
    return () => window.clearInterval(id)
  }, [open, mode, petRuntime.running, petRuntime.interaction?.chatter_interval_sec])

  useEffect(() => {
    if (!petRuntime.petState) return undefined
    if (petPrevStateRef.current && petPrevStateRef.current !== petRuntime.petState) {
      setPetReact(true)
      setPetChatterTick((n) => n + 1)
      const timer = window.setTimeout(() => setPetReact(false), 680)
      petPrevStateRef.current = petRuntime.petState
      return () => window.clearTimeout(timer)
    }
    petPrevStateRef.current = petRuntime.petState
    return undefined
  }, [petRuntime.petState])

  useEffect(() => {
    if (!petSettingsMenuOpen) return undefined
    const onDown = (event) => {
      const root = petRef.current
      if (root && root.contains(event.target)) return
      setPetSettingsMenuOpen(false)
    }
    const onKey = (event) => {
      if (event.key === 'Escape') setPetSettingsMenuOpen(false)
    }
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [petSettingsMenuOpen])

  useEffect(() => {
    if (!petSettingsOpen) return undefined
    const previouslyFocused = document.activeElement
    const focusTimer = window.setTimeout(() => {
      settingsModalRef.current?.querySelector('button, input, select, textarea, [tabindex]:not([tabindex="-1"])')?.focus()
    }, 0)
    const onKey = (event) => {
      if (event.key === 'Escape') {
        setPetSettingsOpen(false)
        return
      }
      if (event.key !== 'Tab' || !settingsModalRef.current) return
      const focusable = [...settingsModalRef.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')]
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.clearTimeout(focusTimer)
      window.removeEventListener('keydown', onKey)
      previouslyFocused?.focus?.()
    }
  }, [petSettingsOpen])

  useEffect(() => {
    if (focusNodeId) setSelectedNodeId(focusNodeId)
  }, [focusNodeId])

  useEffect(() => {
    if (!open || mode !== 'expanded') return undefined
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      if (fullscreen) {
        setFullscreen(false)
        return
      }
      onModeChange?.('minimized')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, mode, onModeChange, fullscreen])

  useEffect(() => {
    if (!fullscreen) return undefined
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [fullscreen])

  useEffect(() => {
    if (mode !== 'expanded') setFullscreen(false)
  }, [mode])

  // 从桌宠展开时，离屏 React Flow 可能未及时吃到运行态；触发一次尺寸/重绘唤醒
  useEffect(() => {
    if (mode !== 'expanded' || typeof window === 'undefined') return undefined
    const kick = () => window.dispatchEvent(new Event('resize'))
    const t0 = window.setTimeout(kick, 0)
    const t1 = window.setTimeout(kick, 100)
    return () => {
      window.clearTimeout(t0)
      window.clearTimeout(t1)
    }
  }, [mode])

  useEffect(() => {
    const handleViewportResize = () => {
      const nextSize = clampSize(sizeRef.current.width, sizeRef.current.height)
      const nextPos = clampPos(posRef.current.x, posRef.current.y, nextSize)
      sizeRef.current = nextSize
      posRef.current = nextPos
      setSize(nextSize)
      setPos(nextPos)
      const currentPetSize = petSizeHint(petConfigRef.current.size)
      setFabPos((current) => clampFabPos(
        current.x,
        current.y,
        currentPetSize.width,
        currentPetSize.height,
      ))
    }
    window.addEventListener('resize', handleViewportResize)
    return () => window.removeEventListener('resize', handleViewportResize)
  }, [])

  useEffect(() => {
    const currentPetSize = petDisplaySize
    setFabPos((current) => clampFabPos(
      current.x,
      current.y,
      currentPetSize.width,
      currentPetSize.height,
    ))
  }, [petDisplaySize])

  useEffect(() => {
    saveLayout({ size, pos, fabPos, dockOpen, dockHeight })
  }, [size, pos, fabPos, dockOpen, dockHeight])

  useEffect(() => {
    setDockHeight((h) => clampDock(h, size.height))
  }, [size.height])

  const handleSelectNode = useCallback((nodeId) => {
    const id = String(nodeId || '').trim()
    if (!id) return
    setSelectedNodeId(id)
  }, [])

  const handleSelectionChange = useCallback((sel) => {
    const id = sel?.nodes?.[0]?.id || ''
    setSelectedNodeId(id)
  }, [])

  const resetToCenter = useCallback(() => {
    setPos(defaultPosition(size))
  }, [size])

  const applyPreset = useCallback((preset) => {
    if (typeof window === 'undefined') return
    let next
    if (preset === 'compact') next = clampSize(640, 430)
    else if (preset === 'wide') {
      next = clampSize(Math.min(1120, window.innerWidth - 40), Math.min(680, window.innerHeight - 40))
    } else next = defaultPanelSize()
    setSize(next)
    setPos(defaultPosition(next))
  }, [])

  const toggleFullscreen = useCallback(() => {
    setFullscreen((prev) => {
      if (!prev) {
        restoredLayoutRef.current = { size: { ...size }, pos: { ...pos } }
        return true
      }
      const restored = restoredLayoutRef.current
      if (restored?.size) {
        const restoredSize = clampSize(restored.size.width, restored.size.height)
        setSize(restoredSize)
        if (restored?.pos) setPos(clampPos(restored.pos.x, restored.pos.y, restoredSize))
      }
      restoredLayoutRef.current = null
      return false
    })
  }, [size, pos])

  const beginDrag = useCallback((event) => {
    if (fullscreen) return
    if (event.button !== 0) return
    if (event.target?.closest?.('button, a, input, textarea')) return
    event.preventDefault()
    const startX = event.clientX
    const startY = event.clientY
    const origin = { ...posRef.current }
    dragRef.current = { startX, startY, origin }
    const el = panelRef.current
    if (el) el.classList.add('is-dragging')

    const onMove = (ev) => {
      if (!dragRef.current) return
      const next = clampPos(
        dragRef.current.origin.x + (ev.clientX - dragRef.current.startX),
        dragRef.current.origin.y + (ev.clientY - dragRef.current.startY),
        sizeRef.current,
      )
      // 直接改 DOM，避免拖动时整板（含 React Flow）每帧重渲染
      if (panelRef.current) {
        panelRef.current.style.left = `${next.x}px`
        panelRef.current.style.top = `${next.y}px`
      }
      dragRef.current.last = next
    }
    const onUp = () => {
      const last = dragRef.current?.last
      dragRef.current = null
      if (panelRef.current) panelRef.current.classList.remove('is-dragging')
      if (last) {
        posRef.current = last
        setPos(last)
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }, [fullscreen])

  const beginResize = useCallback((event) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startY = event.clientY
    const origin = { ...size }
    resizeRef.current = { startX, startY, origin, originPos: { ...posRef.current } }
    const onMove = (ev) => {
      if (!resizeRef.current) return
      const next = clampSize(
        resizeRef.current.origin.width + (ev.clientX - resizeRef.current.startX),
        resizeRef.current.origin.height + (ev.clientY - resizeRef.current.startY),
      )
      const nextPos = clampPos(
        resizeRef.current.originPos.x,
        resizeRef.current.originPos.y,
        next,
      )
      if (panelRef.current) {
        panelRef.current.style.width = `${next.width}px`
        panelRef.current.style.height = `${next.height}px`
        panelRef.current.style.left = `${nextPos.x}px`
        panelRef.current.style.top = `${nextPos.y}px`
      }
      resizeRef.current.last = next
      resizeRef.current.lastPos = nextPos
    }
    const onUp = () => {
      const last = resizeRef.current?.last
      const lastPos = resizeRef.current?.lastPos
      resizeRef.current = null
      if (last) {
        sizeRef.current = last
        setSize(last)
      }
      if (lastPos) {
        posRef.current = lastPos
        setPos(lastPos)
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }, [size])

  const beginSplitResize = useCallback((event) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const startY = event.clientY
    const origin = dockHeight
    splitRef.current = { startY, origin }
    document.body.classList.add('wf-panel-resizing')
    const onMove = (ev) => {
      if (!splitRef.current) return
      // 向上拖增大 dock
      const delta = splitRef.current.startY - ev.clientY
      const next = clampDock(splitRef.current.origin + delta, size.height)
      if (dockRef.current) {
        dockRef.current.style.flexBasis = `${next}px`
        dockRef.current.style.height = `${next}px`
      }
      splitRef.current.last = next
    }
    const onUp = () => {
      const last = splitRef.current?.last
      splitRef.current = null
      document.body.classList.remove('wf-panel-resizing')
      if (last) setDockHeight(last)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }, [dockHeight, size.height])

  const triggerPetGesture = useCallback((gesture, holdMs) => {
    const ix = { ...DEFAULT_PET_INTERACTION, ...(petConfig.interaction || {}) }
    if (ix.enable_gestures === false) return
    if ((gesture === 'drag' || gesture === 'drop') && ix.drag_reply === false) return
    const line = pickGestureLine(gesture, ix, Date.now())
    const animKey = gesture === 'drag' || gesture === 'drop' ? 'walk' : 'idle'
    const duration = holdMs ?? motionDuration(
      petConfig.animations?.[animKey],
      gesture === 'drag' ? 2400 : gesture === 'drop' ? 1500 : 1100,
    )
    setPetGesture(gesture)
    if (petConfig.show_task !== false) {
      setPetForceSpeech({ key: `gesture:${gesture}:${Date.now()}`, lines: [line] })
    }
    if (petGestureTimerRef.current) window.clearTimeout(petGestureTimerRef.current)
    petGestureTimerRef.current = window.setTimeout(() => {
      setPetGesture('')
      setPetForceSpeech(null)
      petGestureTimerRef.current = null
    }, duration)
  }, [petConfig.interaction, petConfig.animations, petConfig.show_task])

  const beginFabDrag = useCallback((event) => {
    if (mode !== 'minimized') return
    if (event.button !== 0) return
    event.preventDefault()
    const rect = petRef.current?.getBoundingClientRect?.()
    const startX = event.clientX
    const startY = event.clientY
    const origin = { ...fabPosRef.current }
    const sizeHint = {
      width: rect?.width || DEFAULT_FAB_SIZE.width,
      height: rect?.height || DEFAULT_FAB_SIZE.height,
    }
    // 仅记录起点；真正移动超阈值后再进入拖拽/奔跑，避免「单击打开画布」也先闪跑再待机。
    fabDragRef.current = { startX, startY, origin, sizeHint, moved: false }

    const onMove = (ev) => {
      if (!fabDragRef.current) return
      const dx = ev.clientX - fabDragRef.current.startX
      const dy = ev.clientY - fabDragRef.current.startY
      if (Math.abs(dx) + Math.abs(dy) > 4) {
        if (!fabDragRef.current.moved) {
          fabDragRef.current.moved = true
          setPetDragging(true)
          if (petRef.current) petRef.current.classList.add('is-dragging')
          triggerPetGesture('drag', 2400)
        }
      }
      if (!fabDragRef.current.moved) return
      const next = clampFabPos(
        fabDragRef.current.origin.x + dx,
        fabDragRef.current.origin.y + dy,
        fabDragRef.current.sizeHint.width,
        fabDragRef.current.sizeHint.height,
      )
      const prevX = fabDragRef.current.last?.x ?? fabDragRef.current.origin.x
      let facingDir = fabDragRef.current.facing
        ?? (Number(petRef.current?.style?.getPropertyValue('--pet-facing')) || 1)
      if (Math.abs(next.x - prevX) > 1) {
        facingDir = next.x > prevX ? 1 : -1
      }
      fabPosRef.current = next
      fabDragRef.current.last = next
      fabDragRef.current.facing = facingDir
      if (petRef.current) {
        petRef.current.style.left = `${next.x}px`
        petRef.current.style.top = `${next.y}px`
        const rightwardFacing = petConfigRef.current?.animations?.walk?.direction === 'left' ? -1 : 1
        petRef.current.style.setProperty('--pet-facing', String(facingDir * rightwardFacing))
      }
    }
    const onUp = () => {
      const last = fabDragRef.current?.last
      const moved = !!fabDragRef.current?.moved
      const facingDir = fabDragRef.current?.facing
      fabDragRef.current = moved ? { suppressClick: true } : null
      setPetDragging(false)
      if (petRef.current) petRef.current.classList.remove('is-dragging')
      if (typeof facingDir === 'number') setPetFacing(facingDir)
      if (last) {
        fabPosRef.current = last
        setFabPos(last)
      }
      if (moved) {
        // 释放后回待机动画，同时说一句「放下」绑定话（不播额外动作条）
        setPetGesture('')
        const ix = { ...DEFAULT_PET_INTERACTION, ...(petConfigRef.current?.interaction || {}) }
        if (ix.enable_gestures !== false && ix.drag_reply !== false && petConfigRef.current?.show_task !== false) {
          const line = pickGestureLine('drop', ix, Date.now())
          setPetForceSpeech({ key: `drop:${Date.now()}`, lines: [line], fast: true })
          if (petGestureTimerRef.current) window.clearTimeout(petGestureTimerRef.current)
          petGestureTimerRef.current = window.setTimeout(() => {
            setPetForceSpeech(null)
            petGestureTimerRef.current = null
          }, 1600)
        }
        window.setTimeout(() => {
          if (fabDragRef.current?.suppressClick) fabDragRef.current = null
        }, 0)
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }, [mode, triggerPetGesture, setPetFacing])

  if (!open || typeof document === 'undefined') return null

  const {
    running,
    current,
    totalNodes,
    doneCount,
    hasError,
    idle,
    ended,
    petState,
    petImage,
    pct,
    chapterHint,
  } = petRuntime
  const displayAnimation = petActivity.displayAnimation
    ? { ...petActivity.displayAnimation, file: publicPetImage(petActivity.displayAnimation.file) }
    : null
  // direction 的含义是「向右移动时桌宠应朝哪边」，而非素材文件的隐含朝向。
  const rightwardFacing = displayAnimation?.direction === 'left' ? -1 : 1
  const displayPetIsGif = isPetGifSrc(petImageLayer.current || petImage)
  const activityPrefs = petActivity.prefs
  const label = workflowLabel || workflow?.name || workflow?.id || '章节工作流'
  const savePetConfig = (patch = {}) => {
    const currentConfig = petConfigRef.current
    const next = {
      ...currentConfig,
      ...patch,
      interaction: hydrateInteractionLines({
        ...DEFAULT_PET_INTERACTION,
        ...(currentConfig.interaction || {}),
        ...(patch.interaction || {}),
      }),
      activity_preferences: normalizeActivityPreferences({
        ...(currentConfig.activity_preferences || {}),
        ...(patch.activity_preferences || {}),
      }),
    }
    petConfigRef.current = next
    setPetConfig(next)
    setPetSaving(true)
    setPetSaveError('')
    const version = petSaveVersionRef.current + 1
    petSaveVersionRef.current = version
    const request = petSaveQueueRef.current
      .catch(() => null)
      .then(() => updateWorkflowPet({
        name: next.name,
        show_task: next.show_task,
        size: next.size,
        interaction: next.interaction,
        activity_preferences: next.activity_preferences,
      }))
      .then((res) => {
        if (version === petSaveVersionRef.current && res?.data) applyPetPayload(res.data)
        return res
      })
      .catch((error) => {
        if (version === petSaveVersionRef.current) {
          setPetSaveError(formatApiErrorMessage(error, '设置保存失败，请检查服务后重试'))
        }
        return null
      })
      .finally(() => {
        if (version === petSaveVersionRef.current) setPetSaving(false)
      })
    petSaveQueueRef.current = request
    return request
  }

  const savePetInteraction = (patch = {}) => {
    return savePetConfig({ interaction: patch })
  }

  const saveActivityPreferences = (patch = {}) => {
    return savePetConfig({ activity_preferences: patch })
  }

  const applyPetPayload = (data) => {
    if (!data) return
    const normalized = {
      ...data,
      interaction: hydrateInteractionLines({
        ...DEFAULT_PET_INTERACTION,
        ...(data.interaction || {}),
      }),
      activity_preferences: readActivityPreferences(data),
      packs: Array.isArray(data.packs) ? data.packs : [],
    }
    petConfigRef.current = normalized
    setPetConfig(normalized)
  }

  const settingsPos = petSettingsPos || defaultSettingsPos()

  const openPetSettings = (section = 'basic') => {
    setPetSettingsSection(section)
    setPetSettingsPos((prev) => prev || defaultSettingsPos())
    setPetSettingsOpen(true)
    setPetSettingsMenuOpen(false)
  }

  const beginSettingsDrag = (event) => {
    if (event.button !== 0) return
    if (event.target?.closest?.('button')) return
    event.preventDefault()
    event.stopPropagation()
    const panel = settingsModalRef.current
    const rect = panel?.getBoundingClientRect?.()
    const origin = petSettingsPos || defaultSettingsPos()
    settingsDragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      origin: { ...origin },
      width: rect?.width || 960,
      height: rect?.height || 720,
    }
    const onMove = (ev) => {
      if (!settingsDragRef.current) return
      const next = clampSettingsPos(
        settingsDragRef.current.origin.x + (ev.clientX - settingsDragRef.current.startX),
        settingsDragRef.current.origin.y + (ev.clientY - settingsDragRef.current.startY),
        settingsDragRef.current.width,
        settingsDragRef.current.height,
      )
      setPetSettingsPos(next)
    }
    const onUp = () => {
      settingsDragRef.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const fabTitle = running
    ? (current ? `执行中 · ${current}` : '工作流执行中')
    : hasError
      ? (runSummary?.title || '运行异常 · 点击查看')
      : ended
        ? (runSummary?.title || '工作流运行结束')
        : '工作流空闲'

  const headerSub = stageMessage
    || (running
      ? (current ? `正在执行 · ${current}` : '拖节点调整位置 · 空白处平移')
      : hasError
        ? (run?.lastErrorMessage || runSummary?.detail || '执行失败')
        : idle
          ? '空闲中，生成章节后会在这里显示节点进度'
          : (runSummary?.title
          ? `${runSummary.title} · 拖节点回看`
          : `已完成 ${doneCount}/${totalNodes || '—'} · 拖节点 / 空白处平移`))

  return createPortal(
    <div className="wf-writing-run-layer" aria-live="polite">
      {mode === 'minimized' ? (
        <div
          ref={petRef}
          className={[
            'wf-workflow-pet',
            `is-${petState}`,
            `action-${petActivity.behavior.action}`,
            `is-${petConfig.size || 'normal'}`,
            displayAnimation ? 'is-animated' : (displayPetIsGif ? 'is-gif' : 'is-static'),
            petReact ? 'is-react' : '',
            petSpeech.speaking ? 'is-talking' : '',
            petGesture ? `is-gesture-${petGesture}` : '',
            petActivity.behavior.animationState === 'walk' ? 'is-anim-walk' : '',
            ['rise', 'fall', 'climb'].includes(petActivity.behavior.animationState) ? 'is-anim-vertical' : '',
            petActivity.behavior.canWalk ? 'is-walking' : '',
            petActivity.behavior.moveAxis === 'y' ? `is-move-${petActivity.behavior.moveDir < 0 ? 'up' : 'down'}` : '',
          ].filter(Boolean).join(' ')}
          style={{
            left: fabPos.x,
            top: fabPos.y,
            width: petDisplaySize.width,
            height: petDisplaySize.height,
            '--pet-width': `${petDisplaySize.width}px`,
            '--pet-height': `${petDisplaySize.height}px`,
            '--pet-facing': petActivity.facing * rightwardFacing,
          }}
        >
          <button
            ref={fabRef}
            type="button"
            className="wf-workflow-pet-hit"
            onPointerDown={beginFabDrag}
            onClick={(event) => {
              if (fabDragRef.current?.suppressClick) {
                event.preventDefault()
                fabDragRef.current = null
                return
              }
              const ix = petRuntime.interaction || DEFAULT_PET_INTERACTION
              // 单击默认就是打开画布：不切奔跑/待机反馈，避免误打断当前姿态。
              if (ix.click_opens_canvas !== false) {
                onModeChange?.('expanded')
                return
              }
              triggerPetGesture('click')
            }}
            aria-label={`${petConfig.name || '桌宠'}：点击打开运行画布`}
            title={fabTitle}
          >
            <span className="wf-workflow-pet-stage">
              <span className="wf-workflow-pet-facing" aria-hidden>
                <span className="wf-workflow-pet-avatar">
                  {displayAnimation ? (
                    <PackedFramePlayer
                      key={`${petActivity.behavior.animationState}:${displayAnimation.frame_files?.[0] || displayAnimation.file}`}
                      frames={Array.isArray(displayAnimation.frame_files) ? displayAnimation.frame_files : []}
                      strip={displayAnimation.file}
                      columns={Math.max(
                        2,
                        Number(displayAnimation.frames || displayAnimation.columns) || 2,
                      )}
                      fps={displayAnimation.fps}
                      loop={displayAnimation.loop !== false}
                      className="is-runtime"
                      paused={Boolean(activityPrefs.reduced_motion)}
                      onFrameMetrics={handlePetFrameMetrics}
                      onComplete={() => {
                        if (petActivity.behavior.animationState === 'done') {
                          petActivity.setAutonomous('stand')
                          if (petGesture === 'click' || petGesture === 'press') setPetGesture('')
                        }
                      }}
                    />
                  ) : petImageLayer.previous ? (
                    <img className="is-prev" src={petImageLayer.previous} alt="" />
                  ) : null}
                  {!displayAnimation && (petImageLayer.current || petImage) ? (
                    <img
                      className={`is-curr${petImageLayer.fading ? ' is-enter' : ''}${displayPetIsGif ? ' is-gif' : ''}`}
                      src={petImageLayer.current || petImage}
                      alt=""
                      onLoad={(event) => handlePetFrameMetrics({
                        width: event.currentTarget.naturalWidth,
                        height: event.currentTarget.naturalHeight,
                      })}
                    />
                  ) : !displayAnimation ? (
                    <span className="wf-workflow-pet-default">✦</span>
                  ) : null}
                </span>
              </span>
            </span>
          </button>
          <div className="wf-workflow-pet-chrome">
            {petConfig.show_task !== false ? (
              <span className={`wf-workflow-pet-bubble is-chatter${petSpeech.speaking ? ' is-speaking' : ''}`}>
                <i className="wf-workflow-pet-bubble-tail" aria-hidden />
                <span className="wf-workflow-pet-speech">
                  <em className={petSpeech.speaking ? 'is-typing' : ''}>
                    {petSpeech.typed || '……'}
                    {petSpeech.speaking ? <b className="wf-workflow-pet-cursor" /> : null}
                  </em>
                </span>
              </span>
            ) : null}
            <button
              type="button"
              className={`wf-workflow-pet-settings${petSettingsMenuOpen || petSettingsOpen ? ' is-open' : ''}`}
              onClick={() => setPetSettingsMenuOpen((v) => !v)}
              title="桌宠设置"
            >
              ⚙
            </button>
            {petSettingsMenuOpen ? (
              <div className="wf-workflow-pet-settings-menu" role="menu">
                <strong>桌宠设置</strong>
                {PET_SETTINGS_NAV.map(([key, text, hint]) => (
                  <button key={key} type="button" role="menuitem" onClick={() => openPetSettings(key)}>
                    <span>{text}</span>
                    <small>{hint}</small>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {petSettingsOpen ? (
        <>
          <button
            type="button"
            className="wf-workflow-pet-settings-backdrop"
            aria-label="关闭设置"
            onClick={() => setPetSettingsOpen(false)}
          />
          <section
            ref={settingsModalRef}
            className="wf-workflow-pet-settings-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="workflow-pet-settings-title"
            style={{ left: settingsPos.x, top: settingsPos.y, transform: 'none' }}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <header className="wf-pet-settings-drag" onPointerDown={beginSettingsDrag}>
              <div className="wf-pet-settings-title">
                <div>
                  <strong id="workflow-pet-settings-title">桌宠设置</strong>
                  <small>拖动标题栏可移动窗口</small>
                </div>
              </div>
              <button
                type="button"
                className="wf-pet-settings-close"
                onClick={() => setPetSettingsOpen(false)}
                aria-label="关闭"
              >
                ×
              </button>
            </header>
            <aside aria-label="桌宠设置分类">
              {PET_SETTINGS_NAV.map(([key, text, hint]) => (
                <button
                  key={key}
                  type="button"
                  className={petSettingsSection === key ? 'is-active' : ''}
                  onClick={() => setPetSettingsSection(key)}
                  aria-current={petSettingsSection === key ? 'page' : undefined}
                >
                  <span>{text}</span>
                  <small>{hint}</small>
                </button>
              ))}
            </aside>
            <div className="wf-workflow-pet-settings-content">
              {petSettingsSection === 'basic' ? (
                <div className="wf-pet-settings-pane is-basic">
                  <header className="wf-pet-settings-pane-head">
                    <h4>基础设置</h4>
                    <p>存在感与页面活动，改完立即生效。</p>
                  </header>
                  <section className="wf-pet-settings-card">
                    <div className="wf-pet-settings-card-title">形象</div>
                    <div className="wf-pet-settings-inline">
                      <label className="wf-pet-field wf-pet-field-grow">
                        <span>名称</span>
                        <input
                          value={petConfig.name || ''}
                          maxLength="24"
                          onChange={(event) => setPetConfig((prev) => ({ ...prev, name: event.target.value }))}
                          onBlur={() => savePetConfig()}
                        />
                      </label>
                      <label className="wf-pet-field">
                        <span>尺寸</span>
                        <div className="wf-pet-segment">
                          {[['small', '小'], ['normal', '中'], ['large', '大']].map(([value, text]) => (
                            <button
                              key={value}
                              type="button"
                              className={(petConfig.size || 'normal') === value ? 'is-active' : ''}
                              onClick={() => savePetConfig({ size: value })}
                            >
                              {text}
                            </button>
                          ))}
                        </div>
                      </label>
                    </div>
                    <label className="wf-workflow-pet-toggle is-compact">
                      <input
                        type="checkbox"
                        checked={petConfig.show_task !== false}
                        onChange={(event) => savePetConfig({ show_task: event.target.checked })}
                      />
                      <span>显示碎碎念气泡</span>
                    </label>
                  </section>
                  <section className="wf-pet-settings-card">
                    <div className="wf-pet-settings-card-title">页面活动</div>
                    <label className="wf-workflow-pet-toggle is-compact">
                      <input
                        type="checkbox"
                        checked={activityPrefs.allow_walk !== false}
                        onChange={(event) => saveActivityPreferences({ allow_walk: event.target.checked })}
                      />
                      <span>空闲时自主行走（开跑先说话再移动）</span>
                    </label>
                    <div className="wf-pet-settings-form-grid">
                      <label className="wf-pet-field wf-pet-field-stack">
                        <span>开跑概率</span>
                        <select
                          value={String(activityPrefs.walk_probability ?? 70)}
                          onChange={(event) => saveActivityPreferences({ walk_probability: Number(event.target.value) })}
                          disabled={activityPrefs.allow_walk === false || activityPrefs.position_locked || activityPrefs.reduced_motion}
                        >
                          <option value="40">40% · 偏宅</option>
                          <option value="50">50% · 一半一半</option>
                          <option value="70">70% · 默认</option>
                          <option value="85">85% · 闲不住</option>
                          <option value="100">100% · 每次都跑</option>
                        </select>
                      </label>
                      <label className="wf-pet-field wf-pet-field-stack">
                        <span>漫游方向</span>
                        <select
                          value={String(activityPrefs.wander_axis || 'both')}
                          onChange={(event) => saveActivityPreferences({ wander_axis: event.target.value })}
                          disabled={activityPrefs.allow_walk === false || activityPrefs.position_locked || activityPrefs.reduced_motion}
                        >
                          <option value="both">左右 + 上下</option>
                          <option value="horizontal">仅左右跑</option>
                          <option value="vertical">仅上下移</option>
                        </select>
                      </label>
                      <label className="wf-pet-field wf-pet-field-stack">
                        <span>闲逛间隔</span>
                        <select
                          value={String(activityPrefs.wander_interval_sec || 12)}
                          onChange={(event) => saveActivityPreferences({ wander_interval_sec: Number(event.target.value) })}
                          disabled={activityPrefs.allow_walk === false}
                        >
                          <option value="8">约 8 秒</option>
                          <option value="12">约 12 秒</option>
                          <option value="18">约 18 秒</option>
                          <option value="30">约 30 秒</option>
                          <option value="60">约 60 秒</option>
                        </select>
                      </label>
                      <label className="wf-pet-field wf-pet-field-stack">
                        <span>单次时长</span>
                        <select
                          value={String(activityPrefs.walk_bout_sec || 5)}
                          onChange={(event) => saveActivityPreferences({ walk_bout_sec: Number(event.target.value) })}
                          disabled={activityPrefs.allow_walk === false}
                        >
                          <option value="3">约 3 秒</option>
                          <option value="5">约 5 秒</option>
                          <option value="8">约 8 秒</option>
                          <option value="12">约 12 秒</option>
                        </select>
                      </label>
                      <label className="wf-pet-field wf-pet-field-stack">
                        <span>行走速度</span>
                        <select
                          value={String(activityPrefs.speed || 1)}
                          onChange={(event) => saveActivityPreferences({ speed: Number(event.target.value) })}
                          disabled={activityPrefs.allow_walk === false}
                        >
                          <option value="0.65">慢速</option>
                          <option value="1">标准</option>
                          <option value="1.35">快速</option>
                        </select>
                      </label>
                    </div>
                    <div className="wf-pet-toggle-row">
                      <label className="wf-workflow-pet-toggle is-compact">
                        <input
                          type="checkbox"
                          checked={Boolean(activityPrefs.position_locked)}
                          onChange={(event) => saveActivityPreferences({ position_locked: event.target.checked })}
                        />
                        <span>锁定位置</span>
                      </label>
                      <label className="wf-workflow-pet-toggle is-compact">
                        <input
                          type="checkbox"
                          checked={Boolean(activityPrefs.reduced_motion)}
                          onChange={(event) => saveActivityPreferences({ reduced_motion: event.target.checked })}
                        />
                        <span>减少动态</span>
                      </label>
                    </div>
                    <div className="wf-pet-settings-card-foot">
                      <button type="button" className="wf-pet-studio-btn is-sm" onClick={() => setFabPos(defaultFabPosition())}>
                        重置宠物位置
                      </button>
                    </div>
                  </section>
                </div>
              ) : null}
              {petSettingsSection === 'status' ? (
                <div className="wf-pet-settings-pane is-status">
                  <header className="wf-pet-settings-pane-head">
                    <div className="wf-pet-status-head-row">
                      <div>
                        <h4>状态设置</h4>
                        <p>调节奏、互动开关，并按主题编辑话术。</p>
                      </div>
                      <div className="wf-pet-status-live" aria-label="当前桌宠状态">
                        <i className={`is-${petState}`} aria-hidden />
                        <span>{PET_STATES.find(([key]) => key === petState)?.[1] || '待机'}</span>
                      </div>
                    </div>
                  </header>

                  <section className="wf-pet-settings-card is-status-prefs-card">
                    <div className="wf-pet-settings-card-title">节奏与开关</div>
                    <div className="wf-pet-status-rows" role="group" aria-label="碎碎念与互动开关">
                      <label className="wf-pet-status-row">
                        <span className="wf-pet-status-row-copy">
                          <strong>碎碎念间隔</strong>
                          <em>空闲时主动说话的节奏</em>
                        </span>
                        <select
                          value={String(petConfig.interaction?.chatter_interval_sec || 15)}
                          onChange={(event) => savePetInteraction({ chatter_interval_sec: Number(event.target.value) })}
                        >
                          <option value="8">约 8 秒</option>
                          <option value="12">约 12 秒</option>
                          <option value="15">约 15 秒</option>
                          <option value="20">约 20 秒</option>
                          <option value="30">约 30 秒</option>
                          <option value="45">约 45 秒</option>
                        </select>
                      </label>
                      {[
                        ['enable_context_chatter', '摘取正文', '说话时偶尔带上当前写作片段', petConfig.interaction?.enable_context_chatter !== false],
                        ['redact_context_chatter', '隐私模式', '摘取正文时弱化敏感内容', petConfig.interaction?.redact_context_chatter === true],
                        ['enable_gestures', '手势反馈', '拖动等操作时给一点动作反馈', petConfig.interaction?.enable_gestures !== false],
                        ['drag_reply', '拖拽吐槽', '拖动宠物时说一句', petConfig.interaction?.drag_reply !== false],
                        ['click_opens_canvas', '点击开画布', '单击宠物打开工作流画布', petConfig.interaction?.click_opens_canvas !== false],
                        ['announce_walk', '开跑说话', '开始走动前提前说一句', petConfig.interaction?.announce_walk !== false],
                        ['announce_arrive', '到站说话', '走到目标后再说一句', petConfig.interaction?.announce_arrive !== false],
                      ].map(([key, label, hint, checked]) => (
                        <label key={key} className="wf-pet-status-row">
                          <span className="wf-pet-status-row-copy">
                            <strong>{label}</strong>
                            <em>{hint}</em>
                          </span>
                          <span className="wf-workflow-pet-toggle is-compact">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(event) => savePetInteraction({ [key]: event.target.checked })}
                            />
                          </span>
                        </label>
                      ))}
                    </div>
                  </section>

                  <section className="wf-pet-settings-card is-status-editor">
                    <div className="wf-pet-settings-card-title">话术编辑</div>
                    <div className="wf-pet-status-editor-layout">
                      <nav className="wf-pet-status-nav" aria-label="话术主题">
                        {PET_STATUS_TOPICS.map((group) => (
                          <div key={group.group} className="wf-pet-status-nav-group">
                            <span className="wf-pet-status-nav-label">{group.group}</span>
                            {group.items.map((item) => (
                              <button
                                key={item.key}
                                type="button"
                                className={statusTopicKey === item.key ? 'is-active' : ''}
                                aria-current={statusTopicKey === item.key ? 'true' : undefined}
                                onClick={() => setStatusTopicKey(item.key)}
                              >
                                {item.label}
                              </button>
                            ))}
                          </div>
                        ))}
                      </nav>

                      {(() => {
                        const topic = PET_STATUS_TOPIC_FLAT.find((item) => item.key === statusTopicKey)
                          || PET_STATUS_TOPIC_FLAT[0]
                        if (!topic) return null
                        return (
                          <div className="wf-pet-status-editor-body">
                            <div className="wf-pet-status-editor-meta">
                              <strong>{topic.label}</strong>
                              <p>{topic.hint}</p>
                            </div>
                            <label className="wf-pet-field wf-pet-field-stack">
                              <span>语料池<small>每行一句</small></span>
                              <textarea
                                className="wf-pet-chatter-textarea is-focused-editor"
                                rows={8}
                                value={petConfig.interaction?.[topic.key] ?? DEFAULT_PET_INTERACTION[topic.key] ?? ''}
                                onChange={(event) => setPetConfig((prev) => ({
                                  ...prev,
                                  interaction: {
                                    ...DEFAULT_PET_INTERACTION,
                                    ...(prev.interaction || {}),
                                    [topic.key]: event.target.value,
                                  },
                                }))}
                                onBlur={() => savePetInteraction()}
                              />
                            </label>
                            {topic.fixedKey ? (
                              <label className="wf-pet-field wf-pet-field-stack">
                                <span>{topic.fixedLabel}<small>留空则从语料池随机</small></span>
                                <input
                                  value={petConfig.interaction?.[topic.fixedKey] || ''}
                                  maxLength={40}
                                  placeholder={topic.fixedPlaceholder || '可选'}
                                  onChange={(event) => setPetConfig((prev) => ({
                                    ...prev,
                                    interaction: {
                                      ...DEFAULT_PET_INTERACTION,
                                      ...(prev.interaction || {}),
                                      [topic.fixedKey]: event.target.value,
                                    },
                                  }))}
                                  onBlur={() => savePetInteraction()}
                                />
                              </label>
                            ) : null}
                          </div>
                        )
                      })()}
                    </div>
                  </section>
                </div>
              ) : null}
              {petSettingsSection === 'appearance' ? (
                <PetAppearanceManager
                  petConfig={petConfig}
                  onPetConfigChange={applyPetPayload}
                  busy={petPackBusy || petSaving}
                  onBusyChange={(v) => {
                    setPetPackBusy(Boolean(v))
                  }}
                />
              ) : null}
              {petSaving ? <small className="wf-pet-saving">正在保存…</small> : null}
              {petSaveError ? <small className="wf-pet-saving is-error" role="status">{petSaveError}</small> : null}
            </div>
          </section>
        </>
      ) : null}
      <div
          ref={panelRef}
          className={[
            'wf-writing-run-panel wink-workflow-scope',
            running ? 'is-running' : '',
            hasError ? 'is-error' : '',
            dockOpen ? 'has-dock' : 'dock-collapsed',
            fullscreen ? 'is-fullscreen' : '',
            panelVisible ? '' : 'is-minimized-hidden',
          ].filter(Boolean).join(' ')}
          style={fullscreen ? undefined : {
            width: size.width,
            height: size.height,
            left: pos.x,
            top: pos.y,
          }}
          role="dialog"
          aria-label="工作流运行画布"
          aria-modal={fullscreen || undefined}
          aria-hidden={mode === 'minimized' || undefined}
        >
          <header className="wf-writing-run-header" onPointerDown={beginDrag}>
            <div className="wf-writing-run-header-main">
              <span className={`wf-writing-run-status${running ? ' is-on' : ''}${hasError ? ' is-err' : ''}`} aria-hidden />
              <div className="wf-writing-run-titles">
                <div className="wf-writing-run-title-row">
                  <strong>{label}</strong>
                  <span className="wf-writing-run-badge">
                    {running ? '执行中' : hasError ? '失败' : ended ? '结束' : '空闲'}
                  </span>
                  {chapterHint ? <span className="wf-writing-run-chapter">{chapterHint}</span> : null}
                </div>
                <p>{headerSub}</p>
              </div>
            </div>

            <div className="wf-writing-run-header-actions">
              {running && onStopRun ? (
                <button
                  type="button"
                  className="wf-writing-run-chip is-stop"
                  onClick={onStopRun}
                  disabled={runActionBusy}
                  title="停止当前正文工作流并保留已完成节点"
                >
                  {runActionBusy ? '正在停止…' : '停止并保留进度'}
                </button>
              ) : null}
              {!running && canResume && onResumeRun ? (
                <button
                  type="button"
                  className="wf-writing-run-chip is-resume"
                  onClick={onResumeRun}
                  disabled={runActionBusy}
                  title="从保存的当前节点继续生成正文"
                >
                  {runActionBusy ? '正在继续…' : '从断点继续'}
                </button>
              ) : null}
              <div className="wf-writing-run-meter" title={`${doneCount}/${totalNodes || '—'}`}>
                <span style={{ width: `${pct}%` }} />
                <em>{doneCount}/{totalNodes || '—'}</em>
              </div>
              {!fullscreen && (
                <div className="wf-writing-run-btn-group">
                  <button type="button" className="wf-writing-run-chip" onClick={() => applyPreset('compact')} title="紧凑">
                    紧凑
                  </button>
                  <button type="button" className="wf-writing-run-chip" onClick={() => applyPreset('wide')} title="宽屏">
                    宽屏
                  </button>
                  <button type="button" className="wf-writing-run-chip" onClick={resetToCenter} title="回到页面中央">
                    复位
                  </button>
                </div>
              )}
              <button
                type="button"
                className={`wf-writing-run-icon-btn${dockOpen ? ' is-active' : ''}`}
                onClick={() => setDockOpen((v) => !v)}
                title={dockOpen ? '隐藏下方运行信息' : '显示下方运行信息'}
              >
                详情
              </button>
              <button
                type="button"
                className={`wf-writing-run-icon-btn${fullscreen ? ' is-active' : ''}`}
                onClick={toggleFullscreen}
                title={fullscreen ? '退出全屏（Esc）' : '网页全屏'}
              >
                {fullscreen ? (
                  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
                    <path d="M5 3H3v2M11 3h2v2M5 13H3v-2M11 13h2v-2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
                  </svg>
                ) : (
                  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
                    <path d="M3 6V3h3M10 3h3v3M3 10v3h3M13 10v3h-3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                className="wf-writing-run-icon-btn"
                onClick={() => {
                  if (fullscreen) setFullscreen(false)
                  onModeChange?.('minimized')
                }}
                title="最小化到右下角"
              >
                <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
                  <path d="M3 8h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </button>
              <button
                type="button"
                className="wf-writing-run-icon-btn"
                onClick={() => {
                  if (running) {
                    if (fullscreen) setFullscreen(false)
                    onModeChange?.('minimized')
                  } else onClose?.()
                }}
                title={running ? '最小化（运行继续）' : '关闭面板'}
                aria-label={running ? '最小化' : '关闭'}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
                  <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </button>
            </div>
          </header>

          <div className="wf-writing-run-body wf-studio">
            <div className="wf-writing-run-canvas">
              {workflow ? (
                <WorkflowEditor
                  key={`${workflow.id || workflow.template_id || 'chapter-wf'}:writing-run`}
                  workflow={workflow}
                  readOnly
                  className="is-writing-run"
                  layout="default"
                  variant="preview"
                  activeNodeId={run?.activeNodeId || ''}
                  activeNodeIds={run?.activeNodeIds || []}
                  doneNodeIds={run?.doneNodeIds || []}
                  errorNodeId={run?.errorNodeId || ''}
                  nodeRunMap={canvasNodeRunMap}
                  selectedNodeId={selectedNodeId}
                  onSelectionChange={handleSelectionChange}
                  validationErrors={validation?.errors || []}
                />
              ) : (
                <div className="wf-writing-run-empty">暂无绑定工作流，无法展示节点画布</div>
              )}
              <div className="wf-writing-run-hint" aria-hidden>
                拖节点调整 · 空白处平移 · 滚轮缩放
              </div>
            </div>

            {dockOpen ? (
              <>
                <div
                  className="wf-writing-run-split wf-split-resizer wf-split-resizer--row"
                  role="separator"
                  aria-orientation="horizontal"
                  aria-label="拖拽调整画布与运行信息分区"
                  title="拖拽调整上下分区"
                  onPointerDown={beginSplitResize}
                />
                <div ref={dockRef} className="wf-writing-run-dock" style={{ flexBasis: dockHeight, height: dockHeight }}>
                  <WorkflowDock
                    workflow={workflow}
                    validation={validation}
                    runEvents={enrichedEvents}
                    nodeRunMap={enrichedNodeRunMap}
                    running={running}
                    tab={dockTab}
                    onTabChange={setDockTab}
                    onSelectNode={handleSelectNode}
                    onFocusNode={handleSelectNode}
                    writingLayout
                  />
                </div>
              </>
            ) : null}
          </div>

          {!fullscreen ? (
            <button
              type="button"
              className="wf-writing-run-resize"
              aria-label="拖拽调整面板大小"
              title="拖拽调整大小"
              onPointerDown={beginResize}
            />
          ) : null}
        </div>
    </div>,
    document.body,
  )
}
