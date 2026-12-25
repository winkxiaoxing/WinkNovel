import { memo } from 'react'
import { Handle, Position } from '@xyflow/react'
import { NODE_TYPES } from './nodeRegistry'
import WorkflowMiniNodeCard from './WorkflowMiniNodeCard'

/** 子画布内部 Agent 节点：固定尺寸 + 精确对齐的连线 Handle */
function WorkflowEmbeddedNode({ data, selected }) {
  const nodeType = data?.nodeType || ''
  const meta = NODE_TYPES[nodeType] || {}
  const hasPassFail = nodeType === 'condition'
  const hasLoop = nodeType === 'loop'

  return (
    <div className={`wf-embedded-node ${selected ? 'is-selected' : ''}`}>
      <Handle
        type="target"
        position={Position.Left}
        className="wf-flow-handle wf-embedded-handle"
      />
      <WorkflowMiniNodeCard
        nodeType={nodeType}
        label={data?.label || meta.label}
        config={data?.config || {}}
      />
      {hasPassFail && (
        <>
          <Handle
            type="source"
            position={Position.Right}
            id="pass"
            className="wf-flow-handle wf-embedded-handle"
            style={{ top: '38%' }}
          />
          <Handle
            type="source"
            position={Position.Right}
            id="fail"
            className="wf-flow-handle wf-embedded-handle"
            style={{ top: '62%' }}
          />
        </>
      )}
      {hasLoop && (
        <>
          <Handle
            type="source"
            position={Position.Right}
            id="retry"
            className="wf-flow-handle wf-embedded-handle"
            style={{ top: '38%' }}
          />
          <Handle
            type="source"
            position={Position.Right}
            id="continue"
            className="wf-flow-handle wf-embedded-handle"
            style={{ top: '62%' }}
          />
        </>
      )}
      {!hasPassFail && !hasLoop && nodeType !== 'gate' && (
        <Handle
          type="source"
          position={Position.Right}
          className="wf-flow-handle wf-embedded-handle"
        />
      )}
    </div>
  )
}

export default memo(WorkflowEmbeddedNode)
