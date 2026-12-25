import { useEffect, useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { buildCatalogMaps, formatCatalogOptionSummary } from '../catalogUtils'

export default function ModelPickerModal({
  open, onClose, gatewayInfo, value = '', onSelect, title = '选择模型',
}) {
  const titleId = useId()
  const [search, setSearch] = useState('')

  useEffect(() => {
    if (!open) return undefined
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [open, onClose])

  if (!open) return null

  const options = gatewayInfo?.options || []
  const query = search.trim().toLowerCase()
  const filteredOptions = options.filter((option) =>
    [option.label, option.model].some((value) => String(value || '').toLowerCase().includes(query)),
  )

  return createPortal(
    <div className="model-picker-overlay" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={onClose}>
      <div className="model-picker-dialog" onClick={(event) => event.stopPropagation()}>
        <header className="model-picker-head">
          <h3 id={titleId}>{title}</h3>
          <button className="btn-ghost btn-sm model-picker-close-btn" type="button" onClick={onClose}>关闭</button>
        </header>
        {options.length > 0 && (
          <div className="model-picker-search-wrap">
            <input
              className="config-input model-picker-search"
              type="search"
              aria-label="搜索模型"
              placeholder="搜索模型"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
        )}
        <div className="model-picker-body">
          {!filteredOptions.length ? (
            <p className="empty-hint">{options.length ? '没有匹配的模型' : '请先在「AI 配置」中添加模型。'}</p>
          ) : (
            <div className="model-picker-grid">
              {filteredOptions.map((option) => (
                <button
                  key={option.id}
                  className={`model-picker-card${value === option.id ? ' is-selected' : ''}`}
                  type="button"
                  aria-pressed={value === option.id}
                  onClick={() => { onSelect?.(option.id); onClose() }}
                >
                  <div className="model-picker-card-top">
                    <span className="model-picker-card-label">{option.label || option.model}</span>
                    {option.thinking_enabled && <span className="model-picker-badge model-picker-badge--think">思考</span>}
                  </div>
                  <div className="model-picker-card-model">{option.model}</div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}

export function ModelPickerField({
  id, value = '', onChange, gatewayInfo, disabled = false, placeholder = '选择模型…',
  clearable = true, title = '选择模型',
}) {
  const [open, setOpen] = useState(false)
  const { byId } = buildCatalogMaps(gatewayInfo)
  const summary = value ? formatCatalogOptionSummary(byId[value]) : placeholder

  return (
    <>
      <div className="model-picker-field">
        <button id={id} type="button"
          className={`model-picker-trigger${!value ? ' is-empty' : ''}`}
          disabled={disabled || !gatewayInfo}
          onClick={() => setOpen(true)}
        >
          <span className="model-picker-trigger-text">{summary}</span>
          {value && <span className="model-picker-trigger-action">选择模型</span>}
        </button>
        {clearable && value && (
          <button className="btn-ghost btn-sm model-picker-clear" type="button" disabled={disabled} onClick={() => onChange?.('')}>
            清除
          </button>
        )}
      </div>
      {open && (
        <ModelPickerModal open onClose={() => setOpen(false)} gatewayInfo={gatewayInfo}
          value={value} onSelect={onChange} title={title} />
      )}
    </>
  )
}
