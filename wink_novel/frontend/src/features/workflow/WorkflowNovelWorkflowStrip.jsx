import { useCallback, useEffect, useState } from 'react'
import { getChapterWorkflow, listWorkflowTemplates } from '../../api'
import WorkflowMiniPreview from './WorkflowMiniPreview'
import {
  WORKFLOW_SCENE_LABELS,
  getWorkflowCapabilities,
} from './workflowNovelBinding'
import './workflow.css'

/** 小说设置页精简工作流条：无内嵌编辑器，引导 Picker / Studio */
export default function WorkflowNovelWorkflowStrip({
  novelName,
  onOpenPicker,
  onOpenStudio,
  onWorkflowChange,
}) {
  const [workflow, setWorkflow] = useState(null)
  const [templateName, setTemplateName] = useState('')
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    if (!novelName) return
    setLoading(true)
    try {
      const [wfRes, tplRes] = await Promise.all([
        getChapterWorkflow(novelName),
        listWorkflowTemplates(),
      ])
      const wf = wfRes.data?.workflow || null
      setWorkflow(wf)
      onWorkflowChange?.(wf)
      const all = [...(tplRes.data?.presets || []), ...(tplRes.data?.custom || [])]
      const match = all.find((t) => t.id === wf?.id || t.id === wf?.template_id)
      setTemplateName(match?.name || wf?.name || wf?.id || '标准写作流')
    } catch {
      setWorkflow(null)
    } finally {
      setLoading(false)
    }
  }, [novelName, onWorkflowChange])

  useEffect(() => { load() }, [load])

  if (loading) return <p className="wf-novel-strip wf-novel-strip--loading">加载工作流…</p>

  const caps = getWorkflowCapabilities(workflow)

  return (
    <div className="wf-novel-strip">
      <div className="wf-novel-strip-preview">
        <WorkflowMiniPreview workflow={workflow} width={160} height={72} />
      </div>
      <div className="wf-novel-strip-body">
        <strong>{templateName}</strong>
        <p>{workflow?.description || '本书正文生成、逻辑检验与状态更新共用此工作流的节点配置。'}</p>
        <div className="wf-novel-strip-badges">
          {Object.entries(WORKFLOW_SCENE_LABELS).map(([key, label]) => (
            <span
              key={key}
              className={`wf-cap-badge${caps[key] ? ' is-on' : ' is-off'}`}
            >
              {label}
            </span>
          ))}
        </div>
        <div className="wf-novel-strip-meta">
          <span>{workflow?.nodes?.length || 0} 节点</span>
          <span>{workflow?.edges?.length || 0} 连线</span>
        </div>
      </div>
      <div className="wf-novel-strip-actions">
        <button type="button" className="wf-btn-raised wf-btn-raised--sm" onClick={onOpenPicker}>
          更改工作流
        </button>
        <button type="button" className="wf-btn-ghost wf-btn-ghost--sm" onClick={onOpenStudio}>
          在工作室编辑
        </button>
      </div>
    </div>
  )
}
