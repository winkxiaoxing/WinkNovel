import { useCallback, useEffect, useState } from 'react'
import {
  formatNeighborContextMeta,
  normalizeNeighborContextConfig,
} from '../../workbenchAgentUtils'

const PRESETS = [
  { key: 'layer0', label: '仅承接上章', config: { prev_span: 0, next_span: 0, include_plan: true, include_traces: true } },
  { key: 'default', label: '前3后2', config: { prev_span: 3, next_span: 2, include_plan: true, include_traces: true } },
  { key: 'wide', label: '前5后3', config: { prev_span: 5, next_span: 3, include_plan: true, include_traces: true } },
]

function clampSpan(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(Math.round(n), 10))
}

export default function NeighborContextPicker({
  value,
  onChange,
  onClose,
  pickerMode = false,
}) {
  const [draft, setDraft] = useState(() => normalizeNeighborContextConfig(value))

  useEffect(() => {
    setDraft(normalizeNeighborContextConfig(value))
  }, [value])

  const applyDraft = useCallback((next) => {
    const normalized = normalizeNeighborContextConfig(next)
    setDraft(normalized)
    onChange?.(normalized)
  }, [onChange])

  const updateField = (key, val) => {
    applyDraft({ ...draft, [key]: val })
  }

  const activeMeta = formatNeighborContextMeta(draft)

  return (
    <div className={`agent-refine-picker agent-neighbor-picker${pickerMode ? ' agent-neighbor-picker--popover' : ''}`}>
      <div className="agent-refine-picker__head">
        <div className="agent-refine-picker__head-text">
          <div className="agent-refine-picker__title">邻章上下文</div>
          <div className="agent-refine-picker__active">
            当前：
            <strong>{activeMeta}</strong>
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            className="agent-refine-picker__btn is-ghost"
            onClick={onClose}
            aria-label="关闭"
          >
            ✕
          </button>
        )}
      </div>

      <div className="agent-refine-picker__body agent-neighbor-picker__body">
        <p className="agent-neighbor-picker__hint">
          每次发送消息时，按下方范围加载邻章剧情规划与状态追踪。默认仅注入上一章承接（Layer 0），与下方设置叠加。
        </p>

        <div className="agent-neighbor-picker__presets">
          {PRESETS.map((p) => (
            <button
              key={p.key}
              type="button"
              className="agent-neighbor-picker__preset"
              onClick={() => applyDraft(p.config)}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="agent-neighbor-picker__row">
          <label className="agent-neighbor-picker__field">
            <span className="agent-neighbor-picker__label">前向章数</span>
            <input
              type="number"
              min={0}
              max={10}
              value={draft.prev_span}
              onChange={(e) => updateField('prev_span', clampSpan(e.target.value))}
            />
          </label>
          <label className="agent-neighbor-picker__field">
            <span className="agent-neighbor-picker__label">后向章数</span>
            <input
              type="number"
              min={0}
              max={10}
              value={draft.next_span}
              onChange={(e) => updateField('next_span', clampSpan(e.target.value))}
            />
          </label>
        </div>

        <div className="agent-neighbor-picker__checks">
          <label className="agent-neighbor-picker__check">
            <input
              type="checkbox"
              checked={draft.include_plan}
              onChange={(e) => updateField('include_plan', e.target.checked)}
            />
            <span>剧情规划卡</span>
          </label>
          <label className="agent-neighbor-picker__check">
            <input
              type="checkbox"
              checked={draft.include_traces}
              onChange={(e) => updateField('include_traces', e.target.checked)}
            />
            <span>状态追踪</span>
          </label>
        </div>
      </div>
    </div>
  )
}
