export default function WorkflowSourceBadge({ kind = 'mine' }) {
  if (kind === 'official') {
    return (
      <span className="wf-source-badge wf-source-badge--official" title="官方提供">
        <span className="wf-source-badge-dot" aria-hidden />
        官方
      </span>
    )
  }
  return (
    <span className="wf-source-badge wf-source-badge--mine" title="我的创作">
      <span className="wf-source-badge-dot" aria-hidden />
      我的
    </span>
  )
}
