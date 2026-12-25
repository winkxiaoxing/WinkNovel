import CustomGatewayFieldRow from './CustomGatewayFieldRow'

/** 添加自定义模型表单（接入配置区域） */
export default function CustomModelAddForm({
  baseUrlDraft = '',
  onBaseUrlChange,
  apiKeyDraft = '',
  onApiKeyChange,
  modelDraft = '',
  onModelChange,
  labelDraft = '',
  onLabelChange,
  thinkingEnabledDraft = false,
  onThinkingEnabledChange,
  addingModel = false,
  canAddModel = false,
  onAdd,
}) {
  const fieldsDisabled = addingModel

  return (
    <div className="custom-model-add-form">
      <fieldset className="custom-model-add-fieldset" disabled={fieldsDisabled} aria-disabled={fieldsDisabled}>
        <CustomGatewayFieldRow
          id="custom-model-add-url"
          label="API 地址"
          required
          hint="OpenAI 兼容接口，通常以 /v1 结尾。"
        >
          <input
            id="custom-model-add-url"
            className="config-input ai-config-custom-url-input"
            type="url"
            value={baseUrlDraft}
            placeholder="https://api.example.com/v1"
            autoComplete="off"
            spellCheck={false}
            disabled={fieldsDisabled}
            onChange={(e) => onBaseUrlChange?.(e.target.value)}
          />
        </CustomGatewayFieldRow>

        <CustomGatewayFieldRow
          id="custom-model-add-key"
          label="API Key"
          required
        >
          <input
            id="custom-model-add-key"
            className="config-input ai-config-custom-url-input"
            type="password"
            value={apiKeyDraft}
            placeholder="sk-..."
            autoComplete="off"
            spellCheck={false}
            disabled={fieldsDisabled}
            onChange={(e) => onApiKeyChange?.(e.target.value)}
          />
        </CustomGatewayFieldRow>

        <CustomGatewayFieldRow
          id="custom-model-add-name"
          label="模型名称"
          required
          hint="服务商 API 中的 model 参数字符串。"
        >
          <input
            id="custom-model-add-name"
            className="config-input ai-config-custom-url-input"
            type="text"
            value={modelDraft}
            placeholder="如 deepseek-chat"
            autoComplete="off"
            spellCheck={false}
            disabled={fieldsDisabled}
            onChange={(e) => onModelChange?.(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                if (canAddModel && !addingModel) onAdd?.()
              }
            }}
          />
        </CustomGatewayFieldRow>

        <CustomGatewayFieldRow
          id="custom-model-add-label"
          label="展示名称"
          hint="可选；用于列表与模型选择器显示。"
        >
          <input
            id="custom-model-add-label"
            className="config-input ai-config-custom-url-input"
            type="text"
            value={labelDraft}
            placeholder="默认同模型名称"
            autoComplete="off"
            spellCheck={false}
            disabled={fieldsDisabled}
            onChange={(e) => onLabelChange?.(e.target.value)}
          />
        </CustomGatewayFieldRow>

        <div className="custom-models-add-options">
          <label className="custom-gateway-models-think-toggle">
            <input
              type="checkbox"
              checked={thinkingEnabledDraft}
              disabled={fieldsDisabled}
              onChange={(e) => onThinkingEnabledChange?.(e.target.checked)}
            />
            <span>启用思考模式</span>
          </label>
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={!canAddModel || addingModel}
            onClick={onAdd}
          >
            {addingModel ? '添加中…' : '添加模型'}
          </button>
        </div>
      </fieldset>
    </div>
  )
}
