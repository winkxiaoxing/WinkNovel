import OutlinePreviewWithAi from './OutlinePreviewWithAi'
import NovelCreateAction from './NovelCreateAction'
import { useAppNotice } from '../common/useAppNotice'

/**
 * 可编辑大纲预览 + 5 大块 AI 填写（模板确认 / 导入预览）
 */
export default function OutlineEditablePreview({
  outline,
  onOutlineChange,
  onSuccess,
  onRegenerate,
  busy = false,
  error = '',
  showRegenerate = true,
  answers = {},
  draftId: externalDraftId = '',
  pipelineContext = '',
  contextSummary = '',
  referenceMaterials = [],
  onProgressChange,
}) {
  useAppNotice(error, {
    id: 'outline-editable-preview-error',
    title: '大纲操作未完成',
  })
  return (
    <div className="outline-editable-preview">
      <div className="outline-editable-preview-head">
        <div className="studio-preview-head-row">
          <div className="studio-preview-head-main">
            <h2>大纲预览</h2>
            <p className="outline-hint">可直接双击编辑书名与字段，或使用各块右上角「AI 填写 ✦」维护整块内容</p>
          </div>
          <div className="studio-preview-head-actions">
            {showRegenerate && onRegenerate ? (
              <button type="button" className="btn-ghost" onClick={onRegenerate} disabled={busy}>
                重新生成全部
              </button>
            ) : null}
            {onSuccess ? (
              <NovelCreateAction
                outline={outline}
                answers={answers}
                busy={busy}
                onSuccess={onSuccess}
                onProgressChange={onProgressChange}
              />
            ) : null}
          </div>
        </div>
      </div>
      <OutlinePreviewWithAi
        outline={outline}
        onOutlineChange={onOutlineChange}
        draftId={externalDraftId}
        pipelineContext={pipelineContext}
        contextSummary={contextSummary}
        referenceMaterials={referenceMaterials}
      />
    </div>
  )
}
