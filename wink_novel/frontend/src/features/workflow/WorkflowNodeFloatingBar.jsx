import { NodeToolbar, Position } from '@xyflow/react'

/** 单选节点时展示的高价值快捷操作（非重复键盘已有能力） */
const SINGLE_NODE_ACTIONS = [
  { id: 'open-inspector', label: '配置', title: '打开 Agent 配置面板' },
  { id: 'focus-node', label: '聚焦', title: '缩放并居中到此节点' },
  { id: 'select-connected', payload: 'downstream', label: '下游', title: '选中下游相连节点' },
  { id: 'select-connected', payload: 'upstream', label: '上游', title: '选中上游相连节点' },
  { id: 'duplicate', label: '复制', title: '原位复制 (Ctrl+D)' },
  { id: 'delete-selection', label: '删除', title: '删除节点 (Del)', danger: true },
]

export default function WorkflowNodeFloatingBar({
  nodeId,
  visible = true,
  readOnly = false,
  onAction,
}) {
  if (!nodeId || readOnly || !visible) return null

  return (
    <NodeToolbar
      nodeId={nodeId}
      isVisible
      position={Position.Top}
      align="center"
      offset={14}
      className="wf-node-floating-bar-wrap"
    >
      <div className="wf-node-floating-bar" role="toolbar" aria-label="节点快捷操作">
        {SINGLE_NODE_ACTIONS.map((action) => (
          <button
            key={`${action.id}-${action.payload || ''}`}
            type="button"
            className={`wf-node-floating-bar-btn${action.danger ? ' is-danger' : ''}`}
            title={action.title}
            onClick={() => onAction?.(action.id, action.payload)}
          >
            {action.label}
          </button>
        ))}
      </div>
    </NodeToolbar>
  )
}
