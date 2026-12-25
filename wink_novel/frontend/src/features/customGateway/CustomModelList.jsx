import { useState } from 'react'
import CustomModelEditModal from './CustomModelEditModal'

function normalizeTestResult(result) {
  if (!result) return null
  if (typeof result === 'string') {
    return {
      display: result,
      full: result,
      isError: result.startsWith('✗'),
    }
  }
  return result
}

/** 已添加的自定义模型列表 */
export default function CustomModelList({
  models = [],
  loading = false,
  removingId = '',
  savingId = '',
  testingId = '',
  testResults = {},
  onRemove,
  onUpdate,
  onTest,
  onMessage,
}) {
  const [editingRow, setEditingRow] = useState(null)

  const handleSaveEdit = async (payload) => {
    if (!editingRow?.id) return
    try {
      await onUpdate?.(editingRow.id, payload)
      setEditingRow(null)
    } catch {
      /* 错误消息由 onUpdate 处理 */
    }
  }

  const handleRemove = async (optionId) => {
    try {
      await onRemove?.(optionId)
    } catch {
      /* 错误消息由 onRemove 处理 */
    }
  }

  return (
    <>
      <div className="ai-config-custom-url-row ai-config-custom-url-row--models">
        <div className="custom-gateway-models-list-head">
          <span className="ai-config-custom-url-label">已添加模型</span>
          {models.length ? (
            <span className="custom-gateway-models-count">{models.length} 个</span>
          ) : null}
        </div>
        {loading ? (
          <p className="ai-config-custom-url-hint">加载中…</p>
        ) : models.length ? (
          <ul className="custom-gateway-models-list">
            {models.map((row) => {
              const testResult = normalizeTestResult(testResults[row.id])
              return (
                <li key={row.id} className="custom-gateway-models-item">
                  <div className="custom-gateway-models-item-body">
                    <div className="custom-gateway-models-item-main">
                      <div className="custom-gateway-models-item-title-row">
                        <span className="custom-gateway-models-item-label">{row.label || row.model}</span>
                        {row.thinking_enabled ? (
                          <span className="custom-gateway-models-badge">思考</span>
                        ) : null}
                      </div>
                      <span className="custom-gateway-models-item-model">{row.model}</span>
                      <span className="custom-gateway-models-item-channel">{row.base_url || '—'}</span>
                    </div>
                    <div className="custom-gateway-models-item-actions">
                      <button
                        type="button"
                        className="btn-ghost btn-sm ai-config-key-test"
                        disabled={!!removingId || !!savingId || !!testingId || !!editingRow}
                        onClick={() => onTest?.(row.id)}
                      >
                        {testingId === row.id ? '测试中…' : '测试'}
                      </button>
                      <button
                        type="button"
                        className="btn-ghost btn-sm"
                        disabled={!!removingId || !!savingId || !!testingId || !!editingRow}
                        onClick={() => setEditingRow(row)}
                      >
                        修改
                      </button>
                      <button
                        type="button"
                        className="btn-ghost btn-sm custom-gateway-models-remove"
                        disabled={!!removingId || !!savingId || !!testingId || !!editingRow}
                        onClick={() => handleRemove(row.id)}
                      >
                        {removingId === row.id ? '删除中…' : '删除'}
                      </button>
                    </div>
                  </div>
                  {testResult?.display ? (
                    <div
                      className={`custom-gateway-models-item-test-msg${testResult.isError ? ' is-error' : ''}`}
                      title={testResult.full !== testResult.display ? testResult.full : undefined}
                    >
                      {testResult.display}
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="ai-config-custom-url-hint">暂无模型。填写上方表单后点击「添加模型」。</p>
        )}
      </div>

      <CustomModelEditModal
        open={!!editingRow}
        row={editingRow}
        saving={!!savingId && savingId === editingRow?.id}
        onClose={() => setEditingRow(null)}
        onSave={handleSaveEdit}
        onMessage={onMessage}
      />
    </>
  )
}
