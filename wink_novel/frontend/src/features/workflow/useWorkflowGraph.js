import { useCallback, useMemo } from 'react'
import { validateWorkflowDraft } from './workflowValidator'
import { analyzeNodeFlow } from './workflowGraphAnalysis'

/**
 * 工作流图状态与分析 hook — 统一 validation / 节点流向查询入口
 */
export function useWorkflowGraph(workflow) {
  const validation = useMemo(
    () => validateWorkflowDraft(workflow || { nodes: [], edges: [] }),
    [workflow],
  )

  const analyzeFlow = useCallback(
    (nodeId) => analyzeNodeFlow(workflow, nodeId),
    [workflow],
  )

  return {
    workflow,
    validation,
    analyzeFlow,
    nodeCount: workflow?.nodes?.length || 0,
    edgeCount: workflow?.edges?.length || 0,
    contentType: workflow?.content_type || workflow?.contentType || 'novel_chapter',
  }
}
