import CustomModelList from './CustomModelList'

/** 已添加自定义模型列表（AI 配置第三区块） */
export default function CustomModelsPanel({
  list = {},
  onMessage,
}) {
  return (
    <section className="ai-config-block ai-config-block--custom-models">
      <div className="ai-config-block-head">
        <div className="ai-config-block-head-main">
          <div>
            <h3 className="ai-config-block-title">已添加模型</h3>
            <p className="ai-config-block-desc">
              点击「测试」发送一条简短消息，验证模型能否响应。
            </p>
          </div>
        </div>
      </div>

      <CustomModelList
        models={list.models}
        loading={list.loading}
        removingId={list.removingId}
        savingId={list.savingId}
        testingId={list.testingId}
        testResults={list.testResults}
        onRemove={list.onRemove}
        onUpdate={list.onUpdate}
        onTest={list.onTest}
        onMessage={onMessage}
      />
    </section>
  )
}
