import { useState } from 'react'

export const INSPECTOR_SECTION_META = {
  basic: { icon: '✎', title: '基本信息' },
  model: { icon: '⚙', title: '模型配置' },
  prompt: { icon: '💬', title: '提示词配置' },
  context: { icon: '↔', title: '输入配置' },
  'snippet-basic': { icon: '✎', title: '基本信息' },
  'snippet-flow': { icon: '◫', title: '包含的流程' },
}

export default function WorkflowInspectorSection({
  sectionId,
  title,
  icon,
  children,
  defaultOpen = true,
  badge,
  summary,
  empty = false,
}) {
  const [open, setOpen] = useState(defaultOpen)
  const meta = INSPECTOR_SECTION_META[sectionId] || {}
  const headTitle = title || meta.title
  const headIcon = icon || meta.icon

  if (empty) return null

  return (
    <div className={`wf-inspector-section wf-inspector-section--${sectionId} ${open ? 'is-open' : 'is-collapsed'}`}>
      <button
        type="button"
        className="wf-inspector-section-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="wf-inspector-section-icon" aria-hidden>{headIcon}</span>
        <span className="wf-inspector-section-title-wrap">
          <span className="wf-inspector-section-title">
            {headTitle}
            {badge != null && <em className="wf-inspector-section-badge">{badge}</em>}
          </span>
          {!open && summary && (
            <span className="wf-inspector-section-summary">{summary}</span>
          )}
        </span>
        <span className="wf-inspector-section-chevron" aria-hidden />
      </button>
      {open && <div className="wf-inspector-section-body">{children}</div>}
    </div>
  )
}
