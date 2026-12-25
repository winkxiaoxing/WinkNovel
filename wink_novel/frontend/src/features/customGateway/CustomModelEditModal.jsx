import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import CustomGatewayFieldRow from './CustomGatewayFieldRow'

const EMPTY_EDIT_DRAFT = {
  model: '',
  label: '',
  base_url: '',
  api_key: '',
  thinking_enabled: false,
}

const KEY_MASK_PLACEHOLDER = '••••••••••••'

function rowHasSavedKey(row) {
  return !!(row?.has_own_api_key || row?.api_key_hint)
}

/** 修改自定义模型弹窗 */
export default function CustomModelEditModal({
  open = false,
  row = null,
  saving = false,
  onClose,
  onSave,
  onMessage,
}) {
  const [editDraft, setEditDraft] = useState(EMPTY_EDIT_DRAFT)
  const [editKeyDirty, setEditKeyDirty] = useState(false)
  const [showEditKeyPlain, setShowEditKeyPlain] = useState(false)

  useEffect(() => {
    if (!open || !row) return undefined

    setEditDraft({
      model: row.model || '',
      label: row.label || row.model || '',
      base_url: row.base_url || '',
      api_key: '',
      thinking_enabled: !!row.thinking_enabled,
    })
    setEditKeyDirty(false)
    setShowEditKeyPlain(false)
  }, [open, row])

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !saving) onClose?.()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, saving, onClose])

  if (!open || !row) return null

  const editingHasSavedKey = rowHasSavedKey(row)
  const editKeyInputValue = editDraft.api_key
  const editKeyPlaceholder = editingHasSavedKey ? KEY_MASK_PLACEHOLDER : 'sk-...'
  const canRevealEditKey = Boolean(editDraft.api_key.trim())

  const handleSave = async () => {
    const model = String(editDraft.model || '').trim()
    const label = String(editDraft.label || '').trim()
    const base_url = String(editDraft.base_url || '').trim()
    const api_key = editKeyDirty ? String(editDraft.api_key || '').trim() : ''
    if (!model || !base_url) {
      onMessage?.('✗ 请填写模型名称与 API 地址')
      return
    }
    if (!api_key && !rowHasSavedKey(row)) {
      onMessage?.('✗ 请填写 API Key')
      return
    }
    try {
      await onSave?.({
        model,
        label: label || model,
        base_url,
        api_key,
        thinking_enabled: !!editDraft.thinking_enabled,
      })
    } catch {
      /* 错误消息由 onSave 处理 */
    }
  }

  const title = row.label || row.model || '修改模型'

  return createPortal(
    <div
      className="refine-modal-backdrop custom-model-edit-modal-backdrop"
      role="presentation"
      onClick={() => {
        if (!saving) onClose?.()
      }}
    >
      <div
        className="refine-modal custom-model-edit-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="custom-model-edit-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="refine-modal-head">
          <h3 className="refine-modal-title" id="custom-model-edit-title">
            修改模型 · {title}
          </h3>
          <button
            type="button"
            className="refine-modal-close"
            aria-label="关闭"
            disabled={saving}
            onClick={() => onClose?.()}
          >
            ×
          </button>
        </div>

        <div className="refine-modal-body custom-model-edit-modal-body">
          <CustomGatewayFieldRow
            id="custom-model-edit-url"
            label="API 地址"
            required
          >
            <input
              id="custom-model-edit-url"
              className="config-input ai-config-custom-url-input"
              type="url"
              value={editDraft.base_url}
              placeholder="https://api.example.com/v1"
              autoComplete="off"
              spellCheck={false}
              disabled={saving}
              onChange={(e) => setEditDraft((prev) => ({ ...prev, base_url: e.target.value }))}
            />
          </CustomGatewayFieldRow>

          <CustomGatewayFieldRow
            id="custom-model-edit-key"
            label="API Key"
            required
          >
            <div className="custom-gateway-models-edit-key-wrap">
              <input
                id="custom-model-edit-key"
                className="config-input ai-config-custom-url-input custom-gateway-models-edit-key-input"
                type={showEditKeyPlain ? 'text' : 'password'}
                value={editKeyInputValue}
                placeholder={editKeyPlaceholder}
                autoComplete="off"
                spellCheck={false}
                disabled={saving}
                onChange={(e) => {
                  setEditKeyDirty(true)
                  setEditDraft((prev) => ({ ...prev, api_key: e.target.value }))
                }}
                onBlur={() => {
                  if (editKeyDirty && !String(editDraft.api_key || '').trim()) {
                    setEditKeyDirty(false)
                    setShowEditKeyPlain(false)
                  }
                }}
              />
              {canRevealEditKey ? (
                <button
                  type="button"
                  className="btn-ghost btn-sm custom-gateway-models-edit-key-reveal"
                  disabled={saving}
                  onClick={() => setShowEditKeyPlain((prev) => !prev)}
                >
                  {showEditKeyPlain ? '隐藏' : '显示'}
                </button>
              ) : null}
            </div>
          </CustomGatewayFieldRow>

          <CustomGatewayFieldRow
            id="custom-model-edit-model"
            label="模型名称"
            required
            hint="服务商 API 中的 model 参数字符串。"
          >
            <input
              id="custom-model-edit-model"
              className="config-input ai-config-custom-url-input"
              type="text"
              value={editDraft.model}
              placeholder="如 deepseek-chat"
              autoComplete="off"
              spellCheck={false}
              disabled={saving}
              onChange={(e) => setEditDraft((prev) => ({ ...prev, model: e.target.value }))}
            />
          </CustomGatewayFieldRow>

          <CustomGatewayFieldRow
            id="custom-model-edit-label"
            label="显示名称"
            hint="用于列表与模型选择器展示；留空则同模型名称。"
          >
            <input
              id="custom-model-edit-label"
              className="config-input ai-config-custom-url-input"
              type="text"
              value={editDraft.label}
              placeholder="默认同模型名称"
              autoComplete="off"
              spellCheck={false}
              disabled={saving}
              onChange={(e) => setEditDraft((prev) => ({ ...prev, label: e.target.value }))}
            />
          </CustomGatewayFieldRow>

          <label className="custom-gateway-models-think-toggle">
            <input
              type="checkbox"
              checked={!!editDraft.thinking_enabled}
              disabled={saving}
              onChange={(e) => setEditDraft((prev) => ({ ...prev, thinking_enabled: e.target.checked }))}
            />
            <span>启用思考模式</span>
          </label>
        </div>

        <div className="refine-modal-footer custom-model-edit-modal-footer">
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={saving}
            onClick={() => onClose?.()}
          >
            取消
          </button>
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={saving}
            onClick={handleSave}
          >
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
