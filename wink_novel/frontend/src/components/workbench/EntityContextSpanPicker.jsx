import { useMemo } from 'react'
import {
  formatEntityContextRange,
  resolveEntityAnchorChapter,
} from '../../workbenchAgentUtils'

const SPAN_OPTIONS = [0, 1, 2, 3, 4, 5]

export default function EntityContextSpanPicker({
  value = 2,
  entityCard = null,
  onChange,
  onClose,
  pickerMode = false,
}) {
  const anchor = useMemo(
    () => resolveEntityAnchorChapter(entityCard),
    [entityCard],
  )

  const activeMeta = formatEntityContextRange(entityCard, value)

  return (
    <div className={`agent-refine-picker agent-entity-context-picker${pickerMode ? ' agent-entity-context-picker--popover' : ''}`}>
      <div className="agent-refine-picker__head">
        <div className="agent-refine-picker__head-text">
          <div className="agent-refine-picker__title">正文范围</div>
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

      <div className="agent-refine-picker__body agent-entity-context-picker__body">
        <p className="agent-entity-context-picker__hint">
          {anchor > 0
            ? `以最新出场第 ${anchor} 章为锚点，选择向前读取的章数（不读取出场章之后的内容）。`
            : '请先从中间栏选择实体；选定后将按最新出场章计算正文范围。'}
        </p>

        <ul className="agent-entity-context-picker__list" role="listbox" aria-label="正文范围">
          {SPAN_OPTIONS.map((span) => {
            const label = formatEntityContextRange(entityCard, span)
            const active = Number(value) === span
            return (
              <li key={span} role="presentation">
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={`agent-entity-context-picker__option${active ? ' is-active' : ''}`}
                  onClick={() => onChange?.(span)}
                >
                  <span className="agent-entity-context-picker__option-label">
                    {span === 0 ? '仅出场章' : `前 ${span} 章 + 出场章`}
                  </span>
                  <span className="agent-entity-context-picker__option-meta">{label}</span>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
