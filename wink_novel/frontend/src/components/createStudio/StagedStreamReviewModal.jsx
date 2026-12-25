import PlanDrawModal from '../workbench/PlanDrawModal'

/**
 * 分步工作流 · 单步 AI 完整输出审查面板
 */
export default function StagedStreamReviewModal({ open, step, onClose }) {
  if (!open || !step) return null

  return (
    <PlanDrawModal
      open={open}
      title={`${step.title || step.stageId} · AI 完整输出`}
      subtitle={step.fields?.length ? `已写入：${step.fields.join('、')}` : '本步生成记录'}
      onClose={onClose}
    >
      <div className="staged-stream-review">
        {step.message && (
          <section className="staged-stream-review-block">
            <h4>结果摘要</h4>
            <p className="staged-stream-review-summary">{step.message}</p>
          </section>
        )}
        {step.thinking && (
          <section className="staged-stream-review-block">
            <h4>思考过程</h4>
            <pre className="staged-stream-review-pre">{step.thinking}</pre>
          </section>
        )}
        {step.delta && (
          <section className="staged-stream-review-block">
            <h4>模型原始输出</h4>
            <pre className="staged-stream-review-pre">{step.delta}</pre>
          </section>
        )}
        {!step.thinking && !step.delta && !step.message && (
          <p className="staged-stream-review-empty">本步暂无存档输出</p>
        )}
      </div>
    </PlanDrawModal>
  )
}
