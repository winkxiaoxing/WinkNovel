import { useCallback, useEffect, useState } from 'react'
import {
  addCustomModel,
  formatApiErrorMessage,
  getCustomModels,
  removeCustomModel,
  testCustomModel,
  updateCustomModel,
} from '../../api'

function truncateTestDisplay(text, maxLen = 48) {
  const raw = String(text || '').trim()
  if (!raw) return ''
  if (raw.length <= maxLen) return raw
  return `${raw.slice(0, maxLen - 1)}…`
}

function buildTestResult(prefix, detail, isError = false) {
  const body = String(detail || '').trim()
  const full = `${prefix}${body}`
  return {
    display: truncateTestDisplay(full),
    full,
    isError,
  }
}

export function useCustomModelsManager({
  onGatewayInfoUpdate,
  onMessage,
}) {
  const [baseUrlDraft, setBaseUrlDraft] = useState('')
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [modelDraft, setModelDraft] = useState('')
  const [labelDraft, setLabelDraft] = useState('')
  const [thinkingEnabledDraft, setThinkingEnabledDraft] = useState(false)
  const [addingModel, setAddingModel] = useState(false)
  const [customModels, setCustomModels] = useState([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [removingId, setRemovingId] = useState('')
  const [savingId, setSavingId] = useState('')
  const [testingId, setTestingId] = useState('')
  const [testResults, setTestResults] = useState({})

  const loadCustomModels = useCallback(async () => {
    setModelsLoading(true)
    try {
      const res = await getCustomModels()
      const rows = Array.isArray(res?.data?.models) ? res.data.models : []
      setCustomModels(rows)
    } catch (e) {
      onMessage?.('✗ 加载模型列表失败：' + formatApiErrorMessage(e, '未知错误'))
    } finally {
      setModelsLoading(false)
    }
  }, [onMessage])

  useEffect(() => {
    loadCustomModels()
  }, [loadCustomModels])

  const canAddModel = Boolean(
    String(baseUrlDraft || '').trim()
    && String(apiKeyDraft || '').trim()
    && String(modelDraft || '').trim(),
  )

  const resetAddDrafts = () => {
    setBaseUrlDraft('')
    setApiKeyDraft('')
    setModelDraft('')
    setLabelDraft('')
    setThinkingEnabledDraft(false)
  }

  const handleAddModel = async () => {
    const base_url = String(baseUrlDraft || '').trim()
    const api_key = String(apiKeyDraft || '').trim()
    const model = String(modelDraft || '').trim()
    const label = String(labelDraft || '').trim() || model
    if (!base_url || !api_key || !model) {
      onMessage?.('✗ 请填写 API 地址、Key 与模型名称')
      return
    }
    setAddingModel(true)
    try {
      const res = await addCustomModel({
        model,
        label,
        base_url,
        api_key,
        thinking_enabled: thinkingEnabledDraft,
      })
      if (res?.data?.gateway_info) onGatewayInfoUpdate?.(res.data.gateway_info)
      resetAddDrafts()
      onMessage?.('✓ 模型已添加')
      await loadCustomModels()
    } catch (e) {
      onMessage?.('✗ 添加失败：' + formatApiErrorMessage(e, '未知错误'))
    } finally {
      setAddingModel(false)
    }
  }

  const handleRemoveModel = async (optionId) => {
    const oid = String(optionId || '').trim()
    if (!oid) return
    setRemovingId(oid)
    try {
      const res = await removeCustomModel(oid)
      if (res?.data?.gateway_info) onGatewayInfoUpdate?.(res.data.gateway_info)
      setTestResults((prev) => {
        const next = { ...prev }
        delete next[oid]
        return next
      })
      onMessage?.('✓ 已删除模型')
      await loadCustomModels()
    } catch (e) {
      onMessage?.('✗ 删除失败：' + formatApiErrorMessage(e, '未知错误'))
      throw e
    } finally {
      setRemovingId('')
    }
  }

  const handleUpdateModel = async (optionId, payload) => {
    const oid = String(optionId || '').trim()
    if (!oid) return
    setSavingId(oid)
    try {
      const res = await updateCustomModel(oid, payload)
      if (res?.data?.gateway_info) onGatewayInfoUpdate?.(res.data.gateway_info)
      onMessage?.('✓ 模型已更新')
      await loadCustomModels()
    } catch (e) {
      onMessage?.('✗ 修改失败：' + formatApiErrorMessage(e, '未知错误'))
      throw e
    } finally {
      setSavingId('')
    }
  }

  const handleTestModel = async (optionId) => {
    const oid = String(optionId || '').trim()
    if (!oid) return
    setTestingId(oid)
    setTestResults((prev) => ({ ...prev, [oid]: null }))
    try {
      const res = await testCustomModel(oid)
      const detail = String(res?.data?.detail || res?.data?.message || '测试成功').trim()
      setTestResults((prev) => ({ ...prev, [oid]: buildTestResult('✓ ', detail, false) }))
    } catch (e) {
      const detail = formatApiErrorMessage(e, '测试失败')
      setTestResults((prev) => ({ ...prev, [oid]: buildTestResult('✗ ', detail, true) }))
    } finally {
      setTestingId('')
    }
  }

  return {
    addForm: {
      baseUrlDraft,
      setBaseUrlDraft,
      apiKeyDraft,
      setApiKeyDraft,
      modelDraft,
      setModelDraft,
      labelDraft,
      setLabelDraft,
      thinkingEnabledDraft,
      setThinkingEnabledDraft,
      addingModel,
      canAddModel,
      onAdd: handleAddModel,
    },
    list: {
      models: customModels,
      loading: modelsLoading,
      removingId,
      savingId,
      testingId,
      testResults,
      onRemove: handleRemoveModel,
      onUpdate: handleUpdateModel,
      onTest: handleTestModel,
    },
  }
}
