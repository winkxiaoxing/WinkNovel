import { useState } from 'react'
import PlanDrawModal from '../workbench/PlanDrawModal'
import { OutlineSectionPreviewFromOutline } from './OutlineSectionStructuredPreview'

export function PreviewExpandButton({ onClick, disabled, label = '放大查看' }) {
  return (
    <button
      type="button"
      className="outline-sec-preview__expand-btn"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
    >
      🔍
    </button>
  )
}

export function OutlineSectionPreviewExpandModal({
  open,
  onClose,
  title = '预览详情',
  outline,
  sectionKey,
}) {
  if (!open || !outline) return null

  return (
    <PlanDrawModal
      open
      title={title}
      onClose={onClose}
    >
      <div className="outline-sec-preview-expand">
        <OutlineSectionPreviewFromOutline
          outline={outline}
          sectionKey={sectionKey}
          title=""
          tag=""
        />
      </div>
    </PlanDrawModal>
  )
}

/** 带右上角放大按钮的预览区（内联 + 可选大面板） */
export function ExpandableSectionPreview({
  outline,
  sectionKey,
  title,
  tag,
  expandTitle,
  bodyClassName = '',
}) {
  const [expanded, setExpanded] = useState(false)
  const canExpand = Boolean(outline)

  return (
    <>
      <div className={`outline-sec-preview-wrap${bodyClassName ? ` ${bodyClassName}` : ''}`}>
        {(title || tag || canExpand) && (
          <div className="outline-sec-preview-wrap__head">
            <div className="outline-sec-preview-wrap__head-text">
              {title ? <strong>{title}</strong> : <span />}
              {tag ? <span className="outline-sec-preview__tag">{tag}</span> : null}
            </div>
            {canExpand ? (
              <PreviewExpandButton onClick={() => setExpanded(true)} />
            ) : null}
          </div>
        )}
        <OutlineSectionPreviewFromOutline
          outline={outline}
          sectionKey={sectionKey}
          title=""
          tag=""
        />
      </div>
      <OutlineSectionPreviewExpandModal
        open={expanded}
        onClose={() => setExpanded(false)}
        title={expandTitle || title || '预览详情'}
        outline={outline}
        sectionKey={sectionKey}
      />
    </>
  )
}
