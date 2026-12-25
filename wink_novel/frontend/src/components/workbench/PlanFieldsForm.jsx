import { PLAN_FIELDS } from './planFieldConfig'

/**
 * 结构化章节规划字段表单（手写 / AI 预览 / 抽卡编辑共用）
 */
export default function PlanFieldsForm({
  values,
  onChange,
  idPrefix = 'plan',
  title = '',
  subtitle = '',
  badge = '',
}) {
  const setField = (key, val) => {
    onChange?.({ ...values, [key]: val })
  }

  return (
    <div className="plan-fields-form">
      {(title || badge) && (
        <header className="plan-fields-form__head">
          <div>
            {badge && <span className="plan-fields-form__badge">{badge}</span>}
            {title && <h4 className="plan-fields-form__title">{title}</h4>}
            {subtitle && <p className="plan-fields-form__sub">{subtitle}</p>}
          </div>
        </header>
      )}
      <div className="plan-fields-form__list">
        {PLAN_FIELDS.map((f) => {
          const filled = Boolean(String(values?.[f.key] || '').trim())
          return (
            <div key={f.key} className={`plan-fields-form__item${filled ? ' is-filled' : ''}`}>
              <div className="plan-fields-form__item-head">
                <span className="plan-fields-form__step">{f.step}</span>
                <div className="plan-fields-form__item-meta">
                  <label className="plan-fields-form__label" htmlFor={`${idPrefix}-${f.key}`}>
                    {f.label}
                    {f.required && <span className="plan-fields-form__req">必填</span>}
                  </label>
                  <span className="plan-fields-form__hint">{f.hint}</span>
                </div>
                {filled && <span className="plan-fields-form__check" aria-hidden>✓</span>}
              </div>
              <textarea
                id={`${idPrefix}-${f.key}`}
                className="plan-fields-form__input"
                value={values?.[f.key] || ''}
                onChange={(e) => setField(f.key, e.target.value)}
                rows={f.rows}
                placeholder={f.placeholder}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}
