import { useMemo } from 'react'
import { analyzeNodeFlow } from './workflowGraphAnalysis'
import { INPUT_PORT_META } from './workflowPromptCatalog'
import { nodeMeta } from './nodeRegistry'
import { GLOBAL_VARIABLES, getEnabledGlobalVariables, normalizeGlobalVariableKeys } from './workflowGlobalVariables'

const MAX_VISIBLE = 5

function FlowLinkRow({ link, direction, onFocusNode, runDetail }) {
  const isIn = direction === 'in'
  const slot = runDetail?.document_slots?.find(
    (s) => s.node_id === (isIn ? link.nodeId : undefined),
  )
  const runHint = slot?.word_count != null ? `${slot.word_count} 字` : ''

  return (
    <button
      type="button"
      className="wf-flow-link-row"
      onClick={() => link.nodeId && onFocusNode?.(link.nodeId, link.edgeId)}
      disabled={!link.nodeId}
      title={link.nodeId ? '点击在画布中定位' : undefined}
    >
      <span className="wf-flow-link-dot" aria-hidden />
      <span className="wf-flow-link-text">
        {isIn ? (
          <>
            <strong>{link.nodeLabel}</strong>
            <span className="wf-flow-link-port">{link.portLabel || link.portKey}</span>
            {link.reference ? <code className="wf-flow-link-reference">{link.reference}</code> : null}
            <span className="wf-flow-link-arrow" aria-hidden>→</span>
            <em>本节点</em>
          </>
        ) : (
          <>
            <em>本节点</em>
            <span className="wf-flow-link-port">{link.portLabel || link.portKey}</span>
            <span className="wf-flow-link-arrow" aria-hidden>→</span>
            <strong>{link.nodeLabel}</strong>
          </>
        )}
      </span>
      {runHint && <span className="wf-flow-link-meta">{runHint}</span>}
    </button>
  )
}

function GlobalInputRow({ variable, direction = 'in' }) {
  const isOut = direction === 'out'
  return (
    <div className="wf-flow-link-row is-static wf-flow-link-row--global" role="listitem">
      <span className="wf-flow-link-dot" aria-hidden />
      <span className="wf-flow-link-text">
        {isOut ? (
          <>
            <em>开始节点</em>
            <span className="wf-flow-link-port">{variable.label}</span>
            <span className="wf-flow-link-arrow" aria-hidden>→</span>
            <strong>全局变量</strong>
          </>
        ) : (
          <>
            <strong>全局变量</strong>
            <span className="wf-flow-link-port">{variable.label}</span>
            <span className="wf-flow-link-arrow" aria-hidden>→</span>
            <em>本节点</em>
          </>
        )}
      </span>
    </div>
  )
}

function LinkGroup({ title, children, count, expanded, onToggle }) {
  if (!count) return null
  return (
    <div className="wf-flow-link-group">
      <button type="button" className="wf-flow-link-group-head" onClick={onToggle}>
        <span>{title}</span>
        <em>{count}</em>
      </button>
      {expanded !== false && (
        <div className="wf-flow-link-list" role="list">
          {children}
        </div>
      )}
    </div>
  )
}

export default function WorkflowNodeFlowLinks({
  workflow,
  nodeId,
  onFocusNode,
  runDetail = null,
  compact = false,
}) {
  const flow = useMemo(
    () => (workflow && nodeId ? analyzeNodeFlow(workflow, nodeId) : null),
    [workflow, nodeId],
  )
  const node = useMemo(
    () => (workflow?.nodes || []).find((item) => item.id === nodeId) || null,
    [workflow?.nodes, nodeId],
  )
  const globalFlowVars = useMemo(() => {
    if (!workflow || !node) return []
    const startNode = (workflow.nodes || []).find((item) => item.type === 'start')
    const startVars = getEnabledGlobalVariables(startNode?.config || node?.config || {})
    if (node.type === 'start') return startVars
    if (node.type === 'end') return []
    const allowed = new Set(startVars.map((item) => item.key))
    const selected = normalizeGlobalVariableKeys(node.config?.context_fields, nodeMeta(node.type)?.defaultConfig?.context_fields || [...allowed])
      .filter((key) => allowed.has(key))
    return GLOBAL_VARIABLES.filter((item) => selected.includes(item.key))
  }, [workflow, node])

  if (!flow || !nodeId) {
    return (
      <div className="wf-flow-links wf-flow-links--empty">
        <p className="wf-inspector-hint">选中画布节点后，此处显示上下游数据流向</p>
      </div>
    )
  }

  const showInputs = flow.inputs.slice(0, compact ? 3 : MAX_VISIBLE)
  const showOutputs = flow.outputs.slice(0, compact ? 3 : MAX_VISIBLE)
  const extraIn = flow.inputs.length - showInputs.length
  const extraOut = flow.outputs.length - showOutputs.length

  return (
    <section className="wf-flow-links" aria-label="数据流向">
      {node?.type === 'start' && (
        <LinkGroup title="全局变量输出" count={globalFlowVars.length}>
          {globalFlowVars.map((variable) => (
            <GlobalInputRow key={variable.key} variable={variable} direction="out" />
          ))}
        </LinkGroup>
      )}

      {node?.type !== 'start' && node?.type !== 'end' && (
        <LinkGroup title="全局输入" count={globalFlowVars.length}>
          {globalFlowVars.map((variable) => (
            <GlobalInputRow key={variable.key} variable={variable} />
          ))}
          {!globalFlowVars.length && (
            <p className="wf-inspector-hint wf-inspector-hint--compact">暂无全局输入</p>
          )}
        </LinkGroup>
      )}

      <LinkGroup title="局部输入（连线）" count={flow.inputs.length}>
        {showInputs.map((link) => (
          <FlowLinkRow
            key={link.edgeId || link.nodeId}
            link={link}
            direction="in"
            onFocusNode={onFocusNode}
            runDetail={runDetail}
          />
        ))}
        {extraIn > 0 && <p className="wf-flow-link-more">还有 {extraIn} 个上游…</p>}
        {!flow.inputs.length && (
          <p className="wf-inspector-hint wf-inspector-hint--compact">暂无上游连线</p>
        )}
      </LinkGroup>

      <LinkGroup title={node?.type === 'end' ? '保存来源' : '输出引用'} count={flow.outputs.length}>
        {showOutputs.map((link) => (
          <FlowLinkRow
            key={link.edgeId || link.nodeId}
            link={link}
            direction="out"
            onFocusNode={onFocusNode}
            runDetail={runDetail}
          />
        ))}
        {extraOut > 0 && <p className="wf-flow-link-more">还有 {extraOut} 个下游…</p>}
        {!flow.outputs.length && (
          <p className="wf-inspector-hint wf-inspector-hint--compact">暂无下游引用</p>
        )}
      </LinkGroup>

      {flow.warnings.length > 0 && (
        <ul className="wf-flow-link-warnings">
          {flow.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** 库预览模式：仅展示端口示意 */
export function WorkflowNodeFlowSchema({ nodeType }) {
  const meta = nodeMeta(nodeType)
  if (!meta) return null
  return (
    <section className="wf-flow-links wf-flow-links--schema" aria-label="端口示意">
      {meta.inputs?.length > 0 && (
        <div className="wf-flow-link-group">
          <div className="wf-flow-link-group-head is-static">
            <span>可接收输入</span>
            <em>{meta.inputs.length}</em>
          </div>
          <div className="wf-flow-link-list">
            {meta.inputs.map((p) => {
              const pm = INPUT_PORT_META[p] || {}
              return (
                <div key={p} className="wf-flow-link-row is-static">
                  <span className="wf-flow-link-port">{pm.label || p}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}
      {meta.outputs?.length > 0 && (
        <div className="wf-flow-link-group">
          <div className="wf-flow-link-group-head is-static">
            <span>可产出输出</span>
            <em>{meta.outputs.length}</em>
          </div>
          <div className="wf-flow-link-list">
            {meta.outputs.map((p) => (
              <div key={p} className="wf-flow-link-row is-static">
                <span className="wf-flow-link-port">{meta.outputLabels?.[p] || p}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
