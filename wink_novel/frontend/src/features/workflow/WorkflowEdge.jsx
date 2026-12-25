import {
  BaseEdge,
  EdgeLabelRenderer,
  MarkerType,
  getBezierPath,
  getSmoothStepPath,
  getStraightPath,
} from '@xyflow/react'

function buildEdgePath(lineStyle, params, data = {}) {
  switch (lineStyle) {
    case 'straight':
      return getStraightPath(params)
    case 'smoothstep':
      return getSmoothStepPath({ ...params, borderRadius: data?.smoothStepRadius ?? 12 })
    case 'step':
      return getSmoothStepPath({ ...params, borderRadius: data?.smoothStepRadius ?? 0 })
    case 'bezier':
    default:
      return getBezierPath(params)
  }
}

const DASH_PATTERNS = { dashed: '7 5', dotted: '1.5 5', loose: '12 8' }

export default function WorkflowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  markerEnd,
  style,
  selected,
}) {
  const lineStyle = data?.lineStyle || 'bezier'
  const pathParams = {
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  }
  const [edgePath, labelX, labelY] = buildEdgePath(lineStyle, pathParams, data)

  const active = data?.active
  const running = data?.running
  const done = data?.done
  const pending = data?.pending && !active && !done
  const flowHighlight = data?.flowHighlight
  // 预览默认 suppressMotion；执行中边仍要显示流光（写作运行面板依赖此路径）
  const showFlow = !!(active || running)
    || (!data?.suppressMotion && data?.animated !== false)
  const animSpeed = data?.animSpeed || 'normal'
  const showArrow = data?.showArrow !== false
  const customLabel = typeof data?.label === 'string' ? data.label.trim() : ''
  // 输入绑定属于配置数据，不应在选中连线时临时暴露到画布。
  // 画布只展示用户主动填写的连线标签，保持视觉干净且避免与 Prompt 引用混淆。
  const label = customLabel

  // 用户自定义色优先；执行态不改基线色，动态效果与创作台选中连线一致
  let strokeColor = '#64748b'
  if (data?.strokeColor) {
    strokeColor = data.strokeColor
  } else if (data?.edgeScope === 'snippet-io') {
    strokeColor = data?.ioDirection === 'out' ? '#10b981' : '#3b82f6'
  } else if (data?.edgeScope === 'snippet-internal') {
    strokeColor = '#94a3b8'
  } else if (done) {
    strokeColor = '#10b981'
  } else if (flowHighlight || active || running) {
    strokeColor = '#7c6df0'
  } else if (selected) {
    strokeColor = '#8b7cf8'
  }

  const baseWidth = selected ? 2.4 : active ? 2.8 : done ? 2.4 : 2
  const customWidth = Number(data?.strokeWidth) || 0
  const strokeWidth = customWidth > 0 ? customWidth + (selected ? 0.6 : 0) : baseWidth
  const strokeDasharray = data?.dashStyle && DASH_PATTERNS[data.dashStyle]
    ? DASH_PATTERNS[data.dashStyle]
    : undefined

  const customOpacity = Number(data?.strokeOpacity)
  let strokeOpacity
  if (customOpacity > 0) {
    strokeOpacity = Math.min(1, Math.max(0.15, customOpacity + (selected ? 0.05 : 0)))
  } else if (data?.strokeColor) {
    strokeOpacity = selected ? 1 : (pending ? 0.78 : 0.92)
  } else {
    strokeOpacity = active ? 1 : done ? 0.92 : pending ? 0.72 : selected ? 0.9 : 0.82
  }

  const useCustomColorClass = !!(
    data?.strokeColor
    || active
    || running
    || done
    || flowHighlight
  )
  const edgeClass = [
    'wf-edge',
    active ? 'is-active' : '',
    done ? 'is-done' : '',
    pending ? 'is-pending' : '',
    flowHighlight ? 'is-flow-highlight' : '',
    selected ? 'is-selected' : '',
    data?.edgeScope === 'snippet-io' ? 'is-snippet-io' : '',
    data?.edgeScope === 'snippet-io' && data?.ioDirection === 'in' ? 'is-io-in' : '',
    data?.edgeScope === 'snippet-io' && data?.ioDirection === 'out' ? 'is-io-out' : '',
    data?.edgeScope === 'snippet-internal' ? 'is-snippet-internal' : '',
    useCustomColorClass ? 'has-custom-color' : '',
    strokeDasharray ? 'has-custom-dash' : '',
    customWidth > 0 ? 'has-custom-width' : '',
    customOpacity > 0 ? 'has-custom-opacity' : '',
    `is-style-${lineStyle}`,
    `is-anim-${animSpeed}`,
  ].filter(Boolean).join(' ')

  const resolvedMarker = showArrow
    ? (markerEnd || {
      type: MarkerType.ArrowClosed,
      width: 16,
      height: 16,
      color: strokeColor,
    })
    : undefined

  return (
    <>
      {(active || running) && (
        <path
          d={edgePath}
          fill="none"
          className="wf-edge-glow is-soft"
          strokeWidth={Math.max(6, strokeWidth + 4)}
          pointerEvents="none"
        />
      )}
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={resolvedMarker}
        style={{
          ...style,
          ...(useCustomColorClass ? { '--wf-edge-custom': strokeColor } : {}),
          ...(strokeDasharray ? { '--wf-edge-dash': strokeDasharray } : {}),
          ...(customWidth > 0 ? { '--wf-edge-width': `${strokeWidth}px` } : {}),
          ...(customOpacity > 0 ? { '--wf-edge-opacity': String(strokeOpacity) } : {}),
          stroke: strokeColor,
          strokeWidth,
          strokeOpacity,
          // 执行中交给 RF .animated dashdraw，避免与自定义虚线冲突
          ...((active || running) ? {} : (strokeDasharray ? { strokeDasharray } : {})),
        }}
        className={edgeClass}
        interactionWidth={20}
      />
      {/* 与创作台「选中 + 开启动画」相同的柔和叠加流光 */}
      {showFlow && (active || running || selected) && (
        <path
          d={edgePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth={Math.max(1.2, strokeWidth * 0.7)}
          strokeDasharray="4 16"
          strokeLinecap="round"
          strokeOpacity={0.4}
          className={`wf-edge-flow is-speed-${animSpeed || 'normal'} is-idle`}
          pointerEvents="none"
        />
      )}
      {label ? (
        <EdgeLabelRenderer>
          <div
            className={`wf-edge-label ${selected ? 'is-selected' : ''}`}
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'all',
            }}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  )
}
