import { toPng } from 'html-to-image'

/** html-to-image deep-clones <svg> as a whole and only inlines CSS on the root.
 *  Descendant path/circle/line paint from stylesheets is lost, so unfilled
 *  strokes become black blobs and styled strokes disappear. Bake computed
 *  paint onto presentation attributes before capture. */

export const SERIES_EXPORT_WIDTH = 1080
export const SERIES_EXPORT_HEIGHT = 1440

const GEOMETRY_SELECTOR = 'path, line, polyline, polygon, circle, ellipse, rect, text, tspan'

export function isNonePaint(value) {
  if (value == null) return true
  const normalized = String(value).trim().toLowerCase()
  return (
    normalized === ''
    || normalized === 'none'
    || normalized === 'transparent'
    || normalized === 'rgba(0, 0, 0, 0)'
    || normalized === 'rgba(0,0,0,0)'
  )
}

function bakeElementPaint(el) {
  const computed = getComputedStyle(el)
  const fill = computed.fill
  const stroke = computed.stroke
  const attrFill = el.getAttribute('fill')

  if (attrFill === 'none' || isNonePaint(fill)) {
    el.setAttribute('fill', 'none')
    el.style.fill = 'none'
  } else {
    el.setAttribute('fill', fill)
    el.style.fill = fill
  }

  if (isNonePaint(stroke)) {
    el.setAttribute('stroke', 'none')
    el.style.stroke = 'none'
    return
  }

  el.setAttribute('stroke', stroke)
  el.style.stroke = stroke
  if (computed.strokeWidth) {
    el.setAttribute('stroke-width', computed.strokeWidth)
    el.style.strokeWidth = computed.strokeWidth
  }
  if (computed.strokeLinecap) {
    el.setAttribute('stroke-linecap', computed.strokeLinecap)
    el.style.strokeLinecap = computed.strokeLinecap
  }
  if (computed.strokeLinejoin) {
    el.setAttribute('stroke-linejoin', computed.strokeLinejoin)
    el.style.strokeLinejoin = computed.strokeLinejoin
  }
  if (computed.strokeDasharray && computed.strokeDasharray !== 'none') {
    el.setAttribute('stroke-dasharray', computed.strokeDasharray)
    el.style.strokeDasharray = computed.strokeDasharray
  }
  if (computed.color) el.style.color = computed.color
}

export function bakeSvgForExport(root) {
  if (!root?.querySelectorAll) return
  root.querySelectorAll('svg').forEach((svg) => {
    svg.querySelectorAll(GEOMETRY_SELECTOR).forEach(bakeElementPaint)
    svg.style.filter = 'none'
    svg.setAttribute('fill', 'none')
    svg.style.fill = 'none'
  })
}

export async function waitForExportImages(root) {
  const images = [...(root?.querySelectorAll?.('img') || [])]
  await Promise.all(images.map((img) => new Promise((resolve) => {
    img.loading = 'eager'
    const finish = () => resolve()
    if (img.complete && img.naturalWidth > 0) {
      if (typeof img.decode === 'function') {
        img.decode().then(finish, finish)
      } else {
        finish()
      }
      return
    }
    img.addEventListener('load', finish, { once: true })
    img.addEventListener('error', finish, { once: true })
    const src = img.getAttribute('src')
    if (src) img.setAttribute('src', src)
  })))
}

export function tipsInNumberRange(tips, from, to) {
  const lo = Math.min(Number(from), Number(to))
  const hi = Math.max(Number(from), Number(to))
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return []
  return (tips || []).filter((tip) => {
    const number = Number(tip?.number)
    return Number.isFinite(number) && number >= lo && number <= hi
  })
}

export function tipExportFolderName(tip) {
  const no = String(tip?.number ?? '').padStart(3, '0')
  const title = String(tip?.title || tip?.id || 'tip')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return `${no}-${title || tip?.id || 'tip'}`
}

export async function captureSeriesPng(node) {
  if (!node) return null
  await waitForExportImages(node)
  bakeSvgForExport(node)
  return toPng(node, {
    width: SERIES_EXPORT_WIDTH,
    height: SERIES_EXPORT_HEIGHT,
    pixelRatio: 2,
    cacheBust: true,
    backgroundColor: '#f7f7f5',
    style: {
      transform: 'none',
      width: `${SERIES_EXPORT_WIDTH}px`,
      height: `${SERIES_EXPORT_HEIGHT}px`,
    },
  })
}
