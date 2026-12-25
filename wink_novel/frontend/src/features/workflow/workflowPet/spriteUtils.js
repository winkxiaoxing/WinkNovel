export function isPetImageFile(file) {
  if (!file) return false
  const type = String(file.type || '').toLowerCase()
  if (['image/png', 'image/webp', 'image/gif', 'image/jpeg', 'image/jpg'].includes(type)) return true
  return /\.(png|webp|gif|jpe?g)$/i.test(String(file.name || ''))
}

export function isPetGifSrc(src) {
  return /\.gif(\?|$)/i.test(String(src || ''))
}

export function publicPetImage(src) {
  if (!src) return ''
  if (/^(?:data:|blob:|https?:\/\/)/i.test(String(src))) return String(src)
  return import.meta.env.DEV ? `http://localhost:8000${src}` : src
}

export function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = reject
    reader.onload = () => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = reject
      img.src = String(reader.result || '')
    }
    reader.readAsDataURL(file)
  })
}

/** 去掉外圈整行/整列背景留白，避免紧贴角色轮廓导致网格错位。 */
export function trimSpriteSheetMargins(sourceImage, { darkMax = 22, lightMin = 242, bgRatio = 0.965 } = {}) {
  const w = sourceImage.naturalWidth || sourceImage.width
  const h = sourceImage.naturalHeight || sourceImage.height
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(sourceImage, 0, 0)
  const { data } = ctx.getImageData(0, 0, w, h)

  const isBg = (i) => {
    const a = data[i + 3]
    if (a < 12) return true
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    return (r <= darkMax && g <= darkMax && b <= darkMax)
      || (r >= lightMin && g >= lightMin && b >= lightMin)
  }

  const rowIsBg = (y) => {
    let bg = 0
    for (let x = 0; x < w; x += 1) {
      if (isBg((y * w + x) * 4)) bg += 1
    }
    return bg / w >= bgRatio
  }
  const colIsBg = (x) => {
    let bg = 0
    for (let y = 0; y < h; y += 1) {
      if (isBg((y * w + x) * 4)) bg += 1
    }
    return bg / h >= bgRatio
  }

  let top = 0
  let bottom = h - 1
  let left = 0
  let right = w - 1
  while (top < bottom && rowIsBg(top)) top += 1
  while (bottom > top && rowIsBg(bottom)) bottom -= 1
  while (left < right && colIsBg(left)) left += 1
  while (right > left && colIsBg(right)) right -= 1

  const cw = right - left + 1
  const ch = bottom - top + 1
  if (top <= 2 && left <= 2 && (h - 1 - bottom) <= 2 && (w - 1 - right) <= 2) return canvas
  if (cw < w * 0.35 || ch < h * 0.35) return canvas

  const out = document.createElement('canvas')
  out.width = cw
  out.height = ch
  out.getContext('2d').drawImage(canvas, left, top, cw, ch, 0, 0, cw, ch)
  return out
}

export function spriteCellRect(index, columns, rows, width, height, insetRatio = 0.028) {
  // 水平多吃一点避免邻格渗色；竖直几乎不裁，保住头顶/举手装饰
  const insetXRatio = typeof insetRatio === 'object'
    ? Number(insetRatio.x ?? 0.032)
    : Math.max(0, Number(insetRatio) || 0)
  const insetYRatio = typeof insetRatio === 'object'
    ? Number(insetRatio.y ?? 0.004)
    : Math.min(insetXRatio, 0.006)

  const column = index % columns
  const row = Math.floor(index / columns)
  const x0 = Math.round((column * width) / columns)
  const x1 = Math.round(((column + 1) * width) / columns)
  const y0 = Math.round((row * height) / rows)
  const y1 = Math.round(((row + 1) * height) / rows)
  let x = x0
  let y = y0
  let w = Math.max(1, x1 - x0)
  let h = Math.max(1, y1 - y0)
  const insetX = Math.max(0, Math.min(Math.floor(w * insetXRatio), Math.floor(w / 2) - 1))
  const insetY = Math.max(0, Math.min(Math.floor(h * insetYRatio), Math.floor(h / 2) - 1))
  if (insetX > 0 || insetY > 0) {
    x += insetX
    y += insetY
    w = Math.max(1, w - insetX * 2)
    h = Math.max(1, h - insetY * 2)
  }
  return { x, y, w, h }
}

function isBackdropSample(r, g, b, a, { darkMax, lightMin, alphaCut, grayMaxDelta }) {
  if (a < alphaCut) return true
  if (r <= darkMax && g <= darkMax && b <= darkMax) return true
  if (r >= lightMin && g >= lightMin && b >= lightMin) return true
  const mx = Math.max(r, g, b)
  const mn = Math.min(r, g, b)
  if (mn >= lightMin - 18 && (mx - mn) <= grayMaxDelta) return true
  return false
}

/**
 * 仅清除与画布外圈连通的黑/白/透明背景，避免误伤角色内部黑色细节。
 */
export function clearConnectedBackdrop(sourceCanvas, {
  darkMax = 30,
  lightMin = 232,
  alphaCut = 20,
  grayMaxDelta = 22,
} = {}) {
  const w = sourceCanvas.width
  const h = sourceCanvas.height
  if (!w || !h) return sourceCanvas

  const out = document.createElement('canvas')
  out.width = w
  out.height = h
  const ctx = out.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(sourceCanvas, 0, 0)
  const imageData = ctx.getImageData(0, 0, w, h)
  const { data } = imageData
  const visited = new Uint8Array(w * h)
  const stack = []

  const tryPush = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return
    const idx = y * w + x
    if (visited[idx]) return
    const i = idx * 4
    if (!isBackdropSample(data[i], data[i + 1], data[i + 2], data[i + 3], {
      darkMax, lightMin, alphaCut, grayMaxDelta,
    })) return
    visited[idx] = 1
    stack.push(idx)
  }

  for (let x = 0; x < w; x += 1) {
    tryPush(x, 0)
    tryPush(x, h - 1)
  }
  for (let y = 0; y < h; y += 1) {
    tryPush(0, y)
    tryPush(w - 1, y)
  }

  while (stack.length) {
    const idx = stack.pop()
    const i = idx * 4
    data[i + 3] = 0
    const x = idx % w
    const y = (idx - x) / w
    tryPush(x - 1, y)
    tryPush(x + 1, y)
    tryPush(x, y - 1)
    tryPush(x, y + 1)
  }

  ctx.putImageData(imageData, 0, 0)
  return out
}

/**
 * 清理贴在透明边缘上的浅色半透明晕边（白底抗锯齿在浅色 UI 上显糊的主因）。
 */
export function deflingeLightHalo(sourceCanvas, { passes = 2 } = {}) {
  const w = sourceCanvas.width
  const h = sourceCanvas.height
  if (!w || !h) return sourceCanvas

  const out = document.createElement('canvas')
  out.width = w
  out.height = h
  const ctx = out.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(sourceCanvas, 0, 0)

  for (let pass = 0; pass < passes; pass += 1) {
    const imageData = ctx.getImageData(0, 0, w, h)
    const { data } = imageData
    const next = new Uint8ClampedArray(data)

    const alphaAt = (x, y) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return 0
      return data[(y * w + x) * 4 + 3]
    }

    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4
        const a = data[i + 3]
        if (a === 0) continue
        const touchClear = alphaAt(x - 1, y) < 8
          || alphaAt(x + 1, y) < 8
          || alphaAt(x, y - 1) < 8
          || alphaAt(x, y + 1) < 8
        if (!touchClear) continue

        const r = data[i]
        const g = data[i + 1]
        const b = data[i + 2]
        const luma = (r * 0.2126 + g * 0.7152 + b * 0.0722)
        const chroma = Math.max(r, g, b) - Math.min(r, g, b)

        if (luma >= 205 && chroma <= 36) {
          next[i + 3] = 0
          continue
        }
        if (a < 210 && luma >= 175) {
          next[i + 3] = Math.max(0, Math.round(a * 0.35))
          continue
        }
        if (a < 56) next[i + 3] = 0
      }
    }

    imageData.data.set(next)
    ctx.putImageData(imageData, 0, 0)
  }

  return out
}

/** @deprecated 请用 clearConnectedBackdrop */
export function punchNearBlackToAlpha(sourceCanvas, threshold = 16) {
  return clearConnectedBackdrop(sourceCanvas, {
    darkMax: threshold,
    lightMin: 248,
    alphaCut: 12,
    grayMaxDelta: 16,
  })
}

/**
 * 轻量框选预览（不做背景清理/归一），避免 CSS margin 百分比裁切失真。
 */
export function quickSheetBoxPreview(sheetCanvas, box, { maxSide = 160 } = {}) {
  const sheetW = Math.max(1, sheetCanvas.width)
  const sheetH = Math.max(1, sheetCanvas.height)
  const sx = Math.max(0, Math.min(sheetW - 1, Math.round(Number(box.x) * sheetW)))
  const sy = Math.max(0, Math.min(sheetH - 1, Math.round(Number(box.y) * sheetH)))
  const sw = Math.max(1, Math.min(sheetW - sx, Math.round(Number(box.w) * sheetW)))
  const sh = Math.max(1, Math.min(sheetH - sy, Math.round(Number(box.h) * sheetH)))
  const scale = Math.min(1, maxSide / Math.max(sw, sh))
  const dw = Math.max(1, Math.round(sw * scale))
  const dh = Math.max(1, Math.round(sh * scale))
  const out = document.createElement('canvas')
  out.width = dw
  out.height = dh
  const ctx = out.getContext('2d')
  ctx.imageSmoothingEnabled = true
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'medium'
  ctx.clearRect(0, 0, dw, dh)
  ctx.drawImage(sheetCanvas, sx, sy, sw, sh, 0, 0, dw, dh)
  try {
    const webp = out.toDataURL('image/webp', 0.8)
    if (webp.startsWith('data:image/webp')) return webp
  } catch {
    /* ignore */
  }
  return out.toDataURL('image/jpeg', 0.82)
}

/** 优先 WebP 保留较好的画质；若浏览器不支持则回退 PNG。 */
export function canvasToPetDataUrl(canvas, { quality = 0.92 } = {}) {
  try {
    const webp = canvas.toDataURL('image/webp', quality)
    if (webp.startsWith('data:image/webp')) {
      return webp
    }
  } catch {
    /* ignore */
  }
  return canvas.toDataURL('image/png')
}

/**
 * 按用户框选矩形（相对坐标 0–1）导出单态立绘。
 * 拼图上传时已清过连通背景，默认不再二次 flood-fill，避免角色贴边被抹成透明。
 */
export function exportNormalizedSheetBox(sheetCanvas, box, {
  maxLongSide = 768,
  normalize = true,
  clearBackdrop = false,
} = {}) {
  const sheetW = Math.max(1, sheetCanvas.width)
  const sheetH = Math.max(1, sheetCanvas.height)
  const x = Math.max(0, Math.min(sheetW - 1, Number(box.x) * sheetW))
  const y = Math.max(0, Math.min(sheetH - 1, Number(box.y) * sheetH))
  const w = Math.max(1, Math.min(sheetW - x, Number(box.w) * sheetW))
  const h = Math.max(1, Math.min(sheetH - y, Number(box.h) * sheetH))
  return exportPetCellDataUrl(sheetCanvas, { x, y, w, h }, { maxLongSide, normalize, clearBackdrop })
}

/**
 * 从整张 2×2 拼图按「格子视口 + 平移/缩放」导出单态（可拖出格子边界找回被切掉的脚/头顶）。
 */
export function exportSheetCellViewportDataUrl(sheetCanvas, cellIndex, columns, rows, adjustment = {}, {
  outAspect = 0.55,
  maxLongSide = 768,
} = {}) {
  const cols = Math.max(1, Number(columns) || 2)
  const rowCount = Math.max(1, Number(rows) || 2)
  const col = cellIndex % cols
  const row = Math.floor(cellIndex / cols)
  const sheetW = sheetCanvas.width
  const sheetH = sheetCanvas.height
  const cellW = sheetW / cols
  const cellH = sheetH / rowCount
  const adjX = Number(adjustment.x) || 0
  const adjY = Number(adjustment.y) || 0
  const zoom = Math.max(1, Math.min(2.6, Number(adjustment.zoom) || 1))

  // 与预览一致：缩放后视口在整张图上的矩形（可跨格）
  const viewW = cellW / zoom
  const viewH = cellH / zoom
  const centerX = (col + 0.5) * cellW - adjX * cellW
  const centerY = (row + 0.5) * cellH - adjY * cellH
  let x = centerX - viewW / 2
  let y = centerY - viewH / 2
  x = Math.max(0, Math.min(sheetW - viewW, x))
  y = Math.max(0, Math.min(sheetH - viewH, y))

  const aspect = Math.max(0.4, Math.min(0.72, Number(outAspect) || 0.55))
  let outH = Math.min(maxLongSide, Math.max(512, Math.round(cellH)))
  let outW = Math.max(1, Math.round(outH * aspect))
  if (outW > maxLongSide) {
    outW = maxLongSide
    outH = Math.max(1, Math.round(outW / aspect))
  }

  const out = document.createElement('canvas')
  out.width = outW
  out.height = outH
  const ctx = out.getContext('2d')
  ctx.clearRect(0, 0, outW, outH)
  ctx.imageSmoothingEnabled = true
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(sheetCanvas, x, y, viewW, viewH, 0, 0, outW, outH)

  // 只清背景，保留用户摆位
  return deflingeLightHalo(clearConnectedBackdrop(out), { passes: 1 }).toDataURL('image/png')
}

/**
 * 按裁切预览的 cover + 平移/缩放导出单格（与 CSS 预览一致，WYSIWYG）。
 * @deprecated 优先用 exportSheetCellViewportDataUrl（整图可跨格取景）
 */
export function exportCropViewportDataUrl(sheetCanvas, baseRect, adjustment = {}, {
  outAspect = 0.55,
  maxLongSide = 768,
} = {}) {
  const adjX = Number(adjustment.x) || 0
  const adjY = Number(adjustment.y) || 0
  const zoom = Math.max(1, Math.min(2.6, Number(adjustment.zoom) || 1))

  const srcW = Math.max(1, Math.round(baseRect.w))
  const srcH = Math.max(1, Math.round(baseRect.h))
  const cell = document.createElement('canvas')
  cell.width = srcW
  cell.height = srcH
  const cellCtx = cell.getContext('2d')
  cellCtx.clearRect(0, 0, srcW, srcH)
  cellCtx.drawImage(
    sheetCanvas,
    Math.round(baseRect.x),
    Math.round(baseRect.y),
    srcW,
    srcH,
    0,
    0,
    srcW,
    srcH,
  )

  const aspect = Math.max(0.4, Math.min(0.72, Number(outAspect) || 0.55))
  let outH = Math.min(maxLongSide, Math.max(512, srcH))
  let outW = Math.max(1, Math.round(outH * aspect))
  if (outW > maxLongSide) {
    outW = maxLongSide
    outH = Math.max(1, Math.round(outW / aspect))
  }

  const out = document.createElement('canvas')
  out.width = outW
  out.height = outH
  const ctx = out.getContext('2d')
  ctx.clearRect(0, 0, outW, outH)
  ctx.imageSmoothingEnabled = true
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high'

  const cover = Math.max(outW / srcW, outH / srcH) * zoom
  const dw = srcW * cover
  const dh = srcH * cover
  const dx = (outW - dw) / 2 + adjX * outW
  const dy = (outH - dh) / 2 + adjY * outH
  ctx.drawImage(cell, 0, 0, srcW, srcH, dx, dy, dw, dh)

  return deflingeLightHalo(clearConnectedBackdrop(out), { passes: 1 }).toDataURL('image/png')
}

/**
 * 将单格静态立绘按「水平居中 + 底对齐」归一到统一画幅，消除行间留白不一致导致的裁切错位。
 */
export function normalizeStillCell(sourceCanvas, {
  padXRatio = 0.08,
  padTopRatio = 0.05,
  padBottomRatio = 0.07,
  targetAspect = 0.55,
  maxLongSide = 768,
  clearBackdrop = true,
} = {}) {
  const base = clearBackdrop ? clearConnectedBackdrop(sourceCanvas) : sourceCanvas
  const cleaned = deflingeLightHalo(base, { passes: 1 })
  const ctx = cleaned.getContext('2d', { willReadFrequently: true })
  const { data } = ctx.getImageData(0, 0, cleaned.width, cleaned.height)
  const box = contentBounds(data, cleaned.width, cleaned.height)
  if (!box) return cleaned

  const aspect = Math.max(0.4, Math.min(0.72, Number(targetAspect) || 0.55))
  let outW = Math.max(box.w, Math.round(box.h * aspect))
  let outH = Math.max(box.h, Math.round(outW / aspect))
  const long = Math.max(outW, outH)
  if (long > maxLongSide) {
    const scale = maxLongSide / long
    outW = Math.max(1, Math.round(outW * scale))
    outH = Math.max(1, Math.round(outH * scale))
  }

  const padX = Math.round(outW * padXRatio)
  const padTop = Math.round(outH * padTopRatio)
  const padBottom = Math.round(outH * padBottomRatio)
  const fitW = Math.max(1, outW - padX * 2)
  const fitH = Math.max(1, outH - padTop - padBottom)
  const scale = Math.min(fitW / box.w, fitH / box.h)
  const dw = Math.max(1, Math.round(box.w * scale))
  const dh = Math.max(1, Math.round(box.h * scale))
  const dx = Math.round((outW - dw) / 2)
  const dy = outH - padBottom - dh

  const out = document.createElement('canvas')
  out.width = outW
  out.height = outH
  const octx = out.getContext('2d')
  octx.clearRect(0, 0, outW, outH)
  octx.imageSmoothingEnabled = true
  if ('imageSmoothingQuality' in octx) octx.imageSmoothingQuality = 'high'
  octx.drawImage(cleaned, box.x, box.y, box.w, box.h, dx, dy, dw, dh)
  if (!clearBackdrop) return deflingeLightHalo(out, { passes: 1 })
  return deflingeLightHalo(clearConnectedBackdrop(out), { passes: 1 })
}

/**
 * 裁出单元格并导出：可选清背景后底对齐归一，保证四态脚底基线一致。
 */
export function exportPetCellDataUrl(sheetCanvas, rect, {
  maxLongSide = 768,
  normalize = true,
  clearBackdrop = true,
} = {}) {
  const srcW = Math.max(1, Math.round(rect.w))
  const srcH = Math.max(1, Math.round(rect.h))

  const cell = document.createElement('canvas')
  cell.width = srcW
  cell.height = srcH
  const cellCtx = cell.getContext('2d')
  cellCtx.clearRect(0, 0, srcW, srcH)
  cellCtx.imageSmoothingEnabled = false
  cellCtx.drawImage(
    sheetCanvas,
    Math.round(rect.x),
    Math.round(rect.y),
    srcW,
    srcH,
    0,
    0,
    srcW,
    srcH,
  )

  const packed = normalize
    ? normalizeStillCell(cell, { maxLongSide, clearBackdrop })
    : (() => {
      let cleaned = clearBackdrop ? clearConnectedBackdrop(cell) : cell
      cleaned = deflingeLightHalo(cleaned, { passes: clearBackdrop ? 2 : 1 })
      const long = Math.max(cleaned.width, cleaned.height)
      if (long <= maxLongSide) return cleaned
      const scale = maxLongSide / long
      const out = document.createElement('canvas')
      out.width = Math.max(1, Math.round(cleaned.width * scale))
      out.height = Math.max(1, Math.round(cleaned.height * scale))
      const ctx = out.getContext('2d')
      ctx.imageSmoothingEnabled = true
      if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(cleaned, 0, 0, cleaned.width, cleaned.height, 0, 0, out.width, out.height)
      return out
    })()

  return canvasToPetDataUrl(packed)
}


function contentBounds(data, w, h, { alphaMin = 24, darkMax = 28, lightMin = 246 } = {}) {
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4
      const a = data[i + 3]
      if (a < alphaMin) continue
      const r = data[i]
      const g = data[i + 1]
      const b = data[i + 2]
      if (r <= darkMax && g <= darkMax && b <= darkMax) continue
      if (r >= lightMin && g >= lightMin && b >= lightMin) continue
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
  }
  if (maxX < 0) return null
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
}

/**
 * 将 1×N 动作条每一帧按「底对齐 + 水平居中」归一。
 * 默认保持输入画幅（通常已是逐格裁切结果），只做统一缩放与对齐；
 * 不再强行垫成竖构图，避免裁切框上方出现大块空白。
 */
export function normalizeMotionStrip(sourceImage, columns, {
  padRatio = 0.04,
  targetAspect = 0,
  targetCellWidth = 0,
  targetCellHeight = 0,
} = {}) {
  const cols = Math.max(2, Math.min(24, Number(columns) || 2))
  const srcW = sourceImage.width || sourceImage.naturalWidth || 0
  const srcH = sourceImage.height || sourceImage.naturalHeight || 0
  const cellW = Math.max(1, Math.round(srcW / cols))
  const cellH = Math.max(1, srcH)
  const aspect = Number(targetAspect) > 0
    ? Math.max(0.4, Math.min(0.72, Number(targetAspect)))
    : 0

  let outCellW = Math.max(0, Number(targetCellWidth) || 0)
  let outCellH = Math.max(0, Number(targetCellHeight) || 0)
  if (!outCellW || !outCellH) {
    if (aspect > 0) {
      // 显式要求目标宽高比时才垫画幅（兼容旧调用）。
      outCellH = Math.max(cellH, Math.round(cellW / aspect))
      outCellW = Math.max(cellW, Math.round(outCellH * aspect))
    } else {
      // 逐格裁切后：画幅跟着裁切结果走，只留很小边距给光晕清理。
      const padX = Math.round(cellW * Math.max(0.02, padRatio))
      const padY = Math.round(cellH * Math.max(0.02, padRatio))
      outCellW = cellW + padX
      outCellH = cellH + padY
    }
  }

  const src = document.createElement('canvas')
  src.width = srcW
  src.height = srcH
  const sctx = src.getContext('2d', { willReadFrequently: true })
  sctx.drawImage(sourceImage, 0, 0)

  const preparedFrames = []
  for (let c = 0; c < cols; c += 1) {
    // 依据完整画布比例取左右边界，不能用 round(cellW) 连乘；后者在宽度
    // 不能被帧数整除时会累积误差，最后几帧就会串入相邻格的像素。
    const rawStart = Math.max(0, Math.min(srcW - 1, Math.round((c * srcW) / cols)))
    const rawEnd = Math.max(rawStart + 1, Math.min(srcW, Math.round(((c + 1) * srcW) / cols)))
    // 生成模型常把手、头发或上一格残影贴到零间隙边界。所有动作统一预留
    // 很小的格内安全边，防止相邻帧像素被带入；不会改变等分网格本身。
    const rawCellWidth = rawEnd - rawStart
    const gutter = Math.min(12, Math.max(0, Math.min(
      Math.floor((rawCellWidth - 1) / 2),
      Math.round(rawCellWidth * 0.024),
    )))
    const sx = rawStart + gutter
    const ex = Math.max(sx + 1, rawEnd - gutter)
    const sw = ex - sx
    const frame = document.createElement('canvas')
    frame.width = sw
    frame.height = cellH
    const fctx = frame.getContext('2d', { willReadFrequently: true })
    fctx.clearRect(0, 0, sw, cellH)
    fctx.drawImage(src, sx, 0, sw, cellH, 0, 0, sw, cellH)

    const cleaned = clearConnectedBackdrop(frame)
    const cctx = cleaned.getContext('2d', { willReadFrequently: true })
    const { data } = cctx.getImageData(0, 0, sw, cellH)
    const box = contentBounds(data, sw, cellH)
    preparedFrames.push({ cleaned, box })
  }

  // 整条共用同一缩放比例。逐格「撑满」会让收手的首尾帧比张开手脚的
  // 中间帧更大，造成奔跑时忽大忽小。
  const maxContentH = Math.max(1, ...preparedFrames.map(({ box }) => box?.h || 0))
  const maxContentW = Math.max(1, ...preparedFrames.map(({ box }) => box?.w || 0))
  // 未指定目标画幅时，按内容再收一档，避免裁切后仍带着大块透明边。
  if (!(Number(targetCellWidth) > 0 && Number(targetCellHeight) > 0) && !(aspect > 0)) {
    const padX = Math.round(maxContentW * Math.max(0.02, padRatio))
    const padY = Math.round(maxContentH * Math.max(0.02, padRatio))
    outCellW = Math.max(1, maxContentW + padX)
    outCellH = Math.max(1, maxContentH + padY)
  }

  const out = document.createElement('canvas')
  out.width = outCellW * cols
  out.height = outCellH
  const octx = out.getContext('2d')
  octx.clearRect(0, 0, out.width, out.height)

  const padTop = Math.round(outCellH * Math.max(0.02, padRatio * 0.7))
  const padBottom = Math.round(outCellH * padRatio)
  const fitH = Math.max(1, outCellH - padTop - padBottom)
  const fitW = Math.max(1, outCellW - Math.round(outCellW * Math.max(0.04, padRatio * 2)))
  const scale = Math.min(fitH / maxContentH, fitW / maxContentW)

  preparedFrames.forEach(({ cleaned, box }, c) => {
    if (!box) {
      octx.drawImage(cleaned, c * outCellW, 0)
      return
    }
    const dw = Math.max(1, Math.round(box.w * scale))
    const dh = Math.max(1, Math.round(box.h * scale))
    const dx = Math.round((outCellW - dw) / 2)
    const dy = outCellH - padBottom - dh
    octx.clearRect(c * outCellW, 0, outCellW, outCellH)
    octx.save()
    octx.beginPath()
    octx.rect(c * outCellW, 0, outCellW, outCellH)
    octx.clip()
    octx.drawImage(cleaned, box.x, box.y, box.w, box.h, c * outCellW + dx, dy, dw, dh)
    octx.restore()
  })

  return deflingeLightHalo(clearConnectedBackdrop(out), { passes: 1 })
}

/** 按相对裁切框截出完整动作条；网格分帧前调用，保留用户选择的边界。 */
export function cropMotionStrip(sourceImage, crop = {}) {
  const width = sourceImage.width || sourceImage.naturalWidth || 0
  const height = sourceImage.height || sourceImage.naturalHeight || 0
  if (!width || !height) return sourceImage
  const x = Math.max(0, Math.min(0.95, Number(crop.x) || 0))
  const y = Math.max(0, Math.min(0.95, Number(crop.y) || 0))
  const w = Math.max(0.05, Math.min(1 - x, Number(crop.w) || 1))
  const h = Math.max(0.05, Math.min(1 - y, Number(crop.h) || 1))
  const sx = Math.round(width * x)
  const sy = Math.round(height * y)
  const sw = Math.max(1, Math.round(width * w))
  const sh = Math.max(1, Math.round(height * h))
  const out = document.createElement('canvas')
  out.width = sw
  out.height = sh
  out.getContext('2d').drawImage(sourceImage, sx, sy, sw, sh, 0, 0, sw, sh)
  return out
}

/**
 * 按每列实际角色内容生成裁切框（相对各自等宽格的 0–1），避免框住脚却丢掉头。
 */
export function fitMotionCropsToContent(sourceImage, columns, { padRatio = 0.06 } = {}) {
  const cols = Math.max(2, Math.min(24, Number(columns) || 2))
  const sourceW = sourceImage.width || sourceImage.naturalWidth || 0
  const sourceH = sourceImage.height || sourceImage.naturalHeight || 0
  if (!sourceW || !sourceH) {
    return Array.from({ length: cols }, () => ({ x: 0, y: 0, w: 1, h: 1 }))
  }
  const pad = Math.max(0.02, Math.min(0.2, Number(padRatio) || 0.06))
  return Array.from({ length: cols }, (_, index) => {
    const cellStart = Math.round((index * sourceW) / cols)
    const cellEnd = Math.round(((index + 1) * sourceW) / cols)
    const cellW = Math.max(1, cellEnd - cellStart)
    const raw = document.createElement('canvas')
    raw.width = cellW
    raw.height = sourceH
    raw.getContext('2d').drawImage(sourceImage, cellStart, 0, cellW, sourceH, 0, 0, cellW, sourceH)
    const cleaned = clearConnectedBackdrop(raw)
    const ctx = cleaned.getContext('2d', { willReadFrequently: true })
    const { data } = ctx.getImageData(0, 0, cellW, sourceH)
    const box = contentBounds(data, cellW, sourceH)
    if (!box) return { x: 0, y: 0, w: 1, h: 1 }
    const x0 = Math.max(0, box.x / cellW - pad)
    const y0 = Math.max(0, box.y / sourceH - pad)
    const x1 = Math.min(1, (box.x + box.w) / cellW + pad)
    const y1 = Math.min(1, (box.y + box.h) / sourceH + pad)
    return {
      x: x0,
      y: y0,
      w: Math.max(0.08, x1 - x0),
      h: Math.max(0.08, y1 - y0),
    }
  })
}

/** 保存的裁切框若裁掉了角色，则扩展到能罩住内容（不缩小用户故意放大的框）。 */
export function expandMotionCropsToContent(sourceImage, columns, crops = [], options = {}) {
  const fitted = fitMotionCropsToContent(sourceImage, columns, options)
  const cols = fitted.length
  return Array.from({ length: cols }, (_, index) => {
    const saved = crops[index] || {}
    const fit = fitted[index] || { x: 0, y: 0, w: 1, h: 1 }
    const sx = Number(saved.x)
    const sy = Number(saved.y)
    const sw = Number(saved.w)
    const sh = Number(saved.h)
    if (![sx, sy, sw, sh].every((value) => Number.isFinite(value))) return fit
    const savedX0 = sx
    const savedY0 = sy
    const savedX1 = sx + Math.max(0.08, sw)
    const savedY1 = sy + Math.max(0.08, sh)
    const fitX0 = fit.x
    const fitY0 = fit.y
    const fitX1 = fit.x + fit.w
    const fitY1 = fit.y + fit.h
    // 若保存框几乎罩不住内容（常见：只框到脚），直接改用贴合框。
    const coverW = Math.max(0, Math.min(savedX1, fitX1) - Math.max(savedX0, fitX0))
    const coverH = Math.max(0, Math.min(savedY1, fitY1) - Math.max(savedY0, fitY0))
    const coverRatio = (coverW * coverH) / Math.max(1e-6, fit.w * fit.h)
    if (coverRatio < 0.72) return fit
    const x0 = Math.min(savedX0, fitX0)
    const y0 = Math.min(savedY0, fitY0)
    const x1 = Math.max(savedX1, fitX1)
    const y1 = Math.max(savedY1, fitY1)
    return {
      x: Math.max(-1, Math.min(2, x0)),
      y: Math.max(0, Math.min(0.92, y0)),
      w: Math.max(0.08, Math.min(3, x1 - x0)),
      h: Math.max(0.08, Math.min(1, y1 - y0)),
    }
  })
}

/**
 * 分格裁切并 pack：
 * 1) 按裁切框取出每格；
 * 2) 去白底后按不透明内容收紧；
 * 3) 取所有内容包围盒的最大宽/高；
 * 4) 把每格内容居中填充到该尺寸（透明补齐），再拼成 1×N 条。
 */
export function cropMotionFrames(sourceImage, columns, crops = []) {
  const cols = Math.max(2, Math.min(24, Number(columns) || 2))
  const sourceW = sourceImage.width || sourceImage.naturalWidth || 0
  const sourceH = sourceImage.height || sourceImage.naturalHeight || 0
  if (!sourceW || !sourceH) return sourceImage
  const normalizedCrops = Array.from({ length: cols }, (_, index) => {
    const crop = crops[index] || {}
    const w = Math.max(0.08, Math.min(3, Number(crop.w) || 1))
    const h = Math.max(0.08, Math.min(1, Number(crop.h) || 1))
    return {
      // x/w 允许越过原始等分线，处理生成模型把尾巴或手脚画进相邻格的情况。
      x: Math.max(-1, Math.min(2, Number(crop.x) || 0)),
      y: Math.max(0, Math.min(1 - h, Number(crop.y) || 0)),
      w,
      h,
    }
  })

  const prepared = normalizedCrops.map((crop, index) => {
    const cellStart = Math.round((index * sourceW) / cols)
    const cellEnd = Math.round(((index + 1) * sourceW) / cols)
    const cellW = Math.max(1, cellEnd - cellStart)
    const rawSx = cellStart + Math.round(cellW * crop.x)
    const sy = Math.round(sourceH * crop.y)
    const sx = Math.max(0, Math.min(sourceW - 1, rawSx))
    const sw = Math.max(1, Math.min(sourceW - sx, Math.round(cellW * crop.w) - (sx - rawSx)))
    const sh = Math.max(1, Math.min(sourceH - sy, Math.round(sourceH * crop.h)))

    const raw = document.createElement('canvas')
    raw.width = sw
    raw.height = sh
    raw.getContext('2d').drawImage(sourceImage, sx, sy, sw, sh, 0, 0, sw, sh)
    // 先清连通白底，避免 pack 后透明区被看成白色块。
    const cleaned = clearConnectedBackdrop(raw)
    const cctx = cleaned.getContext('2d', { willReadFrequently: true })
    const { data } = cctx.getImageData(0, 0, cleaned.width, cleaned.height)
    const box = contentBounds(data, cleaned.width, cleaned.height)
      || { x: 0, y: 0, w: cleaned.width, h: cleaned.height }
    return { cleaned, box }
  })

  // 统一画幅 = 所有裁切内容的最大宽高（不是松散裁切框本身）。
  const outCellW = Math.max(1, ...prepared.map(({ box }) => box.w))
  const outCellH = Math.max(1, ...prepared.map(({ box }) => box.h))
  const out = document.createElement('canvas')
  out.width = outCellW * cols
  out.height = outCellH
  const ctx = out.getContext('2d')
  ctx.clearRect(0, 0, out.width, out.height)
  prepared.forEach(({ cleaned, box }, index) => {
    const dx = index * outCellW + Math.round((outCellW - box.w) / 2)
    const dy = Math.round((outCellH - box.h) / 2)
    ctx.drawImage(cleaned, box.x, box.y, box.w, box.h, dx, dy, box.w, box.h)
  })
  return out
}

function frameFingerprint(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
  let hash = 2166136261
  const stepX = Math.max(1, Math.floor(canvas.width / 18))
  const stepY = Math.max(1, Math.floor(canvas.height / 24))
  for (let y = 0; y < canvas.height; y += stepY) {
    for (let x = 0; x < canvas.width; x += stepX) {
      const i = (y * canvas.width + x) * 4
      const alpha = data[i + 3]
      const value = alpha < 28 ? 0 : ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4)
      hash ^= value
      hash = Math.imul(hash, 16777619)
    }
  }
  return String(hash >>> 0)
}

/** 检查最常见的动作条生成失败：空格、2×2 图或重复复制帧。 */
export function inspectMotionStrip(sourceImage, columns) {
  const cols = Math.max(2, Math.min(24, Number(columns) || 2))
  const width = sourceImage.width || sourceImage.naturalWidth || 0
  const height = sourceImage.height || sourceImage.naturalHeight || 0
  if (!width || !height) return { valid: false, populated: 0, unique: 0, reason: '无法读取动作图尺寸' }
  const cellW = Math.floor(width / cols)
  const fingerprints = []
  let populated = 0
  for (let index = 0; index < cols; index += 1) {
    const frame = document.createElement('canvas')
    frame.width = cellW
    frame.height = height
    const ctx = frame.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(sourceImage, index * cellW, 0, cellW, height, 0, 0, cellW, height)
    const { data } = ctx.getImageData(0, 0, cellW, height)
    const box = contentBounds(data, cellW, height)
    if (box && box.w * box.h >= cellW * height * 0.012) {
      populated += 1
      fingerprints.push(frameFingerprint(frame))
    }
  }
  const unique = new Set(fingerprints).size
  const minimumUnique = cols >= 8 ? Math.ceil(cols * 0.6) : Math.max(2, cols - 1)
  if (populated !== cols) {
    return { valid: false, populated, unique, reason: `只检测到 ${populated}/${cols} 个非空格；请上传严格的一行 ${cols} 帧图片` }
  }
  if (unique < minimumUnique) {
    return { valid: false, populated, unique, reason: `${cols} 格里只有约 ${unique} 个不同画面；这更像重复立绘，不是连续奔跑帧` }
  }
  return { valid: true, populated, unique, reason: '' }
}

/** 根据 1×N 条带宽高推断帧数（应先 trim 掉整条黑边再调用） */
export function inferMotionColumns(image) {
  const w = image.width || image.naturalWidth || 0
  const h = Math.max(1, image.height || image.naturalHeight || 0)
  const ratio = w / h
  // 正方形单帧：ratio≈N；竖构图归一（约 0.55）后：ratio≈N*0.55
  // 注意：pack 后近正方形条（如 1872×217）用 0.55 反推会把 8 误判成 16；
  // 运行时请优先用 meta.columns / frame_files，勿单独依赖此推断。
  const asSquare = Math.round(ratio)
  const asPortrait = Math.round(ratio / 0.55)
  const squareErr = Math.abs(ratio - asSquare)
  const portraitErr = Math.abs(ratio / 0.55 - asPortrait)
  const squareAspect = asSquare >= 2 ? (w / asSquare) / h : 99
  const portraitAspect = asPortrait >= 2 ? (w / asPortrait) / h : 99
  const squareOk = asSquare >= 2 && asSquare <= 24 && squareAspect >= 0.82 && squareAspect <= 1.25
  const portraitOk = asPortrait >= 2 && asPortrait <= 24 && portraitAspect >= 0.42 && portraitAspect <= 0.7
  // 两者都像时：谁更贴近目标比例用谁；贴得一样近则优先 square（避免 pack 条被切成半只）
  if (squareOk && portraitOk) {
    const squareDist = Math.abs(squareAspect - 1)
    const portraitDist = Math.abs(portraitAspect - 0.55)
    if (squareDist <= portraitDist + 0.04) return asSquare
    return asPortrait
  }
  if (squareOk && squareErr <= 0.55) return asSquare
  if (portraitOk && portraitErr <= squareErr + 0.15) return asPortrait
  if (asSquare >= 2 && asSquare <= 24) return asSquare
  let best = 6
  let bestScore = Infinity
  for (const candidate of [2, 4, 5, 6, 8, 10, 12]) {
    const cellW = w / candidate
    const score = Math.min(
      Math.abs(cellW - h) / h,
      Math.abs(cellW / h - 0.55),
    )
    if (score < bestScore) {
      bestScore = score
      best = candidate
    }
  }
  return best
}

export async function fileToPngDataUrl(file) {
  let dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
  if (/^data:image\/jpe?g/i.test(dataUrl) || /\.jpe?g$/i.test(file.name || '')) {
    const img = await loadImageFromFile(file)
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth || img.width
    canvas.height = img.naturalHeight || img.height
    canvas.getContext('2d').drawImage(img, 0, 0)
    dataUrl = canvas.toDataURL('image/png')
  }
  return dataUrl
}

/** 单张立绘上传时的轻量清理（白边 / 连通底）。 */
export async function scrubPetStillDataUrl(dataUrl) {
  const img = await new Promise((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = reject
    el.src = dataUrl
  })
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth || img.width
  canvas.height = img.naturalHeight || img.height
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0)
  const cleaned = deflingeLightHalo(clearConnectedBackdrop(canvas), { passes: 2 })
  return cleaned.toDataURL('image/png')
}
