import { useCallback, useEffect, useState } from 'react'
import { formatApiErrorMessage, getGatewayInfo, getGlobalAgentModels, updateGlobalAgentModels } from '../api'
import { ModelPickerField } from './ModelPickerModal'
import CustomModelAddForm from '../features/customGateway/CustomModelAddForm'
import CustomModelsPanel from '../features/customGateway/CustomModelsPanel'
import { useCustomModelsManager } from '../features/customGateway/useCustomModelsManager'
import { notifyLlmConfigChanged } from '../llmConfigEvents'

export default function AiConfig({ onBack, setupRequired = false, onModelsChange }) {
  const [gatewayInfo, setGatewayInfo] = useState(null)
  const [modelId, setModelId] = useState('')
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)

  const applyCatalog = useCallback((catalog) => {
    setGatewayInfo(catalog)
    setModelId((id) => catalog.options?.some((model) => model.id === id) ? id : '')
    notifyLlmConfigChanged({ reason: 'custom-models', source: 'ai-config', gatewayInfo: catalog })
    onModelsChange?.(Boolean(catalog.options?.length))
  }, [onModelsChange])

  const { addForm, list } = useCustomModelsManager({
    onGatewayInfoUpdate: applyCatalog,
    onMessage: setMessage,
  })

  useEffect(() => {
    let active = true
    Promise.all([getGatewayInfo(), getGlobalAgentModels()])
      .then(([catalog, bindings]) => {
        if (!active) return
        setGatewayInfo(catalog.data)
        const saved = bindings.data?.agent_models || {}
        const id = saved['*'] || Object.values(saved)[0] || ''
        setModelId(catalog.data?.options?.some((model) => model.id === id) ? id : '')
      })
      .catch((error) => {
        if (active) setMessage('✗ 加载配置失败：' + formatApiErrorMessage(error, '请稍后重试'))
      })
    return () => { active = false }
  }, [])

  async function saveGlobalModel() {
    setSaving(true)
    try {
      const bindings = modelId ? { '*': modelId } : {}
      const { data } = await updateGlobalAgentModels(bindings)
      setMessage('✓ 已保存全局配置')
      notifyLlmConfigChanged({
        reason: 'global-agent-models',
        source: 'ai-config',
        agentModels: data?.agent_models || bindings,
      })
    } catch (error) {
      setMessage('✗ 保存失败：' + formatApiErrorMessage(error, '请稍后重试'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="ai-config-view">
      <header className="ai-config-header">
        <div>
          <h2>AI 配置</h2>
          <p className="ai-config-sub">使用你自己的 OpenAI 兼容接口、API Key 和模型。</p>
        </div>
        <div className="ai-config-actions">
          {message && <span role="status" className={`config-msg${message.startsWith('✗') ? ' error' : ''}`}>{message}</span>}
          <button className="btn-ghost" type="button" onClick={onBack}>← 返回</button>
        </div>
      </header>

      {setupRequired && (
        <p className="ai-config-setup-banner">添加一个模型后，在下方将它设为全局 Agent 模型。</p>
      )}

      <div className="ai-config-main ai-config-main--stack">
        <section className="ai-config-block">
          <div className="ai-config-block-head">
            <h3 className="ai-config-block-title">添加自定义模型</h3>
          </div>
          <CustomModelAddForm
            baseUrlDraft={addForm.baseUrlDraft}
            onBaseUrlChange={addForm.setBaseUrlDraft}
            apiKeyDraft={addForm.apiKeyDraft}
            onApiKeyChange={addForm.setApiKeyDraft}
            modelDraft={addForm.modelDraft}
            onModelChange={addForm.setModelDraft}
            labelDraft={addForm.labelDraft}
            onLabelChange={addForm.setLabelDraft}
            thinkingEnabledDraft={addForm.thinkingEnabledDraft}
            onThinkingEnabledChange={addForm.setThinkingEnabledDraft}
            addingModel={addForm.addingModel}
            canAddModel={addForm.canAddModel}
            onAdd={addForm.onAdd}
          />
        </section>

        <CustomModelsPanel list={list} onMessage={setMessage} />

        <section className="ai-config-block ai-config-block--agents">
          <div className="ai-config-block-head ai-config-block-head--split">
            <div>
              <h3 className="ai-config-block-title">全局 Agent 配置</h3>
              <p className="ai-config-block-desc">为写作、规划、续写和润色设置默认模型。</p>
            </div>
            <button className="btn-primary" type="button" onClick={saveGlobalModel} disabled={saving || !gatewayInfo}>
              {saving ? '保存中…' : '保存配置'}
            </button>
          </div>
          <ModelPickerField
            id="global-agent-model"
            value={modelId}
            onChange={setModelId}
            gatewayInfo={gatewayInfo}
            title="选择全局 Agent 模型"
          />
        </section>
      </div>
    </div>
  )
}
