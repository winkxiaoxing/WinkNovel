import { useEffect, useMemo, useRef, useState } from 'react'

import {
  PET_MOTION_TARGETS,
  PET_WIZARD_STEPS,
  PET_ASSET_PROMPT,
  PET_ASSET_PROMPT_EN,
  buildPetMotionPrompt,
  buildPetMotionPromptEn,
  countReadyMotions,
} from '../petConstants'
import {
  isPetImageFile,
  publicPetImage,
  loadImageFromFile,
  deflingeLightHalo,
  scrubPetStillDataUrl,
  cropMotionFrames,
  fitMotionCropsToContent,
  expandMotionCropsToContent,
  inspectMotionStrip,
  inferMotionColumns,
  fileToPngDataUrl,
} from '../spriteUtils'

const MOTION_FRAME_PRESETS = [4, 6, 8, 10, 12, 16, 20, 24]

function winkPetExportFilename() {
  const stamp = new Date().toISOString().slice(0, 10)
  return `wink-pet-packs-${stamp}.winkpet.json`
}

function downloadWinkPetBundle(bundle) {
  const blob = new Blob([JSON.stringify(bundle)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = winkPetExportFilename()
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function clampMotionFrameCount(value) {
  return Math.max(2, Math.min(24, Number(value) || 8))
}

/** 推断帧数：优先对齐常用档位（差 ≤1），否则保留推断值。 */
function snapMotionFrameCount(inferred) {
  const n = clampMotionFrameCount(inferred)
  if (MOTION_FRAME_PRESETS.includes(n)) return n
  let best = n
  let bestDist = Infinity
  for (const preset of MOTION_FRAME_PRESETS) {
    const dist = Math.abs(preset - n)
    if (dist < bestDist) {
      bestDist = dist
      best = preset
    }
  }
  return bestDist <= 1 ? best : n
}

function motionFrameOptions(current) {
  const n = clampMotionFrameCount(current)
  return [...new Set([...MOTION_FRAME_PRESETS, n])].sort((a, b) => a - b)
}

async function loadPetImageFromUrl(url, name = 'frame.png') {
  const response = await fetch(publicPetImage(url), { credentials: 'include' })
  if (!response.ok) throw new Error('读取图片失败')
  const blob = await response.blob()
  return loadImageFromFile(new File([blob], name, { type: blob.type || 'image/png' }))
}

function stitchFrameImages(images) {
  const list = images.filter(Boolean)
  if (!list.length) throw new Error('没有可打包的帧')
  const cellW = Math.max(1, ...list.map((img) => img.naturalWidth || img.width || 1))
  const cellH = Math.max(1, ...list.map((img) => img.naturalHeight || img.height || 1))
  const strip = document.createElement('canvas')
  strip.width = cellW * list.length
  strip.height = cellH
  const ctx = strip.getContext('2d')
  const frame_data_urls = list.map((img, index) => {
    const w = img.naturalWidth || img.width || 1
    const h = img.naturalHeight || img.height || 1
    const x = index * cellW + Math.round((cellW - w) / 2)
    const y = Math.round((cellH - h) / 2)
    ctx.drawImage(img, x, y)
    const frame = document.createElement('canvas')
    frame.width = cellW
    frame.height = cellH
    frame.getContext('2d').drawImage(strip, index * cellW, 0, cellW, cellH, 0, 0, cellW, cellH)
    return frame.toDataURL('image/png')
  })
  return { strip, frame_data_urls, columns: list.length }
}
import {
  uploadWorkflowPetImage,
  createWorkflowPetPack,
  duplicateWorkflowPetPack,
  renameWorkflowPetPack,
  activateWorkflowPetPack,
  deleteWorkflowPetPack,
  exportWorkflowPetPacks,
  importWorkflowPetPacks,
  clearWorkflowPetPackImage,
  uploadWorkflowPetAnimation,
  clearWorkflowPetPackAnimation,
  updateWorkflowPetAnimationSettings,
} from '../api/petApi'
import PackedFramePlayer from '../runtime/PackedFramePlayer'
import { formatApiErrorMessage } from '../../workflowApiError'
import { PetPackExportModal, PetPackImportModal } from './PetPackIOModals'

/** 原型图 → 七组动作条。原型图沿用 idle 资源键，只为兼容运行时回退。 */
export default function PetAppearanceManager({ petConfig, onPetConfigChange, busy = false, onBusyChange }) {
  const [view, setView] = useState('library')
  const [editingPackId, setEditingPackId] = useState('')
  const [wizardStep, setWizardStep] = useState('prototype')
  const [draftName, setDraftName] = useState('')
  const [promptCopied, setPromptCopied] = useState('')
  const [motionPromptCopied, setMotionPromptCopied] = useState('')
  const [notice, setNotice] = useState('')
  const [prototypeDragging, setPrototypeDragging] = useState(false)
  const [motionDragging, setMotionDragging] = useState(false)
  const [motionTab, setMotionTab] = useState('idle')
  const [motionPromptFrames, setMotionPromptFrames] = useState(8)
  const [pendingMotion, setPendingMotion] = useState(null)
  const [motionCrops, setMotionCrops] = useState([])
  const [activeCropFrame, setActiveCropFrame] = useState(0)
  const [motionCropPreviewUrl, setMotionCropPreviewUrl] = useState('')
  const [motionCropFrameUrls, setMotionCropFrameUrls] = useState([])
  const [packedCellAspect, setPackedCellAspect] = useState(1)
  const cropBoardRef = useRef(null)
  const cropDragRef = useRef(null)
  const cropRafRef = useRef(0)
  const [ioPanel, setIoPanel] = useState(null)

  const packs = Array.isArray(petConfig?.packs) ? petConfig.packs : []
  const editingPack = packs.find((pack) => pack.id === editingPackId) || null
  const images = editingPack?.images || {}
  const animations = useMemo(
    () => editingPack?.animations || {},
    [editingPack?.animations],
  )
  const prototypeSrc = publicPetImage(images.idle || '')
  const hasPrototype = Boolean(prototypeSrc)
  const motionCount = countReadyMotions(animations)
  const setBusy = (value) => onBusyChange?.(value)
  const flash = (message) => {
    setNotice(message)
    window.setTimeout(() => setNotice((current) => (current === message ? '' : current)), 3200)
  }

  useEffect(() => {
    if (editingPack) setDraftName(editingPack.name || '')
  }, [editingPack])

  useEffect(() => {
    const saved = animations[motionTab]
    if (pendingMotion || !saved?.file) return undefined
    let alive = true
    const img = new Image()
    img.onload = () => {
      if (!alive) return
      // 单帧文件用自身宽高；整条则按帧数拆成单格宽高比。
      const isFrameFile = Boolean(saved.frame_files?.[0])
      const cols = Math.max(2, Number(saved.frames || saved.columns) || 2)
      const cellW = Math.max(1, isFrameFile ? (img.naturalWidth || 1) : (img.naturalWidth || 0) / cols)
      const cellH = Math.max(1, img.naturalHeight || 1)
      setPackedCellAspect(cellW / cellH)
    }
    img.src = publicPetImage(saved.frame_files?.[0] || saved.file)
    return () => { alive = false }
  }, [pendingMotion, motionTab, animations])

  useEffect(() => {
    if (!pendingMotion) {
      setMotionCropPreviewUrl('')
      setMotionCropFrameUrls([])
      return undefined
    }
    const columns = Math.max(2, motionCrops.length || motionPromptFrames)
    const refresh = window.setTimeout(() => {
      try {
        // cropMotionFrames 已去白底并按内容最大宽高 pack。
        const packed = deflingeLightHalo(cropMotionFrames(pendingMotion.image, columns, motionCrops), { passes: 1 })
        const cellW = Math.max(1, Math.round(packed.width / columns))
        const cellH = Math.max(1, packed.height)
        setPackedCellAspect(cellW / cellH)
        setMotionCropPreviewUrl(packed.toDataURL('image/png'))
        setMotionCropFrameUrls(Array.from({ length: columns }, (_, index) => {
          const frameCanvas = document.createElement('canvas')
          frameCanvas.width = cellW
          frameCanvas.height = cellH
          frameCanvas.getContext('2d').drawImage(packed, index * cellW, 0, cellW, cellH, 0, 0, cellW, cellH)
          return frameCanvas.toDataURL('image/png')
        }))
      } catch {
        setMotionCropPreviewUrl('')
        setMotionCropFrameUrls([])
      }
    }, 140)
    return () => window.clearTimeout(refresh)
  }, [pendingMotion, motionCrops, motionPromptFrames])

  const openWizard = (packId, step = 'prototype') => {
    setEditingPackId(packId)
    setWizardStep(step === 'motion' ? 'motion' : 'prototype')
    setMotionTab('idle')
    setPendingMotion(null)
    setView('wizard')
  }
  const backToLibrary = () => {
    setView('library')
    setEditingPackId('')
    setWizardStep('prototype')
    setPendingMotion(null)
  }
  const savePackName = async () => {
    const name = String(draftName || '').trim()
    if (!editingPackId || !name || name === editingPack?.name) return
    try {
      const res = await renameWorkflowPetPack(editingPackId, name)
      if (res.data) onPetConfigChange?.(res.data)
    } catch (error) {
      flash(formatApiErrorMessage(error, '重命名失败'))
    }
  }
  const createPack = async () => {
    if (busy) return
    setBusy(true)
    try {
      const res = await createWorkflowPetPack(`形象${packs.length + 1}`)
      if (!res.data) return
      onPetConfigChange?.(res.data)
      const created = (res.data.packs || []).find((pack) => !packs.some((old) => old.id === pack.id))
      if (created?.id) openWizard(created.id)
    } catch (error) {
      flash(formatApiErrorMessage(error, '创建形象失败'))
    } finally { setBusy(false) }
  }
  const duplicatePack = async (pack) => {
    if (!pack?.id || busy) return
    setBusy(true)
    try {
      const res = await duplicateWorkflowPetPack(pack.id, `${pack.name || '形象'} 副本`)
      if (res.data) onPetConfigChange?.(res.data)
      flash('已复制原型图与全部动作条')
    } catch (error) {
      flash(formatApiErrorMessage(error, '复制形象失败'))
    } finally { setBusy(false) }
  }
  const activate = async (packId, stay = false) => {
    if (!packId || busy) return
    setBusy(true)
    try {
      const res = await activateWorkflowPetPack(packId)
      if (res.data) onPetConfigChange?.(res.data)
      flash('已启用该形象')
      if (!stay) backToLibrary()
    } catch (error) {
      flash(formatApiErrorMessage(error, '启用失败'))
    } finally { setBusy(false) }
  }
  const removePack = async (pack) => {
    if (!pack || pack.is_active || !window.confirm(`确定删除「${pack?.name}」吗？`)) return
    setBusy(true)
    try {
      const res = await deleteWorkflowPetPack(pack.id)
      if (res.data) onPetConfigChange?.(res.data)
    } catch (error) {
      flash(formatApiErrorMessage(error, '删除形象失败'))
    } finally { setBusy(false) }
  }
  const exportPacks = async (packIds = []) => {
    if (busy) return
    if (!packIds.length && packs.length === 0) {
      flash('形象库为空，无法导出')
      return
    }
    setBusy(true)
    try {
      const res = await exportWorkflowPetPacks(packIds)
      const bundle = res.data
      if (!bundle || bundle.format !== 'wink-desktop-pet-packs') {
        throw new Error('导出结果无效')
      }
      if (!bundle.packCount) {
        const reason = bundle.skipped?.[0]?.reason
        throw new Error(reason || '没有可导出的形象')
      }
      downloadWinkPetBundle(bundle)
      const skip = Array.isArray(bundle.skipped) ? bundle.skipped.length : 0
      flash(skip ? `已导出 ${bundle.packCount} 个形象（跳过 ${skip} 个）` : `已导出 ${bundle.packCount} 个形象`)
      setIoPanel(null)
    } catch (error) {
      const message = formatApiErrorMessage(error, '导出形象失败')
      flash(message)
      throw new Error(message)
    } finally { setBusy(false) }
  }
  const importPacksFromBundle = async (bundle) => {
    if (!bundle || busy) return
    setBusy(true)
    try {
      const res = await importWorkflowPetPacks(bundle)
      const summary = res.data?.import_summary || {}
      if (res.data) {
        const { import_summary: _ignored, ...petConfigNext } = res.data
        onPetConfigChange?.(petConfigNext)
      }
      const count = Number(summary.imported_count || 0)
      const skipped = Array.isArray(summary.skipped) ? summary.skipped.length : 0
      flash(skipped ? `已导入 ${count} 个形象（跳过 ${skipped} 个）` : `已导入 ${count} 个形象`)
      setIoPanel(null)
    } catch (error) {
      const message = formatApiErrorMessage(error, '导入形象失败')
      flash(message)
      throw new Error(message)
    } finally {
      setBusy(false)
    }
  }
  const openImportPanel = () => {
    if (busy) return
    setIoPanel({ type: 'import' })
  }
  const openExportPanel = (packIds = null) => {
    if (busy) return
    if (packs.length === 0) {
      flash('形象库为空，无法导出')
      return
    }
    setIoPanel({
      type: 'export',
      selectedIds: Array.isArray(packIds) && packIds.length ? packIds : null,
    })
  }
  const copy = async (text, mark) => {
    try {
      await navigator.clipboard.writeText(text)
      if (mark.startsWith('prototype')) setPromptCopied(mark)
      else setMotionPromptCopied(mark)
      window.setTimeout(() => {
        if (mark.startsWith('prototype')) setPromptCopied((current) => (current === mark ? '' : current))
        else setMotionPromptCopied((current) => (current === mark ? '' : current))
      }, 1600)
    } catch { flash('复制失败，请手动选中文本') }
  }
  const uploadPrototype = async (file) => {
    if (!isPetImageFile(file)) {
      flash('请上传 PNG、JPG 或 WebP 原型图')
      return
    }
    setBusy(true)
    try {
      await loadImageFromFile(file)
      const dataUrl = await scrubPetStillDataUrl(await fileToPngDataUrl(file))
      const res = await uploadWorkflowPetImage('idle', dataUrl, editingPackId)
      if (res.data) onPetConfigChange?.(res.data)
      flash('原型图已保存；后续所有动作请以它为唯一参考')
    } catch (error) {
      flash(formatApiErrorMessage(error, '原型图上传失败'))
    } finally { setBusy(false) }
  }
  const clearPrototype = async () => {
    if (!editingPackId || busy || !window.confirm('清除原型图？已保存的动作条不会删除。')) return
    setBusy(true)
    try {
      const res = await clearWorkflowPetPackImage(editingPackId, 'idle')
      if (res.data) onPetConfigChange?.(res.data)
    } catch (error) {
      flash(formatApiErrorMessage(error, '清除原型图失败'))
    } finally { setBusy(false) }
  }
  const uploadMotion = async (state, file) => {
    if (!isPetImageFile(file)) {
      flash('请上传 PNG、JPG、WebP 或 GIF 格式的 1×N 动作条')
      return
    }
    try {
      const image = await loadImageFromFile(file)
      const frames = snapMotionFrameCount(inferMotionColumns(image))
      setMotionPromptFrames(frames)
      setMotionCrops(fitMotionCropsToContent(image, frames))
      setActiveCropFrame(0)
      setPendingMotion({ state, image, src: image.currentSrc || image.src || '' })
      flash(`已自动识别为 ${frames} 帧，可加减框或下拉修改`)
    } catch (error) {
      flash(formatApiErrorMessage(error, '动作条上传失败'))
    }
  }
  const changeMotionFrameCount = (value) => {
    const frames = clampMotionFrameCount(value)
    setMotionPromptFrames(frames)
    if (pendingMotion) {
      setMotionCrops(fitMotionCropsToContent(pendingMotion.image, frames))
      setActiveCropFrame(0)
      flash(`已切换为 ${frames} 帧，并按内容重新贴合裁切框`)
    }
  }
  const deleteMotionFrame = async (state, frameIndex) => {
    const animation = animations[state]
    if (!animation?.file || busy || pendingMotion) return
    const count = Math.max(2, Number(animation.frames || animation.columns) || 2)
    if (count <= 2) {
      flash('至少保留 2 帧')
      return
    }
    const index = Math.max(0, Math.min(count - 1, Number(frameIndex) || 0))
    setBusy(true)
    try {
      // 优先直接切打包条，避免并行拉多张分帧；源图不重传，由后端保留 source_file
      const stripImage = await loadPetImageFromUrl(animation.file, `${state}-animation.png`)
      const cellW = Math.max(1, Math.round((stripImage.naturalWidth || stripImage.width) / count))
      const cellH = Math.max(1, stripImage.naturalHeight || stripImage.height || 1)
      const frameImages = await Promise.all(Array.from({ length: count }, async (_, i) => {
        if (i === index) return null
        const canvas = document.createElement('canvas')
        canvas.width = cellW
        canvas.height = cellH
        canvas.getContext('2d').drawImage(
          stripImage,
          i * cellW, 0, cellW, cellH,
          0, 0, cellW, cellH,
        )
        const blob = await new Promise((resolve, reject) => {
          canvas.toBlob((next) => (next ? resolve(next) : reject(new Error('导出帧失败'))), 'image/png')
        })
        return loadImageFromFile(new File([blob], `${state}-frame-${i + 1}.png`, { type: 'image/png' }))
      }))
      const kept = frameImages.filter(Boolean)
      const { strip, frame_data_urls, columns } = stitchFrameImages(kept)
      const res = await uploadWorkflowPetAnimation(state, {
        data_url: strip.toDataURL('image/png'),
        columns,
        frames: columns,
        // 不重传 source，减小体积；后端会保留原 source_file
        source_data_url: '',
        crops: [],
        frame_data_urls,
        fps: Math.min(10, Number(animation.fps) || 6),
        loop: animation.loop !== false,
      }, editingPackId)
      if (res.data) onPetConfigChange?.(res.data)
      setMotionPromptFrames(columns)
      flash(`已删除第 ${index + 1} 帧，现为 ${columns} 帧`)
    } catch (error) {
      const detail = formatApiErrorMessage(error, '删帧失败')
      flash(/network\s*error|timeout|exceeded/i.test(String(detail)) ? '删帧上传超时或网络中断，请重试' : (detail || '删帧失败'))
    } finally {
      setBusy(false)
    }
  }
  const reopenMotionCrop = async (state, animation) => {
    if (!animation?.file || busy) return
    setBusy(true)
    try {
      const candidates = [animation.source_file, animation.file].filter(Boolean)
      let image = null
      let lastError = null
      for (const candidate of candidates) {
        try {
          const response = await fetch(publicPetImage(candidate), { credentials: 'include' })
          if (!response.ok) throw new Error('读取已保存动作条失败')
          const blob = await response.blob()
          image = await loadImageFromFile(new File([blob], `${state}-animation.png`, { type: blob.type || 'image/png' }))
          break
        } catch (error) {
          lastError = error
        }
      }
      if (!image) throw lastError || new Error('读取已保存动作条失败')
      const frames = clampMotionFrameCount(animation.frames || animation.columns || motionPromptFrames)
      setMotionPromptFrames(frames)
      const savedCrops = Array.isArray(animation.crops) && animation.crops.length === frames
        ? animation.crops.map((crop) => ({
          x: Number(crop?.x) || 0,
          y: Number(crop?.y) || 0,
          w: Math.max(0.08, Number(crop?.w) || 1),
          h: Math.max(0.08, Number(crop?.h) || 1),
        }))
        : []
      // 保留上次调整；若旧框明显裁掉脑袋/身子，则自动扩展到罩住角色。
      // 删帧后 crops 已清空，会按当前帧数重新贴合。
      const nextCrops = savedCrops.length
        ? expandMotionCropsToContent(image, frames, savedCrops)
        : fitMotionCropsToContent(image, frames)
      setMotionCrops(nextCrops)
      setActiveCropFrame(0)
      setPendingMotion({ state, image, src: image.currentSrc || image.src || '' })
      flash(savedCrops.length ? '已载入裁切框（若旧框裁切过紧已自动扩展），可用 −/+ 改帧数' : '已按角色内容贴合裁切框，可用 −/+ 改帧数')
    } catch (error) {
      flash(error?.message || '无法载入已保存动作条')
    } finally { setBusy(false) }
  }
  const confirmMotionCrop = async () => {
    if (!pendingMotion || busy) return
    setBusy(true)
    try {
      const columns = motionPromptFrames
      // 去白底 + 按内容最大宽高 pack，再落盘。
      const strip = deflingeLightHalo(cropMotionFrames(pendingMotion.image, columns, motionCrops), { passes: 1 })
      const inspection = inspectMotionStrip(strip, columns)
      if (!inspection.valid) throw new Error(`动作条未保存：${inspection.reason}`)
      const cellW = Math.max(1, Math.round(strip.width / columns))
      const cellH = Math.max(1, strip.height)
      const frame_data_urls = Array.from({ length: columns }, (_, index) => {
        const frameCanvas = document.createElement('canvas')
        frameCanvas.width = cellW
        frameCanvas.height = cellH
        frameCanvas.getContext('2d').drawImage(strip, index * cellW, 0, cellW, cellH, 0, 0, cellW, cellH)
        return frameCanvas.toDataURL('image/png')
      })
      const sourceCanvas = document.createElement('canvas')
      sourceCanvas.width = pendingMotion.image.naturalWidth || pendingMotion.image.width
      sourceCanvas.height = pendingMotion.image.naturalHeight || pendingMotion.image.height
      sourceCanvas.getContext('2d').drawImage(pendingMotion.image, 0, 0)
      const res = await uploadWorkflowPetAnimation(pendingMotion.state, {
        data_url: strip.toDataURL('image/png'), columns, frames: columns,
        source_data_url: sourceCanvas.toDataURL('image/png'), crops: motionCrops,
        frame_data_urls,
        fps: pendingMotion.state === 'walk' ? 8 : 6, loop: pendingMotion.state !== 'done',
      }, editingPackId)
      if (res.data) onPetConfigChange?.(res.data)
      flash(`${PET_MOTION_TARGETS.find(([key]) => key === pendingMotion.state)?.[1]} 动作已保存（${columns} 帧）`)
      setPendingMotion(null)
    } catch (error) {
      flash(formatApiErrorMessage(error, '动作条保存失败'))
    } finally { setBusy(false) }
  }
  const beginCropDrag = (kind, event, frameIndex = activeCropFrame) => {
    event.preventDefault()
    event.stopPropagation()
    const board = cropBoardRef.current?.getBoundingClientRect()
    if (!board) return
    const columns = Math.max(2, motionCrops.length || motionPromptFrames)
    const index = Math.max(0, Math.min(columns - 1, frameIndex))
    setActiveCropFrame(index)
    const crop = motionCrops[index] || { x: 0, y: 0, w: 1, h: 1 }
    cropDragRef.current = { kind, board, columns, index, startX: event.clientX, startY: event.clientY, crop }
    const onMove = (moveEvent) => {
      const drag = cropDragRef.current
      if (!drag) return
      const dx = (moveEvent.clientX - drag.startX) / (drag.board.width / drag.columns)
      const dy = (moveEvent.clientY - drag.startY) / drag.board.height
      const min = 0.08
      let { x, y, w, h } = drag.crop
      if (drag.kind === 'move') { x += dx; y += dy }
      if (drag.kind.includes('e')) w += dx
      if (drag.kind.includes('s')) h += dy
      if (drag.kind.includes('w')) { x += dx; w -= dx }
      if (drag.kind.includes('n')) { y += dy; h -= dy }
      w = Math.max(min, Math.min(3, w)); h = Math.max(min, Math.min(1, h))
      x = Math.max(-1, Math.min(2, x)); y = Math.max(0, Math.min(1 - h, y))
      const next = { x, y, w, h }
      if (cropRafRef.current) window.cancelAnimationFrame(cropRafRef.current)
      cropRafRef.current = window.requestAnimationFrame(() => setMotionCrops((current) => current.map((item, index) => (index === drag.index ? next : item))))
    }
    const onUp = () => {
      cropDragRef.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }
  const clearMotion = async (state) => {
    if (!editingPackId || busy) return
    setBusy(true)
    try {
      const res = await clearWorkflowPetPackAnimation(editingPackId, state)
      if (res.data) onPetConfigChange?.(res.data)
    } catch (error) {
      flash(formatApiErrorMessage(error, '清除动作失败'))
    } finally { setBusy(false) }
  }
  const saveMotionSettings = async (state, patch) => {
    if (!editingPackId || !animations[state] || busy) return
    setBusy(true)
    try {
      const res = await updateWorkflowPetAnimationSettings(editingPackId, state, patch)
      if (res.data) onPetConfigChange?.(res.data)
    } catch (error) {
      flash(formatApiErrorMessage(error, '播放参数保存失败'))
    } finally { setBusy(false) }
  }

  const Notice = notice ? <div className="wf-pet-studio-toast" role="status">{notice}</div> : null
  if (view === 'library') {
    return (
    <div className="wf-pet-studio wf-pet-studio-library">
      <header className="wf-pet-studio-top">
        <div className="wf-pet-studio-top-text">
          <h4>形象库</h4>
          <p>管理宠物形象：先上传原型图，再补齐动作帧。支持 .winkpet.json 一键导入导出。</p>
        </div>
        <div className="wf-pet-studio-top-actions">
          <button type="button" className="wf-pet-studio-btn" disabled={busy} onClick={openImportPanel}>导入</button>
          <button type="button" className="wf-pet-studio-btn" disabled={busy || packs.length === 0} onClick={() => openExportPanel()}>导出</button>
          <button type="button" className="wf-pet-studio-btn is-primary" onClick={createPack} disabled={busy}>新建</button>
        </div>
      </header>
      {Notice}
      <div className="wf-pet-studio-rows">
        {packs.map((pack) => {
          const prototype = Boolean(pack.images?.idle)
          const motions = countReadyMotions(pack.animations)
          return (
            <article key={pack.id} className={`wf-pet-studio-row${pack.is_active ? ' is-active' : ''}`}>
              <div className="wf-pet-studio-row-cover" onClick={() => openWizard(pack.id, prototype ? 'motion' : 'prototype')}>
                {pack.cover ? <img src={publicPetImage(pack.cover)} alt="" loading="lazy" /> : <span>✦</span>}
              </div>
              <div className="wf-pet-studio-row-main" onClick={() => openWizard(pack.id, prototype ? 'motion' : 'prototype')}>
                <div className="wf-pet-studio-row-title">
                  <strong>{pack.name || pack.id}</strong>
                  {pack.is_active ? <em>使用中</em> : null}
                </div>
                <p>{prototype ? '原型图已就绪' : '等待原型图'} · {motions}/{PET_MOTION_TARGETS.length} 动作</p>
              </div>
              <div className="wf-pet-studio-row-actions">
                <button type="button" className="wf-pet-studio-btn is-sm" disabled={busy} onClick={() => openWizard(pack.id, prototype ? 'motion' : 'prototype')}>编辑</button>
                {pack.is_active
                  ? <span className="wf-pet-studio-badge">已启用</span>
                  : <button type="button" className="wf-pet-studio-btn is-primary is-sm" disabled={busy || !prototype} onClick={() => activate(pack.id)}>启用</button>}
                <button type="button" className="wf-pet-studio-btn is-sm" disabled={busy} onClick={() => openExportPanel([pack.id])}>导出</button>
                <button type="button" className="wf-pet-studio-btn is-sm" disabled={busy} onClick={() => duplicatePack(pack)}>复制</button>
                <button type="button" className="wf-pet-studio-link is-danger" disabled={busy || pack.is_active} onClick={() => removePack(pack)}>删除</button>
              </div>
            </article>
          )
        })}
      </div>
      {packs.length === 0 ? (
        <div className="wf-pet-studio-empty">
          <p>从一张干净的全身原型图开始，再逐一补齐动作。也可直接导入 .winkpet.json。</p>
          <div className="wf-pet-studio-empty-actions">
            <button type="button" className="wf-pet-studio-btn" disabled={busy} onClick={openImportPanel}>导入形象</button>
            <button type="button" className="wf-pet-studio-btn is-primary" onClick={createPack}>新建形象</button>
          </div>
        </div>
      ) : null}
      <PetPackImportModal
        open={ioPanel?.type === 'import'}
        busy={busy}
        onClose={() => !busy && setIoPanel(null)}
        onConfirm={importPacksFromBundle}
      />
      <PetPackExportModal
        open={ioPanel?.type === 'export'}
        busy={busy}
        packs={packs}
        initialSelectedIds={ioPanel?.type === 'export' ? ioPanel.selectedIds : null}
        onClose={() => !busy && setIoPanel(null)}
        onConfirm={exportPacks}
      />
    </div>
    )
  }

  const motionKey = motionTab
  const motionLabel = PET_MOTION_TARGETS.find(([key]) => key === motionKey)?.[1] || motionKey
  const motionAnim = animations[motionKey] || null
  const cropColumns = Math.max(2, motionCrops.length || motionPromptFrames)
  const livePackedPreview = Boolean(pendingMotion && motionCropPreviewUrl)
  const packedFrameCount = livePackedPreview
    ? cropColumns
    : Math.max(2, Number(motionAnim?.frames || motionAnim?.columns) || 2)
  const packedFrameFiles = !livePackedPreview && Array.isArray(motionAnim?.frame_files) && motionAnim.frame_files.length === packedFrameCount
    ? motionAnim.frame_files
    : null
  const packedStripSrc = livePackedPreview ? motionCropPreviewUrl : (motionAnim?.file || '')
  const previewFrameUrls = livePackedPreview
    ? motionCropFrameUrls
    : (Array.isArray(motionAnim?.frame_files) && motionAnim.frame_files.length
      ? motionAnim.frame_files
      : [])
  const previewFps = livePackedPreview
    ? (pendingMotion.state === 'walk' ? 8 : 6)
    : Math.min(10, Number(motionAnim?.fps) || 6)
  const previewLoop = livePackedPreview
    ? pendingMotion.state !== 'done'
    : motionAnim?.loop !== false
  const showPackedFrames = livePackedPreview || Boolean(motionAnim)
  const MOTION_TAB_SHORT = {
    idle: '待机',
    busy: '工作',
    done: '完成',
    error: '异常',
    walk: '奔跑',
    rise: '上移',
    fall: '下移',
  }

  return (
    <div className="wf-pet-studio wf-pet-studio-wizard">
      <header className="wf-pet-studio-top">
        <div className="wf-pet-studio-top-text">
          <button type="button" className="wf-pet-studio-back" onClick={backToLibrary}>← 返回形象库</button>
          <div className="wf-pet-studio-title-row">
            <input
              className="wf-pet-studio-name"
              value={draftName}
              maxLength={24}
              placeholder="形象名称"
              onChange={(event) => setDraftName(event.target.value)}
              onBlur={savePackName}
            />
            <span className="wf-pet-studio-meta">已完成 {motionCount}/{PET_MOTION_TARGETS.length} 组动作</span>
            {editingPack?.is_active
              ? <span className="wf-pet-studio-badge">使用中</span>
              : (
                <button
                  type="button"
                  className="wf-pet-studio-btn is-primary is-sm"
                  disabled={busy || !hasPrototype}
                  onClick={() => activate(editingPackId, true)}
                >
                  启用
                </button>
              )}
          </div>
        </div>
      </header>

      <ol className="wf-pet-studio-rail">
        {PET_WIZARD_STEPS.map(([key, text], index) => (
          <li
            key={key}
            className={[
              wizardStep === key ? 'is-active' : '',
              index < (wizardStep === 'motion' ? 1 : 0) ? 'is-done' : '',
            ].filter(Boolean).join(' ')}
          >
            <button
              type="button"
              disabled={key === 'motion' && !hasPrototype}
              onClick={() => setWizardStep(key)}
            >
              {text}
            </button>
          </li>
        ))}
      </ol>

      {Notice}

      {wizardStep === 'prototype' ? (
        <section className="wf-pet-studio-sheet">
          <header className="wf-pet-studio-section-head">
            <h5>原型图</h5>
            <p>后续七组动作都基于这张图锁定角色身份与镜头比例。</p>
          </header>
          <div className="wf-pet-prototype-layout">
            <label
              className={`wf-pet-studio-drop${prototypeDragging ? ' is-on' : ''}${hasPrototype ? ' is-ready' : ''}`}
              onDragEnter={(event) => { event.preventDefault(); setPrototypeDragging(true) }}
              onDragOver={(event) => { event.preventDefault(); setPrototypeDragging(true) }}
              onDragLeave={() => setPrototypeDragging(false)}
              onDrop={(event) => {
                event.preventDefault()
                setPrototypeDragging(false)
                uploadPrototype(event.dataTransfer?.files?.[0])
              }}
            >
              <strong>{prototypeDragging ? '松开上传' : hasPrototype ? '替换原型图' : '上传原型图'}</strong>
              <span>全身单角色 · 正面或轻微三分之四身</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(event) => {
                  uploadPrototype(event.target.files?.[0])
                  event.target.value = ''
                }}
              />
            </label>
            <div className="wf-pet-studio-figure">
              {prototypeSrc ? <img src={prototypeSrc} alt="当前宠物原型图" /> : <em>预览区</em>}
              {prototypeSrc ? (
                <button type="button" className="wf-pet-studio-thumb-clear" onClick={clearPrototype}>清除</button>
              ) : null}
            </div>
          </div>
          <details className="wf-pet-studio-prompt">
            <summary>
              <span className="wf-pet-studio-prompt-title">
                <strong>原型图 Prompt</strong>
                <small>复制后用于生成角色基准图</small>
              </span>
            </summary>
            <div className="wf-pet-studio-prompt-body">
              <div className="wf-pet-studio-prompt-toolbar">
                <span>单张全身角色原型</span>
                <div className="wf-pet-studio-prompt-actions">
                  <button type="button" className="wf-pet-studio-btn is-sm" onClick={() => copy(PET_ASSET_PROMPT, 'prototype:zh')}>
                    {promptCopied === 'prototype:zh' ? '已复制' : '复制中文'}
                  </button>
                  <button type="button" className="wf-pet-studio-btn is-sm" onClick={() => copy(PET_ASSET_PROMPT_EN, 'prototype:en')}>
                    {promptCopied === 'prototype:en' ? 'Copied' : 'Copy EN'}
                  </button>
                </div>
              </div>
              <pre className="wf-pet-studio-pre">{PET_ASSET_PROMPT}</pre>
            </div>
          </details>
          <footer className="wf-pet-studio-bar">
            <span />
            <button
              type="button"
              className="wf-pet-studio-btn is-primary"
              disabled={!hasPrototype}
              onClick={() => setWizardStep('motion')}
            >
              下一步：动作帧
            </button>
          </footer>
        </section>
      ) : null}

      {wizardStep === 'motion' ? (
        <section className="wf-pet-studio-sheet">
          <header className="wf-pet-studio-section-head">
            <h5>动作帧</h5>
            <p>基于同一张原型图上传各状态动作条，无需维护四态静态图。</p>
          </header>

          {pendingMotion ? (
            <div className="wf-pet-motion-cropper">
              <div className="wf-pet-studio-toolbar is-crop-bar">
                <div className="wf-pet-studio-toolbar-title">
                  <strong>逐格裁切</strong>
                  <small>拖动框体或四角微调</small>
                </div>
                <div className="wf-pet-motion-frame-stepper" aria-label="裁切帧数">
                  <span className="wf-pet-ctl-label">帧数</span>
                  <button type="button" className="wf-pet-studio-btn is-sm" disabled={busy || motionPromptFrames <= 2} onClick={() => changeMotionFrameCount(motionPromptFrames - 1)} aria-label="减少一帧">−</button>
                  <select value={motionPromptFrames} disabled={busy} onChange={(event) => changeMotionFrameCount(event.target.value)}>
                    {motionFrameOptions(motionPromptFrames).map((count) => (
                      <option key={count} value={count}>{count} 帧</option>
                    ))}
                  </select>
                  <button type="button" className="wf-pet-studio-btn is-sm" disabled={busy || motionPromptFrames >= 24} onClick={() => changeMotionFrameCount(motionPromptFrames + 1)} aria-label="增加一帧">+</button>
                </div>
                <div className="wf-pet-motion-crop-actions">
                  <button type="button" className="wf-pet-studio-btn is-sm" disabled={busy} onClick={() => { setMotionCrops(fitMotionCropsToContent(pendingMotion.image, cropColumns)); setActiveCropFrame(0); flash('已按角色内容重新贴合裁切框') }}>贴合</button>
                  <button type="button" className="wf-pet-studio-btn is-sm" disabled={busy} onClick={() => setPendingMotion(null)}>取消</button>
                  <button type="button" className="wf-pet-studio-btn is-primary is-sm" disabled={busy} onClick={confirmMotionCrop}>保存</button>
                </div>
              </div>
              <div
                ref={cropBoardRef}
                className="wf-pet-motion-crop-board"
                style={{ aspectRatio: `${pendingMotion.image.naturalWidth || pendingMotion.image.width} / ${pendingMotion.image.naturalHeight || pendingMotion.image.height}` }}
              >
                <img src={pendingMotion.src} alt="待裁切动作条" draggable={false} />
                <div className="wf-pet-motion-crop-grid">
                  {Array.from({ length: cropColumns - 1 }, (_, index) => (
                    <i key={index} style={{ left: `${((index + 1) / cropColumns) * 100}%` }} />
                  ))}
                </div>
                {Array.from({ length: cropColumns }, (_, index) => {
                  const crop = motionCrops[index] || { x: 0, y: 0, w: 1, h: 1 }
                  return (
                    <div
                      key={index}
                      className={`wf-pet-motion-crop-mask${activeCropFrame === index ? ' is-active' : ''}`}
                      style={{
                        left: `${((index + crop.x) / cropColumns) * 100}%`,
                        top: `${crop.y * 100}%`,
                        width: `${(crop.w / cropColumns) * 100}%`,
                        height: `${crop.h * 100}%`,
                      }}
                      onPointerDown={(event) => beginCropDrag('move', event, index)}
                    >
                      <span>{index + 1}</span>
                      {['n', 'e', 's', 'w', 'nw', 'ne', 'sw', 'se'].map((handle) => (
                        <button
                          key={handle}
                          type="button"
                          className={`wf-pet-motion-crop-handle is-${handle}`}
                          aria-label={`调整第 ${index + 1} 帧裁切框 ${handle}`}
                          onPointerDown={(event) => beginCropDrag(handle, event, index)}
                        />
                      ))}
                    </div>
                  )
                })}
              </div>
            </div>
          ) : null}

          <div className="wf-pet-studio-state-tabs" role="tablist" aria-label="动作状态">
            {PET_MOTION_TARGETS.map(([key]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={motionTab === key}
                className={[motionTab === key ? 'is-active' : '', animations[key] ? 'is-ready' : ''].filter(Boolean).join(' ')}
                onClick={() => {
                  setMotionTab(key)
                  setMotionPromptFrames(Number(animations[key]?.frames) || 8)
                }}
              >
                {MOTION_TAB_SHORT[key] || key}
                {animations[key] ? <i /> : null}
              </button>
            ))}
          </div>

          <div className="wf-pet-motion-stage">
            <div className="wf-pet-studio-toolbar">
              <div className="wf-pet-studio-toolbar-title">
                <strong>{motionAnim ? `重新上传 · ${motionLabel}` : `上传 · ${motionLabel}`}</strong>
              </div>
              <div className="wf-pet-motion-frame-stepper" aria-label="导入帧数">
                <span className="wf-pet-ctl-label">导入帧数</span>
                <button type="button" className="wf-pet-studio-btn is-sm" disabled={busy || motionPromptFrames <= 2} onClick={() => changeMotionFrameCount(motionPromptFrames - 1)} aria-label="减少一帧">−</button>
                <select value={motionPromptFrames} disabled={busy} onChange={(event) => changeMotionFrameCount(event.target.value)}>
                  {motionFrameOptions(motionPromptFrames).map((count) => (
                    <option key={count} value={count}>{count} 帧</option>
                  ))}
                </select>
                <button type="button" className="wf-pet-studio-btn is-sm" disabled={busy || motionPromptFrames >= 24} onClick={() => changeMotionFrameCount(motionPromptFrames + 1)} aria-label="增加一帧">+</button>
              </div>
              {motionAnim && !pendingMotion ? (
                <div className="wf-pet-motion-stage-actions">
                  <button
                    type="button"
                    className="wf-pet-studio-btn is-sm"
                    disabled={busy}
                    onClick={() => reopenMotionCrop(motionKey, motionAnim)}
                  >
                    调整裁切
                  </button>
                  <button
                    type="button"
                    className="wf-pet-studio-btn is-sm"
                    disabled={busy}
                    onClick={() => clearMotion(motionKey)}
                  >
                    清除重传
                  </button>
                </div>
              ) : null}
            </div>

            <div className="wf-pet-motion-layout">
              <div className="wf-pet-motion-main">
                {showPackedFrames ? (
                  <div
                    className="wf-pet-motion-frame-grid"
                    style={{
                      '--pet-frame-count': String(packedFrameCount),
                      '--pet-cell-aspect': String(Math.max(0.4, Math.min(2.2, packedCellAspect || 1))),
                    }}
                  >
                    {Array.from({ length: packedFrameCount }, (_, index) => {
                      const frameSrc = packedFrameFiles?.[index] || ''
                      return (
                        <figure key={`${packedStripSrc}:${index}`} className="wf-pet-motion-frame-cell">
                          <span className="wf-pet-motion-frame-index">{index + 1}</span>
                          {frameSrc ? (
                            <img src={publicPetImage(frameSrc)} alt={`${motionLabel} 第 ${index + 1} 帧`} loading="lazy" />
                          ) : (
                            <i
                              aria-hidden="true"
                              style={{
                                backgroundImage: `url(${JSON.stringify(publicPetImage(packedStripSrc))})`,
                                backgroundSize: `${packedFrameCount * 100}% 100%`,
                                backgroundPosition: `${(index / Math.max(1, packedFrameCount - 1)) * 100}% 50%`,
                              }}
                            />
                          )}
                          {!pendingMotion && motionAnim && packedFrameCount > 2 ? (
                            <button
                              type="button"
                              className="wf-pet-motion-frame-remove"
                              disabled={busy}
                              aria-label={`删除第 ${index + 1} 帧`}
                              onClick={() => deleteMotionFrame(motionKey, index)}
                            >
                              ×
                            </button>
                          ) : null}
                        </figure>
                      )
                    })}
                  </div>
                ) : (
                  <label
                    className={`wf-pet-studio-drop is-fill${motionDragging ? ' is-on' : ''}`}
                    onDragEnter={(event) => { event.preventDefault(); setMotionDragging(true) }}
                    onDragOver={(event) => { event.preventDefault(); setMotionDragging(true) }}
                    onDragLeave={() => setMotionDragging(false)}
                    onDrop={(event) => {
                      event.preventDefault()
                      setMotionDragging(false)
                      uploadMotion(motionKey, event.dataTransfer?.files?.[0])
                    }}
                  >
                    <strong>{motionDragging ? '松开上传' : `上传 ${motionLabel} 动作条`}</strong>
                    <span>一行等宽 {motionPromptFrames} 帧 · 基于原型图</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={(event) => {
                        uploadMotion(motionKey, event.target.files?.[0])
                        event.target.value = ''
                      }}
                    />
                  </label>
                )}
              </div>
              <aside className="wf-pet-motion-preview">
                <div className="wf-pet-studio-figure is-packed-preview">
                  {previewFrameUrls.length || packedStripSrc ? (
                    <PackedFramePlayer
                      key={`${pendingMotion ? 'crop' : 'saved'}:${previewFrameUrls[0] || packedStripSrc}:${previewFps}:${previewLoop}`}
                      frames={previewFrameUrls}
                      strip={previewFrameUrls.length ? '' : packedStripSrc}
                      columns={packedFrameCount}
                      fps={previewFps}
                      loop={previewLoop}
                    />
                  ) : <em>预览</em>}
                </div>
                <span className="wf-pet-motion-preview-cap">实时预览</span>
              </aside>
            </div>

            {motionAnim ? (
              <div className="wf-pet-studio-playback">
                <div className="wf-pet-studio-playback-title">
                  <strong>播放节奏</strong>
                  <small>{motionAnim.frames || motionAnim.columns || 1} 帧</small>
                </div>
                <div className="wf-pet-studio-playback-controls">
                  <label className="wf-pet-ctl">
                    <span className="wf-pet-ctl-label">速度</span>
                    <select
                      value={String(Math.min(10, motionAnim.fps || 6))}
                      disabled={busy}
                      onChange={(event) => saveMotionSettings(motionKey, { fps: Number(event.target.value) })}
                    >
                      {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((fps) => (
                        <option key={fps} value={fps}>{fps} FPS</option>
                      ))}
                    </select>
                  </label>
                  {motionKey === 'walk' ? (
                    <label className="wf-pet-ctl">
                      <span className="wf-pet-ctl-label">朝向</span>
                      <select
                        value={motionAnim.direction === 'left' ? 'left' : 'right'}
                        disabled={busy}
                        onChange={(event) => saveMotionSettings(motionKey, { direction: event.target.value })}
                      >
                        <option value="right">朝右</option>
                        <option value="left">朝左</option>
                      </select>
                    </label>
                  ) : null}
                  <label className="wf-workflow-pet-toggle">
                    <input
                      type="checkbox"
                      checked={motionAnim.loop !== false}
                      disabled={busy}
                      onChange={(event) => saveMotionSettings(motionKey, { loop: event.target.checked })}
                    />
                    <span>循环</span>
                  </label>
                </div>
              </div>
            ) : null}
          </div>

          <details className="wf-pet-studio-prompt">
            <summary>
              <span className="wf-pet-studio-prompt-title">
                <strong>动作 Prompt · {motionLabel}</strong>
                <small>复制后附上同一张原型图生成</small>
              </span>
            </summary>
            <div className="wf-pet-studio-prompt-body">
              <div className="wf-pet-studio-prompt-toolbar">
                <label className="wf-pet-ctl">
                  <span className="wf-pet-ctl-label">帧数</span>
                  <select value={motionPromptFrames} onChange={(event) => setMotionPromptFrames(clampMotionFrameCount(event.target.value))}>
                    {motionFrameOptions(motionPromptFrames).map((count) => (
                      <option key={count} value={count}>{count} 帧</option>
                    ))}
                  </select>
                </label>
                <div className="wf-pet-studio-prompt-actions">
                  <button type="button" className="wf-pet-studio-btn is-sm" onClick={() => copy(buildPetMotionPrompt(motionKey, motionPromptFrames), `motion:zh:${motionKey}`)}>
                    {motionPromptCopied === `motion:zh:${motionKey}` ? '已复制' : '复制中文'}
                  </button>
                  <button type="button" className="wf-pet-studio-btn is-sm" onClick={() => copy(buildPetMotionPromptEn(motionKey, motionPromptFrames), `motion:en:${motionKey}`)}>
                    {motionPromptCopied === `motion:en:${motionKey}` ? 'Copied' : 'Copy EN'}
                  </button>
                </div>
              </div>
              <pre className="wf-pet-studio-pre">{buildPetMotionPrompt(motionKey, motionPromptFrames)}</pre>
            </div>
          </details>

          <footer className="wf-pet-studio-bar">
            <button type="button" className="wf-pet-studio-link" onClick={() => setWizardStep('prototype')}>返回原型图</button>
            <button type="button" className="wf-pet-studio-btn is-primary" onClick={backToLibrary}>完成</button>
          </footer>
        </section>
      ) : null}
    </div>
  )
}
