import { memo } from 'react'
import { Handle, Position } from '@xyflow/react'
import {
  deriveSnippetIoBindings,
  describeSnippetAgents,
  describeSnippetFooterIo,
  getSnippetStats,
  snippetHasWriteNode,
} from './workflowSnippetUtils'

function WorkflowSnippetGroupNode({ data, selected }) {
  const snippet = data?.snippet || { nodes: [], edges: [] }
  const stats = getSnippetStats(snippet)
  const bindings = deriveSnippetIoBindings(snippet)
  const flowLinks = data?.flowLinks || { inputs: [], outputs: [] }
  const footerIo = describeSnippetFooterIo(snippet, bindings, flowLinks)
  const title = data?.label || '流程片段'
  const description = data?.config?.description || '片段分组中的真实节点，可直接拖拽调整布局'
  const summary = describeSnippetAgents(snippet, 4)
  const ioSummary = `${bindings.inputs.length} 个入口绑定 · ${bindings.outputs.length} 个出口绑定`
  const writeSummary = snippetHasWriteNode(snippet) ? '包含正文生成/执行链路' : '当前更偏中间处理片段'
  const hasFramedChildren = (data?._snippetChildCount ?? stats.nodeCount) > 0

  return (
    <div className={`wf-snippet-group ${hasFramedChildren ? 'wf-snippet-group--framed' : ''} ${selected ? 'is-selected' : ''}`}>
      <div className="wf-snippet-group__frame" aria-hidden />
      <Handle
        type="target"
        position={Position.Left}
        id="snippet-in"
        title="外部输入：上游节点连入片段"
        className="wf-flow-handle wf-snippet-group-handle wf-snippet-group-handle--in"
      />
      <Handle
        type="source"
        position={Position.Right}
        id="snippet-port-out"
        title="内部输入：片段整体输入分发到内部节点"
        className="wf-flow-handle wf-snippet-group-handle wf-snippet-group-handle--port-out"
      />
      <Handle
        type="target"
        position={Position.Left}
        id="snippet-port-in"
        title="内部输出：内部节点汇总到片段整体输出"
        className="wf-flow-handle wf-snippet-group-handle wf-snippet-group-handle--port-in"
      />
      <Handle
        type="source"
        position={Position.Right}
        id="snippet-out"
        title="外部输出：片段连到下游节点"
        className="wf-flow-handle wf-snippet-group-handle wf-snippet-group-handle--out"
      />
      <div className="wf-snippet-group__header">
        <div className="wf-snippet-group__header-main">
          <span className="wf-snippet-group__badge">片段</span>
          <div className="wf-snippet-group__title-wrap">
            <strong className="wf-snippet-group__title">{title}</strong>
            {hasFramedChildren ? (
              <span className="wf-snippet-group__desc-inline">{description}</span>
            ) : null}
          </div>
          <span className="wf-snippet-group__meta">
            {stats.nodeCount} 节点 · {stats.edgeCount} 连线
          </span>
        </div>
        {hasFramedChildren ? (
          <div className="wf-snippet-group__header-sub">
            <span className="wf-snippet-group__agents">{summary}</span>
            {writeSummary ? <span className="wf-snippet-group__tag">{writeSummary}</span> : null}
          </div>
        ) : null}
      </div>
      {!hasFramedChildren ? (
        <div className="wf-snippet-group__body">
          <p className="wf-snippet-group__desc">{description}</p>
          <div className="wf-snippet-group__stats">
            <span>{stats.nodeCount} 节点</span>
            <span>{stats.edgeCount} 连线</span>
            <span>{summary}</span>
          </div>
          <div className="wf-snippet-group__notes">
            <span>{ioSummary}</span>
            <span>{writeSummary}</span>
          </div>
        </div>
      ) : null}
      {hasFramedChildren ? (
        <div className="wf-snippet-group__footer">
          <div className={`wf-snippet-group__io wf-snippet-group__io--in ${footerIo.hasExternalIn ? 'has-external' : ''}`}>
            <span className="wf-snippet-group__io-label">输入</span>
            <span className="wf-snippet-group__io-value" title={footerIo.inputs}>{footerIo.inputs}</span>
          </div>
          <div className={`wf-snippet-group__io wf-snippet-group__io--out ${footerIo.hasExternalOut ? 'has-external' : ''}`}>
            <span className="wf-snippet-group__io-label">输出</span>
            <span className="wf-snippet-group__io-value" title={footerIo.outputs}>{footerIo.outputs}</span>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export default memo(WorkflowSnippetGroupNode)
