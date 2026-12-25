import { useCallback, useEffect, useMemo, useState } from 'react'
import OutlineDraftViewer from '../OutlineDraftViewer'
import { normalizeNovelOutline } from './novelCreateUtils'
import OutlineSectionAiModal from './OutlineSectionAiModal'
import { OUTLINE_BLOCKS } from './outlineBlockRegistry'
import { createOutlineDraftSession, mergeOutlineDraftPatch } from '../../api'

/**
 * 统一大纲预览：OutlineDraftViewer + 各块「AI 填写 ✦」
 */
export default function OutlinePreviewWithAi({
  outline,
  onOutlineChange,
  onDraftIdChange,
  onEnsureDraft,
  draftId: externalDraftId = '',
  novelName = '',
  pipelineContext = '',
  contextSummary = '',
  referenceMaterials = [],
  showHead = false,
  headTitle = '大纲预览',
  headHint = '可直接双击编辑字段；AI 填写按 5 大块维护（与导入分步解析一致）',
  className = '',
  bodyClassName = '',
  disabled = false,
}) {
  const [draftId, setDraftId] = useState(externalDraftId)
  const [modalBlock, setModalBlock] = useState(null)
  const normalizedOutline = useMemo(
    () => normalizeNovelOutline(outline, { novelName }),
    [outline, novelName],
  )

  useEffect(() => {
    if (externalDraftId) setDraftId(externalDraftId)
  }, [externalDraftId])

  const ensureDraft = useCallback(async () => {
    let id = String(draftId || externalDraftId || '').trim()
    if (id) return id
    if (typeof onEnsureDraft === 'function') {
      id = String(await onEnsureDraft() || '').trim()
      if (id) {
        setDraftId(id)
        onDraftIdChange?.(id)
        return id
      }
    }
    const res = await createOutlineDraftSession()
    id = String(res?.data?.draft_id || '').trim()
    if (!id) throw new Error('新建草案会话失败')
    setDraftId(id)
    onDraftIdChange?.(id)
    if (outline && onOutlineChange) {
      try {
        await mergeOutlineDraftPatch(id, { patch: outline, source: 'preview_with_ai', message: 'init' })
      } catch { /* ignore */ }
    }
    return id
  }, [draftId, externalDraftId, outline, onOutlineChange, onDraftIdChange, onEnsureDraft])

  const openSectionModal = useCallback(async (sectionKey) => {
    await ensureDraft()
    setModalBlock(sectionKey)
  }, [ensureDraft])

  const blockActions = useMemo(() => {
    const actions = {}
    OUTLINE_BLOCKS.forEach((block) => {
      actions[block.id] = (
        <button
          type="button"
          className="outline-sec-ai-btn"
          disabled={disabled}
          onClick={() => openSectionModal(block.id)}
          title={`AI 维护整块：${block.label}`}
        >
          {block.label} · AI 填写 ✦
        </button>
      )
    })
    return actions
  }, [disabled, openSectionModal])

  return (
    <div className={`outline-preview-with-ai ${className}`.trim()}>
      {showHead && (
        <div className="outline-preview-with-ai-head">
          <h3>{headTitle}</h3>
          {headHint ? <p className="outline-hint">{headHint}</p> : null}
        </div>
      )}
      <div className={`outline-preview-with-ai-body ${bodyClassName}`.trim()}>
        <OutlineDraftViewer
          outline={normalizedOutline}
          onOutlineChange={disabled ? undefined : onOutlineChange}
          blockActions={blockActions}
          previewMode={novelName ? 'novel' : 'draft'}
        />
      </div>
      <OutlineSectionAiModal
        open={Boolean(modalBlock)}
        sectionKey={modalBlock || 'basic'}
        draftId={draftId || externalDraftId}
        outline={outline}
        onOutlineChange={disabled ? undefined : onOutlineChange}
        onClose={() => setModalBlock(null)}
        novelName={novelName}
        pipelineContext={pipelineContext}
        contextSummary={contextSummary}
        referenceMaterials={referenceMaterials}
      />
    </div>
  )
}
