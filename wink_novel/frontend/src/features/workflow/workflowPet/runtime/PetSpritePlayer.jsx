import { useEffect, useMemo, useRef, useState } from 'react'
import { inferMotionColumns, publicPetImage } from '../spriteUtils'

/**
 * 1×N 横条序列帧播放：用 overflow + translate 裁出单帧，避免 background-size 失效时整条摊开。
 */
export default function PetSpritePlayer({ animation, className = '', paused = false, onComplete }) {
  const [natural, setNatural] = useState({ w: 0, h: 0 })
  const stripRef = useRef(null)
  const onCompleteRef = useRef(onComplete)
  onCompleteRef.current = onComplete
  const source = publicPetImage(animation?.file || '')

  useEffect(() => {
    let alive = true
    setNatural({ w: 0, h: 0 })
    if (!source) return undefined
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => {
      if (alive) setNatural({ w: img.naturalWidth || 0, h: img.naturalHeight || 0 })
    }
    img.onerror = () => {
      if (alive) setNatural({ w: 0, h: 0 })
    }
    img.src = source
    return () => {
      alive = false
      img.onload = null
      img.onerror = null
    }
  }, [source])

  const columns = useMemo(() => {
    const meta = Math.max(1, Number(animation?.columns) || 0)
    const framesMeta = Math.max(1, Number(animation?.frames) || 0)
    let trusted = Math.max(meta, framesMeta)
    if (natural.w > 0 && natural.h > 0) {
      // pack 后单帧常接近正方形；此时 ratio≈帧数。若仍按 0.55 竖构图反推，
      // 会把 8 帧误判成 16，运行时只显示半只角色。
      if (trusted >= 2) {
        const cellAspect = (natural.w / trusted) / natural.h
        if (cellAspect >= 0.35 && cellAspect <= 2.4) return Math.min(24, trusted)
      }
      const inferred = inferMotionColumns({
        naturalWidth: natural.w,
        naturalHeight: natural.h,
        width: natural.w,
        height: natural.h,
      })
      // meta 丢失/写成 1 时，用画幅把「整条摊开」纠回来
      if (trusted <= 1 && inferred >= 2) return Math.min(24, inferred)
      // meta 明显偏小且按正方形帧数也对不上时，才改信画幅推断
      if (trusted >= 2 && inferred >= trusted + 2) {
        const squareGuess = Math.round(natural.w / Math.max(1, natural.h))
        if (Math.abs(squareGuess - trusted) <= 1) return Math.min(24, trusted)
        return Math.min(24, inferred)
      }
      if (trusted >= 2) return Math.min(24, trusted)
      return Math.max(1, inferred)
    }
    return Math.max(1, trusted)
  }, [animation?.columns, animation?.frames, natural.w, natural.h])

  const frames = Math.max(1, Math.min(columns, Number(animation?.frames) || columns))
  const fps = Math.max(1, Math.min(10, Number(animation?.fps) || 6))
  const loop = animation?.loop !== false

  useEffect(() => {
    const strip = stripRef.current
    if (!strip || !source) return undefined
    let frame = 0
    let raf = 0
    let lastAt = 0
    let stopped = false
    const frameMs = 1000 / fps

    const paint = () => {
      strip.style.transform = `translate3d(-${(frame / columns) * 100}%, 0, 0)`
    }
    paint()
    if (frames <= 1 || paused) return undefined

    const tick = (now) => {
      if (stopped) return
      if (document.visibilityState === 'hidden') {
        lastAt = now
        raf = window.requestAnimationFrame(tick)
        return
      }
      if (!lastAt) lastAt = now
      if (now - lastAt >= frameMs) {
        // 低帧率时宁可延长当前格，也不能跳过中间动作帧；跳帧会让跑步
        // 看起来卡顿、像只播放了半套动作。
        const candidate = frame + 1
        // 最后一帧也要完整停留一个 frameMs；此前在刚切到最后一帧时就结束，
        // 视觉上会像动作只播了一半。
        if (!loop && candidate >= frames) {
          frame = frames - 1
          paint()
          stopped = true
          onCompleteRef.current?.()
          return
        }
        frame = candidate % frames
        lastAt = now
        paint()
      }
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => {
      stopped = true
      if (raf) window.cancelAnimationFrame(raf)
    }
  }, [source, columns, frames, fps, loop, paused])

  if (!source) return null

  return (
    <span className={`wf-pet-sprite-player ${className}`.trim()} aria-hidden="true">
      <span className="wf-pet-sprite-player-viewport">
        <img
          ref={stripRef}
          className="wf-pet-sprite-player-strip"
          src={source}
          alt=""
          draggable={false}
          style={{
            width: `${columns * 100}%`,
            transform: 'translate3d(0, 0, 0)',
          }}
        />
      </span>
    </span>
  )
}
