import { memo } from 'react'
import { Handle, Position } from '@xyflow/react'

/** 子画布左右边缘连接点（无可见节点，仅保留 Handle） */
function WorkflowSnippetEdgeAnchor({ data }) {
  const isInput = data?.anchorKind === 'in'

  return (
    <div
      className={`wf-snippet-edge-anchor ${isInput ? 'is-input' : 'is-output'}`}
      aria-hidden
    >
      {isInput ? (
        <Handle
          type="source"
          position={Position.Right}
          id="out"
          className="wf-flow-handle wf-snippet-edge-anchor-handle"
        />
      ) : (
        <Handle
          type="target"
          position={Position.Left}
          id="in"
          className="wf-flow-handle wf-snippet-edge-anchor-handle"
        />
      )}
    </div>
  )
}

export default memo(WorkflowSnippetEdgeAnchor)
