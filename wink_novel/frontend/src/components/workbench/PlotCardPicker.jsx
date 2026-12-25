import { useState } from 'react'
import { PLAN_FIELDS, truncateText } from './planFieldConfig'

const CARD_ACCENTS = ['a', 'b', 'c']
const PREVIEW_KEYS = ['章节名称', '本章剧情', '主角修为变化', '冲突', '章末钩子']

export default function PlotCardPicker({
  options = [],
  loading = false,
  pickedId = null,
  onPickForEdit,
  onRedraw,
}) {
  const [localPicked, setLocalPicked] = useState(null)
  const activePicked = pickedId ?? localPicked
  const showPlaceholder = options.length === 0

  const resolveFields = (opt) => {
    const raw = opt?.fields && typeof opt.fields === 'object' ? opt.fields : {}
    const out = {}
    PLAN_FIELDS.forEach((f) => {
      const v = String(raw[f.key] || '').trim()
      if (v) out[f.key] = v
    })
    if (!out.本章剧情 && opt?.plot) out.本章剧情 = String(opt.plot).trim()
    if (!out.本章目标 && opt?.summary) out.本章目标 = String(opt.summary).trim()
    return out
  }

  const handlePick = (opt) => {
    if (!opt) return
    const id = opt.id || null
    setLocalPicked(id)
    onPickForEdit?.(opt)
  }

  if (showPlaceholder && !loading) {
    return null
  }

  return (
    <div className="plot-card-picker">
      <div className="plot-card-picker__head">
        <h4 className="plot-card-picker__section-title">选择一个剧情方向</h4>
        <p className="plot-card-picker__section-desc">点击下方卡片选用，可在下方继续编辑各字段</p>
      </div>
      <div className="plot-card-picker__grid">
        {(showPlaceholder ? [0, 1, 2] : options.slice(0, 3)).map((item, i) => {
          if (showPlaceholder) {
            return (
              <article
                key={i}
                className={`plot-card-picker__card plot-card-picker__card--placeholder${loading ? ' is-loading' : ''}`}
                aria-hidden
              >
                <span className="plot-card-picker__badge">方案 {CARD_ACCENTS[i].toUpperCase()}</span>
                <h5 className="plot-card-picker__title">生成中…</h5>
                <div className="plot-card-picker__placeholder-bars">
                  <span /><span /><span />
                </div>
              </article>
            )
          }

          const opt = item
          const cardId = opt.id || String(i)
          const isPicked = activePicked === cardId
          const fields = resolveFields(opt)
          const accent = CARD_ACCENTS[i] || 'x'

          return (
            <article
              key={cardId}
              className={`plot-card-picker__card plot-card-picker__card--structured plot-card-picker__card--${accent}${isPicked ? ' is-picked' : ''}`}
            >
              <div className="plot-card-picker__card-top">
                <span className="plot-card-picker__badge">方案 {accent.toUpperCase()}</span>
                {isPicked && <span className="plot-card-picker__picked-tag">已选用</span>}
              </div>
              <h5 className="plot-card-picker__title">{opt.title || `方向 ${i + 1}`}</h5>
              {opt.summary && (
                <p className="plot-card-picker__tagline">{opt.summary}</p>
              )}
              <dl className="plot-card-picker__fields">
                {PREVIEW_KEYS.map((key) => {
                  const fieldDef = PLAN_FIELDS.find((f) => f.key === key)
                  const val = fields[key] || ''
                  if (!val) return null
                  return (
                    <div key={key} className="plot-card-picker__field-row">
                      <dt>{fieldDef?.label || key}</dt>
                      <dd>{truncateText(val, key === '本章剧情' ? 96 : 48)}</dd>
                    </div>
                  )
                })}
              </dl>
              <button
                type="button"
                className={`btn-small plot-card-picker__pick${isPicked ? ' is-active' : ''}`}
                onClick={() => handlePick(opt)}
              >
                {isPicked ? '正在编辑此方案' : '选用此方案'}
              </button>
            </article>
          )
        })}
      </div>
      {options.length > 0 && (
        <div className="plot-card-picker__foot">
          <button
            type="button"
            className="btn-small btn-ghost"
            onClick={() => {
              setLocalPicked(null)
              onRedraw?.()
            }}
            disabled={loading}
          >
            重新抽卡
          </button>
        </div>
      )}
    </div>
  )
}
