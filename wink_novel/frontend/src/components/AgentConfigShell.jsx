/** 统一的 Agent 配置页布局（小说详情 / 拆书续写 / 弹窗共用） */

import { ModelPickerField } from './ModelPickerModal'

export function AgentConfigShell({
  title,
  description,
  configuredCount = 0,
  totalCount = 0,
  dirty = false,
  saving = false,
  loading = false,
  error = '',
  msg = '',
  onSave,
  children,
}) {
  const complete = totalCount > 0 && configuredCount >= totalCount

  return (
    <div className="agent-config-view">
      <div className="agent-config-view-head">
        <div className="agent-config-view-head-text">
          <h2 className="agent-config-view-title">{title}</h2>
          {description && <p className="agent-config-view-desc">{description}</p>}
        </div>
        <div className="agent-config-view-actions">
          <span className={`agent-config-view-status${complete ? ' is-ok' : ' is-warn'}`}>
            {configuredCount}/{totalCount} 已配置
          </span>
          <button
            type="button"
            className="btn-primary"
            disabled={!dirty || saving || loading}
            onClick={onSave}
          >
            {saving ? '保存中…' : '保存配置'}
          </button>
        </div>
      </div>

      {error && <p className="continue-panel-error">{error}</p>}
      {msg && <p className="continue-panel-msg">{msg}</p>}

      {loading && !children ? (
        <p className="empty-hint">加载 Agent 配置…</p>
      ) : (
        <div className="agent-config-view-body">{children}</div>
      )}
    </div>
  )
}

export function AgentConfigSection({ title, subtitle, children }) {
  return (
    <section className="agent-config-section-card">
      <header className="agent-config-section-head">
        <h3>{title}</h3>
        {subtitle && <p>{subtitle}</p>}
      </header>
      <div className="agent-config-grid">{children}</div>
    </section>
  )
}

export function AgentConfigRow({
  id,
  label,
  required = false,
  value = '',
  onChange,
  gatewayInfo = null,
  options = [],
  hint = '',
  placeholder = '选择模型…',
  disabled = false,
  warn = false,
  clearable = true,
}) {
  return (
    <div className={`agent-config-row${warn ? ' is-warn' : ''}`}>
      <label className="agent-config-row-label" htmlFor={id}>
        {label}
        {required && <span className="agent-config-required">*</span>}
      </label>
      {gatewayInfo ? (
        <ModelPickerField
          id={id}
          value={value}
          onChange={onChange}
          gatewayInfo={gatewayInfo}
          disabled={disabled}
          placeholder={placeholder}
          clearable={clearable}
          title={`选择模型 · ${label}`}
        />
      ) : (
        <select
          id={id}
          className="agent-config-select"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange?.(e.target.value)}
        >
          <option value="">{placeholder}</option>
          {options.map((m) => (
            <option key={m.id} value={m.id}>{m.label}</option>
          ))}
        </select>
      )}
      {hint && <span className="agent-config-row-hint">{hint}</span>}
    </div>
  )
}
