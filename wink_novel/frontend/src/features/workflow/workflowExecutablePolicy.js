export const EXECUTABLE_WORKFLOW_NODE_TYPES = new Set([
  'block_outline',
  'write',
  'refine',
  'logic_check',
  'state_update',
  'snapshot',
  'gate',
  'scene_context',
  'transform_agent',
  'judge_agent',
  'character_agent',
  'editor_agent',
])

function workflowNodeType(node) {
  return node?.data?.nodeType || node?.type || ''
}

export function hasExecutableWorkflowNode(nodes) {
  return (nodes || []).some((node) => {
    const type = workflowNodeType(node)
    if (EXECUTABLE_WORKFLOW_NODE_TYPES.has(type)) return true
    if (type === 'snippet') {
      return hasExecutableWorkflowNode(node.snippet?.nodes || node.data?.snippet?.nodes || [])
    }
    return false
  })
}
