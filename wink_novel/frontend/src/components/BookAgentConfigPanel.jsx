import { useCallback, useEffect, useMemo, useState } from 'react'
import { formatApiErrorMessage, getGatewayInfo, getGlobalAgentModels } from '../api'
import { buildCatalogMaps } from '../catalogUtils'
import { subscribeLlmConfigChanged } from '../llmConfigEvents'

const GLOBAL_AGENT_KEYS = [
  '*',
  'global_agent',
  'WriterAgent',
  'OutlineAgent',
  'RefineAgent',
  'outline_draft_brainstorm',
  'outline_draft_deconstruct',
  'BlockOutlineAgent',
  'VolumeOutlineAgent',
  'LogicCheckAgent',
  'StateUpdateAgent',
]

function resolveGlobalAgentModelId(agentModels = {}) {
  return GLOBAL_AGENT_KEYS
    .map((key) => String(agentModels?.[key] || '').trim())
    .find(Boolean) || ''
}

export default function BookAgentConfigPanel({
  novelName,
  onStatusChange,
  title = 'AI 配置',
  description,
}) {
  const [modelId, setModelId] = useState('')
  const [gatewayInfo, setGatewayInfo] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [globalRes, gatewayRes] = await Promise.all([
        getGlobalAgentModels(),
        getGatewayInfo(),
      ])
      setModelId(resolveGlobalAgentModelId(globalRes?.data?.agent_models || {}))
      setGatewayInfo(gatewayRes?.data || {})
    } catch (e) {
      setError(formatApiErrorMessage(e, '加载失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => subscribeLlmConfigChanged((detail) => {
    // 目录同步：只更新模型目录展示，不必重拉全局 Agent
    if (detail?.reason === 'catalog-sync') {
      if (detail?.gatewayInfo) setGatewayInfo(detail.gatewayInfo)
      return
    }
    load()
  }), [load])

  const catalogMaps = useMemo(() => buildCatalogMaps(gatewayInfo || {}), [gatewayInfo])
  const modelValid = Boolean(modelId && catalogMaps.byId?.[modelId])
  const modelLabel = useMemo(() => {
    if (!modelId) return '未配置'
    const opt = catalogMaps.byId?.[modelId]
    return opt ? [opt._groupLabel, opt.label || opt.model || opt.id].filter(Boolean).join(' · ') : modelId
  }, [catalogMaps, modelId])

  useEffect(() => {
    onStatusChange?.({
      complete: modelValid,
      valid: modelValid ? 1 : 0,
      total: 1,
      missing: modelId ? [] : [{ key: '*', label: '全局 Agent' }],
      invalid: modelId && !modelValid ? [{ key: '*', label: '全局 Agent', modelId }] : [],
    })
  }, [modelId, modelValid, onStatusChange])

  return (
    <div className="agent-config-view agent-config-view--readonly">
      <div className="agent-config-view-head">
        <div className="agent-config-view-head-text">
          <h2 className="agent-config-view-title">{title}</h2>
          <p className="agent-config-view-desc">
            {description || `《${novelName || '当前书籍'}》与所有书籍共用顶部「AI 配置」中的全局 Agent（generation_config.json）；此处仅展示当前使用的模型。`}
          </p>
        </div>
        <div className="agent-config-view-actions">
          <span className={`agent-config-view-status${modelValid ? ' is-ok' : ' is-warn'}`}>
            {modelValid ? '全局已配置' : modelId ? '配置已失效' : '全局未配置'}
          </span>
        </div>
      </div>

      {error && <p className="continue-panel-error">{error}</p>}
      {loading ? (
        <p className="empty-hint">加载全局 Agent 配置…</p>
      ) : (
        <div className="agent-config-view-body">
          <section className="agent-config-section-card">
            <header className="agent-config-section-head">
              <h3>当前使用的全局模型</h3>
              <p>读写均来自全局配置；如需修改，请前往顶部「AI 配置」。一处修改后，所有书籍同步生效。</p>
            </header>
            <div className="agent-config-grid">
              <div className={`agent-config-row${modelValid ? '' : ' is-warn'}`}>
                <span className="agent-config-row-label">全局 Agent</span>
                <div className="agent-config-select agent-config-readonly-value">{modelLabel}</div>
                <span className="agent-config-row-hint">
                  {modelId && !modelValid
                    ? '该模型已不在当前模型目录中，请前往顶部「AI 配置」重新选择。'
                    : '写作、规划、续写、润色、工作流节点均使用此模型。'}
                </span>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
