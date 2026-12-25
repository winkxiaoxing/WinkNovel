import { useEffect, useMemo, useRef, useState } from 'react'
import { publicPetImage } from '../spriteUtils'

function sliceStripToFrameUrls(image, columns) {
  const cols = Math.max(2, Math.min(24, Number(columns) || 2))
  const cellW = Math.max(1, Math.round(image.naturalWidth / cols))
  const cellH = Math.max(1, image.naturalHeight || image.height || 1)
  return Array.from({ length: cols }, (_, index) => {
    const canvas = document.createElement('canvas')
    canvas.width = cellW
    canvas.height = cellH
    canvas.getContext('2d').drawImage(image, index * cellW, 0, cellW, cellH, 0, 0, cellW, cellH)
    return canvas.toDataURL('image/png')
  })
}

/**
 * 按单帧列表循环播放（object-fit: contain），避免整条 sprite 的 translate 在工作室预览里被放大裁切。
 * 无 frames 时可传 strip + columns，自动切成单帧再播。
 */
export default function PackedFramePlayer({
  frames = [],
  strip = '',
  columns = 0,
  fps = 6,
  loop = true,
  className = '',
  paused = false,
  onComplete,
  onFrameMetrics,
}) {
  const directUrls = useMemo(
    () => (Array.isArray(frames) ? frames : []).map((src) => publicPetImage(src)).filter(Boolean),
    [frames],
  )
  const [slicedUrls, setSlicedUrls] = useState([])
  const [index, setIndex] = useState(0)
  const rate = Math.max(1, Math.min(10, Number(fps) || 6))
  const stripSrc = publicPetImage(strip)
  const onCompleteRef = useRef(onComplete)
  onCompleteRef.current = onComplete

  useEffect(() => {
    if (directUrls.length || !stripSrc) {
      setSlicedUrls([])
      return undefined
    }
    let alive = true
    const img = new Image()
    img.onload = () => {
      if (!alive) return
      try {
        setSlicedUrls(sliceStripToFrameUrls(img, columns || 8))
      } catch {
        setSlicedUrls([])
      }
    }
    img.onerror = () => {
      if (alive) setSlicedUrls([])
    }
    img.src = stripSrc
    return () => {
      alive = false
      img.onload = null
      img.onerror = null
    }
  }, [directUrls.length, stripSrc, columns])

  const urls = directUrls.length ? directUrls : slicedUrls
  const urlsKey = urls.join('|')

  useEffect(() => {
    setIndex(0)
  }, [urlsKey])

  useEffect(() => {
    if (paused || urls.length <= 1) return undefined
    const frameMs = 1000 / rate
    let frame = 0
    let raf = 0
    let lastAt = 0
    let stopped = false
    const tick = (now) => {
      if (stopped) return
      if (!lastAt) lastAt = now
      if (now - lastAt >= frameMs) {
        const next = frame + 1
        if (!loop && next >= urls.length) {
          frame = urls.length - 1
          setIndex(frame)
          stopped = true
          onCompleteRef.current?.()
          return
        }
        frame = next % urls.length
        lastAt = now
        setIndex(frame)
      }
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => {
      stopped = true
      if (raf) window.cancelAnimationFrame(raf)
    }
  }, [urls, rate, loop, paused])

  if (!urls.length) return null
  const safeIndex = Math.max(0, Math.min(urls.length - 1, index))

  return (
    <span className={`wf-pet-packed-frame-player ${className}`.trim()} aria-hidden="true">
      <img
        className="wf-pet-packed-frame-player-img"
        src={urls[safeIndex]}
        alt=""
        draggable={false}
        onLoad={(event) => {
          const width = Number(event.currentTarget.naturalWidth || event.currentTarget.width || 0)
          const height = Number(event.currentTarget.naturalHeight || event.currentTarget.height || 0)
          if (width > 0 && height > 0) onFrameMetrics?.({ width, height })
        }}
      />
    </span>
  )
}
