import { getOutlineDraftOutlineLatest, sseOutlineDraftExecute } from '../../api'

/** 执行层：Agent 确认后的 maintain_outline */
export function executeOutlineMaintain({
  draftId,
  systemAction,
  contextSummary = '',
  referenceMaterials = [],
  pipelineContext = '',
  novelName = '',
  onEvent,
  onError,
  signal,
}) {
  const params = systemAction?.params || {}
  const userHint = String(params.user_hint || '').trim()
  if (!userHint) {
    onError?.(new Error('缺少 user_hint'))
    return () => {}
  }
  const section = String(params.section || '').trim()
  const stage = params.stage || 'all'
  let pipelineMode = String(params.pipeline_mode || '').trim()
  if (!pipelineMode) {
    pipelineMode = section ? 'section_maintain' : (stage !== 'all' ? 'maintain_patch' : '')
  }

  return sseOutlineDraftExecute(
    {
      draft_id: draftId,
      system_action: {
        action: 'maintain_outline',
        params: {
          stage,
          section,
          user_hint: userHint,
          mode: params.mode || 'maintain',
          pipeline_mode: pipelineMode,
        },
      },
      context_summary: contextSummary,
      reference_materials: referenceMaterials,
      pipeline_context: pipelineContext,
      novel_name: novelName,
    },
    onEvent,
    onError,
    signal,
  )
}

export async function refreshOutlineAfterExecute(draftId, event) {
  try {
    const latest = await getOutlineDraftOutlineLatest(draftId)
    return latest?.data?.outline || event?.message?.outline || null
  } catch {
    return event?.message?.outline || null
  }
}
