import { EDGE_COLORS, EDGE_DASHES, EDGE_LINE_STYLES, EDGE_WIDTHS } from './canvasActions'
import { IconChevronLeft } from './WorkflowIcons'

const EDGE_OPACITIES = [
  { id: 'soft', label: '淡', value: 0.45 },
  { id: 'normal', label: '中', value: 0.75 },
  { id: 'strong', label: '实', value: 0.95 },
  { id: 'full', label: '满', value: 1 },
]

const EDGE_RADIUS = [
  { id: 'sharp', label: '直角', value: 0 },
  { id: 'soft', label: '柔和', value: 8 },
  { id: 'round', label: '圆润', value: 16 },
  { id: 'pill', label: '大圆', value: 28 },
]

const EDGE_ANIM_SPEEDS = [
  { id: 'slow', label: '慢', value: 'slow' },
  { id: 'normal', label: '中', value: 'normal' },
  { id: 'fast', label: '快', value: 'fast' },
]

const LINE_GLYPHS = {
  bezier: 'M3 17C8 5 13 23 21 9',
  smoothstep: 'M3 18H9V8H21',
  straight: 'M3 18L21 6',
  step: 'M3 18H12V6H21',
}

const DASH_GLYPHS = {
  solid: 'M2 12H22',
  dashed: 'M2 12H8M11 12H17M20 12H22',
  dotted: 'M3 12H5M9 12H11M15 12H17M21 12H22',
  loose: 'M2 12H9M15 12H22',
}

const DEFAULT_EDGE_STYLE = {
  lineStyle: 'bezier',
  animated: true,
  strokeColor: '',
  strokeWidth: 0,
  dashStyle: 'solid',
  strokeOpacity: 0,
  smoothStepRadius: 12,
  showArrow: true,
  animSpeed: 'normal',
  label: '',
}

function Row({ label, mixed, value, children }) {
  return (
    <div className="wf-edge-row">
      <div className="wf-edge-row-meta">
        <span className="wf-edge-row-label">{label}</span>
        {mixed ? <span className="wf-edge-mixed">混</span> : null}
        {value != null && value !== '' ? <span className="wf-edge-row-value">{value}</span> : null}
      </div>
      <div className="wf-edge-row-control">{children}</div>
    </div>
  )
}

function Pill({ active, disabled, onClick, children, title, className = '' }) {
  return (
    <button
      type="button"
      title={title}
      className={`wf-edge-pill ${active ? 'is-active' : ''} ${className}`.trim()}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

/**
 * 连线样式面板 — 精致属性编辑器风格
 */
export default function WorkflowEdgeInspector({
  edgeCount = 0,
  nodeCount = 0,
  readOnly = false,
  lineStyle = 'bezier',
  lineStyleMixed = false,
  animated = true,
  animateMixed = false,
  strokeColor = '',
  colorMixed = false,
  strokeWidth = 0,
  widthMixed = false,
  dashStyle = 'solid',
  dashMixed = false,
  strokeOpacity = 0,
  opacityMixed = false,
  smoothStepRadius = 12,
  radiusMixed = false,
  showArrow = true,
  arrowMixed = false,
  animSpeed = 'normal',
  animSpeedMixed = false,
  edgeLabel = '',
  labelMixed = false,
  className = '',
  onPatch,
  onClose,
}) {
  const rootClass = `wf-inspector wf-inspector--edge ${className}`.trim()
  const patch = (next) => {
    if (readOnly) return
    onPatch?.(next)
  }

  const activeColorPreset = colorMixed
    ? null
    : EDGE_COLORS.find((c) => (c.value || '') === (strokeColor || ''))

  const effectiveOpacity = Number(strokeOpacity) > 0 ? Number(strokeOpacity) : 0.75
  const showRadius = lineStyle === 'smoothstep' || lineStyle === 'step' || lineStyleMixed
  const subtitle = nodeCount > 0
    ? `${edgeCount} 线 · ${nodeCount} 节点`
    : (edgeCount > 1 ? `${edgeCount} 条连线` : '单条连线')

  const previewColor = strokeColor || '#8b7cf8'
  const previewWidth = Number(strokeWidth) > 0 ? Number(strokeWidth) : 2
  const previewDash = {
    solid: undefined,
    dashed: '6 4',
    dotted: '1.2 4',
    loose: '10 7',
  }[dashStyle || 'solid']

  const widthLabel = widthMixed ? '—' : (Number(strokeWidth) > 0 ? `${Number(strokeWidth).toFixed(1)}` : '自动')
  const opacityLabel = opacityMixed ? '—' : `${Math.round(effectiveOpacity * 100)}%`

  return (
    <aside className={rootClass}>
      <header className="wf-edge-head">
        {onClose && (
          <button type="button" className="wf-inspector-close" onClick={onClose} aria-label="关闭面板">
            <IconChevronLeft size={18} />
          </button>
        )}
        <div className="wf-edge-head-copy">
          <strong>连线设置</strong>
          <span>数据流 · {subtitle}</span>
        </div>
        <button
          type="button"
          className="wf-edge-head-reset"
          disabled={readOnly}
          onClick={() => patch({ ...DEFAULT_EDGE_STYLE })}
          title="恢复默认"
        >
          重置
        </button>
      </header>

      <div className="wf-inspector-scroll-wrap">
        <div className="wf-edge-body">
          {readOnly && (
            <p className="wf-edge-readonly">只读模式，样式不可修改</p>
          )}

          <div className="wf-edge-canvas" aria-hidden>
            <svg viewBox="0 0 280 64" preserveAspectRatio="none">
              <path
                className="wf-edge-canvas-guide"
                d="M24 32 C 80 8, 120 56, 160 32 S 220 8, 256 32"
                fill="none"
              />
              <path
                d="M24 32 C 80 8, 120 56, 160 32 S 220 8, 256 32"
                fill="none"
                stroke={previewColor}
                strokeWidth={previewWidth}
                strokeOpacity={effectiveOpacity}
                strokeDasharray={previewDash}
                strokeLinecap="round"
              />
              {showArrow !== false && !arrowMixed && (
                <path
                  d="M248 26 L258 32 L248 38"
                  fill="none"
                  stroke={previewColor}
                  strokeOpacity={effectiveOpacity}
                  strokeWidth={Math.max(1.4, previewWidth * 0.85)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </svg>
          </div>

          <section className="wf-edge-block">
            <Row label="路径" mixed={lineStyleMixed}>
              <div className="wf-edge-track wf-edge-track--icons">
                {EDGE_LINE_STYLES.map((s) => (
                  <Pill
                    key={s.id}
                    title={s.label}
                    active={!lineStyleMixed && lineStyle === s.id}
                    disabled={readOnly}
                    onClick={() => patch({ lineStyle: s.id })}
                    className="wf-edge-pill--icon"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden>
                      <path
                        d={LINE_GLYPHS[s.id]}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <em>{s.label}</em>
                  </Pill>
                ))}
              </div>
            </Row>

            <Row label="线型" mixed={dashMixed}>
              <div className="wf-edge-track wf-edge-track--icons">
                {EDGE_DASHES.map((d) => (
                  <Pill
                    key={d.id}
                    title={d.label}
                    active={!dashMixed && (dashStyle || 'solid') === d.value}
                    disabled={readOnly}
                    onClick={() => patch({ dashStyle: d.value })}
                    className="wf-edge-pill--icon"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden>
                      <path
                        d={DASH_GLYPHS[d.id]}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                      />
                    </svg>
                    <em>{d.label}</em>
                  </Pill>
                ))}
              </div>
            </Row>

            {showRadius && (
              <Row label="拐角" mixed={radiusMixed}>
                <div className="wf-edge-track">
                  {EDGE_RADIUS.map((r) => (
                    <Pill
                      key={r.id}
                      active={!radiusMixed && Number(smoothStepRadius ?? 12) === r.value}
                      disabled={readOnly}
                      onClick={() => patch({
                        smoothStepRadius: r.value,
                        ...(lineStyle === 'bezier' || lineStyle === 'straight' ? { lineStyle: 'smoothstep' } : {}),
                      })}
                    >
                      {r.label}
                    </Pill>
                  ))}
                </div>
              </Row>
            )}
          </section>

          <section className="wf-edge-block">
            <Row label="粗细" mixed={widthMixed} value={widthLabel}>
              <div className="wf-edge-track">
                {EDGE_WIDTHS.map((w) => (
                  <Pill
                    key={w.id}
                    active={!widthMixed && (Number(strokeWidth) || 0) === w.value}
                    disabled={readOnly}
                    onClick={() => patch({ strokeWidth: w.value })}
                  >
                    {w.label}
                  </Pill>
                ))}
              </div>
              <label className="wf-edge-range">
                <input
                  type="range"
                  min={1}
                  max={6}
                  step={0.1}
                  disabled={readOnly}
                  value={Number(strokeWidth) > 0 ? Number(strokeWidth) : 2}
                  onChange={(e) => patch({ strokeWidth: Number(e.target.value) })}
                />
              </label>
            </Row>

            <Row label="透明度" mixed={opacityMixed} value={opacityLabel}>
              <div className="wf-edge-track">
                {EDGE_OPACITIES.map((o) => (
                  <Pill
                    key={o.id}
                    active={!opacityMixed && Math.abs(effectiveOpacity - o.value) < 0.02}
                    disabled={readOnly}
                    onClick={() => patch({ strokeOpacity: o.value })}
                  >
                    {o.label}
                  </Pill>
                ))}
              </div>
              <label className="wf-edge-range">
                <input
                  type="range"
                  min={0.2}
                  max={1}
                  step={0.05}
                  disabled={readOnly}
                  value={effectiveOpacity}
                  onChange={(e) => patch({ strokeOpacity: Number(e.target.value) })}
                />
              </label>
            </Row>
          </section>

          <section className="wf-edge-block">
            <Row label="颜色" mixed={colorMixed}>
              <div className="wf-edge-colors">
                {EDGE_COLORS.map((c) => {
                  const isActive = activeColorPreset?.id === c.id
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className={`wf-edge-dot ${c.id === 'auto' ? 'is-auto' : ''} ${isActive ? 'is-active' : ''}`}
                      title={c.id === 'auto' ? '自动' : c.label}
                      disabled={readOnly}
                      onClick={() => patch({ strokeColor: c.value })}
                      style={c.value ? { '--dot': c.value } : undefined}
                    >
                      {c.id === 'auto' ? 'A' : null}
                    </button>
                  )
                })}
                <label className="wf-edge-dot is-custom" title="自定义">
                  <span style={{ background: strokeColor || 'conic-gradient(from 90deg, #ef4444, #eab308, #22c55e, #3b82f6, #a855f7, #ef4444)' }} />
                  <input
                    type="color"
                    value={strokeColor || '#a78bfa'}
                    disabled={readOnly}
                    onChange={(e) => patch({ strokeColor: e.target.value })}
                  />
                </label>
              </div>
              {strokeColor ? (
                <div className="wf-edge-hex">{strokeColor.toUpperCase()}</div>
              ) : null}
            </Row>
          </section>

          <section className="wf-edge-block">
            <Row label="箭头" mixed={arrowMixed}>
              <div className="wf-edge-track wf-edge-track--duo">
                <Pill
                  active={!arrowMixed && showArrow !== false}
                  disabled={readOnly}
                  onClick={() => patch({ showArrow: true })}
                >
                  显示
                </Pill>
                <Pill
                  active={!arrowMixed && showArrow === false}
                  disabled={readOnly}
                  onClick={() => patch({ showArrow: false })}
                >
                  隐藏
                </Pill>
              </div>
            </Row>

            <Row label="动画" mixed={animateMixed || animSpeedMixed}>
              <div className="wf-edge-track wf-edge-track--duo">
                <Pill
                  active={!animateMixed && animated}
                  disabled={readOnly}
                  onClick={() => patch({ animated: true })}
                >
                  开启
                </Pill>
                <Pill
                  active={!animateMixed && !animated}
                  disabled={readOnly}
                  onClick={() => patch({ animated: false })}
                >
                  关闭
                </Pill>
              </div>
              {(animated || animateMixed) && (
                <div className="wf-edge-track">
                  {EDGE_ANIM_SPEEDS.map((s) => (
                    <Pill
                      key={s.id}
                      active={!animSpeedMixed && (animSpeed || 'normal') === s.value}
                      disabled={readOnly || (!animated && !animateMixed)}
                      onClick={() => patch({ animSpeed: s.value, animated: true })}
                    >
                      {s.label}
                    </Pill>
                  ))}
                </div>
              )}
            </Row>
          </section>

          <section className="wf-edge-block wf-edge-block--last">
            <Row label="画布备注" mixed={labelMixed}>
              <input
                className="wf-edge-input"
                type="text"
                placeholder={labelMixed ? '多种备注…' : '可选；填写后才会显示在连线中点'}
                value={labelMixed ? '' : (edgeLabel || '')}
                disabled={readOnly}
                onChange={(e) => patch({ label: e.target.value })}
              />
            </Row>
          </section>

          <p className="wf-edge-footnote">
            {nodeCount > 0
              ? '混合选区优先编辑连线'
              : '样式随工作流自动保存'}
          </p>
        </div>
      </div>
    </aside>
  )
}
