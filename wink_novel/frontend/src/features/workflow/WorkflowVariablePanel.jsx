import { useMemo, useState } from 'react'
import { deriveWorkflowVariables, NODE_TYPES } from './nodeRegistry'
import { getEnabledGlobalVariables } from './workflowGlobalVariables'
import { IconPlus, IconVariable } from './WorkflowIcons'

function VariableCard({ variable, onSelectNode, onCopy }) {
  const meta = NODE_TYPES[variable.nodeType] || {}
  const [copied, setCopied] = useState(false)
  const displayName = variable.global ? (variable.label || variable.name) : variable.name

  const handleCopy = (e) => {
    e.stopPropagation()
    const text = `{{${variable.name}}}`
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true)
      onCopy?.(variable.name)
      window.setTimeout(() => setCopied(false), 1200)
    }).catch(() => {})
  }

  return (
    <article
      className={`wf-var-material-card ${variable.custom ? 'is-custom' : ''} ${variable.global ? 'is-global' : ''} ${variable.nodeId && onSelectNode ? 'is-clickable' : ''}`}
      onClick={() => variable.nodeId && onSelectNode?.(variable.nodeId)}
      title={variable.nodeId ? `点击定位来源节点 · 端口 ${variable.port}` : variable.name}
    >
      <div className="wf-var-material-card-head">
        <span className="wf-var-material-card-icon">{variable.icon || meta.icon || (variable.custom ? '◈' : '•')}</span>
        <div className="wf-var-material-card-title">
          <code>{displayName}</code>
          <span className="wf-var-type-tag">{variable.global ? 'global' : (variable.custom ? variable.port : variable.nodeType)}</span>
        </div>
      </div>
      <div className="wf-var-material-card-body">
        <div className="wf-var-material-row">
          <span>来源</span>
          <strong>{variable.nodeLabel || '自定义'}</strong>
        </div>
        <div className="wf-var-material-row">
          <span>{variable.global ? '使用节点' : '引用'}</span>
          <strong>{variable.usedBy ?? 0} 处</strong>
        </div>
      </div>
      <div className="wf-var-material-card-actions">
        <button type="button" className="wf-var-material-btn" onClick={handleCopy}>
          {copied ? '已复制' : '复制引用'}
        </button>
      </div>
    </article>
  )
}

export default function WorkflowVariablePanel({ workflow, validation, embedded = false, onAddVariable, onSelectNode }) {
  const [infoOpen, setInfoOpen] = useState(false)
  const [addingVar, setAddingVar] = useState(false)
  const [newVarName, setNewVarName] = useState('')
  const variables = deriveWorkflowVariables(workflow)
  const globalVars = useMemo(() => {
    const startNode = (workflow?.nodes || []).find((n) => n.type === 'start')
    return getEnabledGlobalVariables(startNode?.config || {}).map((item) => ({
      id: `global:${item.key}`,
      name: item.key,
      nodeId: startNode?.id || '',
      nodeLabel: '开始节点',
      nodeType: 'start',
      port: '全局变量',
      usedBy: (workflow?.nodes || []).filter((node) => (
        node.type !== 'start'
        && node.type !== 'end'
        && (node.config?.context_fields || []).includes(item.key)
      )).length,
      global: true,
      icon: item.icon,
      label: item.label,
    }))
  }, [workflow?.nodes])

  const typeStats = useMemo(() => {
    const counts = {}
    for (const n of workflow?.nodes || []) {
      const t = n.type || 'unknown'
      counts[t] = (counts[t] || 0) + 1
    }
    return Object.entries(counts).map(([type, count]) => ({
      type,
      label: NODE_TYPES[type]?.label || type,
      count,
    }))
  }, [workflow?.nodes])

  const derivedVars = variables.filter((v) => !v.custom && v.nodeType !== 'start')
  const customVars = variables.filter((v) => v.custom)

  return (
    <footer className={`wf-variable-panel ${embedded ? 'is-embedded' : ''}`}>
      {!embedded && (
        <div className="wf-variable-panel-head">
          <span className="wf-variable-panel-title">
            <IconVariable size={15} />
            创作素材
          </span>
          <span className="wf-variable-panel-meta">{variables.length} 个变量</span>
          <button
            type="button"
            className={`wf-variable-info-toggle ${infoOpen ? 'is-open' : ''}`}
            onClick={() => setInfoOpen((v) => !v)}
          >
            策略信息
          </button>
        </div>
      )}

      {infoOpen && (
        <div className="wf-workflow-info">
          <div className="wf-workflow-info-row">
            <span>ID</span>
            <code>{workflow?.id || '—'}</code>
          </div>
          <div className="wf-workflow-info-row">
            <span>范围</span>
            <code>{workflow?.scope || 'chapter'}</code>
          </div>
          <div className="wf-workflow-info-row">
            <span>校验</span>
            <code className={validation?.valid === false ? 'is-warn' : ''}>
              {validation?.valid === false ? '未通过' : '通过'}
            </code>
          </div>
          {typeStats.length > 0 && (
            <div className="wf-workflow-info-types">
              {typeStats.map(({ type, label, count }) => (
                <span key={type} className="wf-workflow-info-chip">{label} ×{count}</span>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="wf-var-structured">
        {globalVars.length > 0 && (
          <section className="wf-var-section">
            <header className="wf-var-section-head">
              <span>全局变量</span>
              <em>{globalVars.length}</em>
            </header>
            <div className="wf-var-material-grid">
              {globalVars.map((v) => (
                <VariableCard key={v.id} variable={v} onSelectNode={onSelectNode} />
              ))}
            </div>
          </section>
        )}

        {derivedVars.length > 0 && (
          <section className="wf-var-section">
            <header className="wf-var-section-head">
              <span>局部产出变量</span>
              <em>{derivedVars.length}</em>
            </header>
            <div className="wf-var-material-grid">
              {derivedVars.map((v) => (
                <VariableCard key={v.id} variable={v} onSelectNode={onSelectNode} />
              ))}
            </div>
          </section>
        )}

        <section className="wf-var-section">
          <header className="wf-var-section-head">
            <span>自定义变量</span>
            <em>{customVars.length}</em>
            <button type="button" className="wf-var-add-btn" onClick={() => setAddingVar(true)}>
              <IconPlus size={14} /> 新建
            </button>
          </header>
          {customVars.length > 0 ? (
            <div className="wf-var-material-grid">
              {customVars.map((v) => (
                <VariableCard key={v.id} variable={v} onSelectNode={onSelectNode} />
              ))}
            </div>
          ) : (
            <p className="wf-var-section-empty">暂无自定义变量，可在此添加全局创作参数</p>
          )}
          {addingVar && (
            <div className="wf-variable-add-inline">
              <input
                value={newVarName}
                placeholder="变量名"
                onChange={(e) => setNewVarName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const name = String(newVarName || '').trim()
                    if (name) onAddVariable?.(name)
                    setNewVarName('')
                    setAddingVar(false)
                  }
                }}
              />
              <button type="button" className="wf-btn-raised wf-btn-raised--sm" onClick={() => {
                const name = String(newVarName || '').trim()
                if (name) onAddVariable?.(name)
                setNewVarName('')
                setAddingVar(false)
              }}>添加</button>
              <button type="button" className="wf-btn-ghost wf-btn-ghost--sm" onClick={() => setAddingVar(false)}>取消</button>
            </div>
          )}
        </section>

        {variables.length === 0 && (
          <p className="wf-variable-empty">开启全局变量或编排 Agent 后，变量会汇总于此</p>
        )}
      </div>
    </footer>
  )
}
