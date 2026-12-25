import WorkflowMiniPreview from './WorkflowMiniPreview'
import {
  WORKFLOW_SCENE_LABELS,
  getWorkflowCapabilities,
} from './workflowNovelBinding'
import './workflow.css'

const SCENE_KEYS = ['write', 'logic_check', 'state_update']

export default function WorkflowChapterWorkflowBar({
  workflow,
  label,
  onOpenPicker,
  compact = false,
  disabled = false,
}) {
  const caps = getWorkflowCapabilities(workflow)
  const name = label || workflow?.name || workflow?.id || '标准写作流'

  return (
    <div className={`wf-chapter-bar${compact ? ' wf-chapter-bar--compact' : ''}`}>
      {!compact && (
        <div className="wf-chapter-bar-preview" aria-hidden="true">
          <WorkflowMiniPreview workflow={workflow} width={72} height={40} />
        </div>
      )}
      <div className="wf-chapter-bar-body">
        <div className="wf-chapter-bar-title-row">
          <span className="wf-chapter-bar-kicker">当前工作流</span>
          <strong className="wf-chapter-bar-name">{name}</strong>
        </div>
        <p className="wf-chapter-bar-desc">
          正文生成、逻辑检验与状态更新共用本书绑定的工作流节点配置。
        </p>
        <div className="wf-chapter-bar-badges" aria-label="工作流能力">
          {SCENE_KEYS.map((key) => (
            <span
              key={key}
              className={`wf-chapter-bar-badge${caps[key] ? ' is-on' : ' is-off'}`}
              title={caps[key] ? `包含${WORKFLOW_SCENE_LABELS[key]}节点` : `未配置${WORKFLOW_SCENE_LABELS[key]}节点`}
            >
              {WORKFLOW_SCENE_LABELS[key]}
            </span>
          ))}
        </div>
      </div>
      <button
        type="button"
        className="wf-btn-raised wf-btn-raised--sm wf-chapter-bar-btn"
        onClick={onOpenPicker}
        disabled={disabled}
        title="更换本书工作流"
      >
        更换
      </button>
    </div>
  )
}
