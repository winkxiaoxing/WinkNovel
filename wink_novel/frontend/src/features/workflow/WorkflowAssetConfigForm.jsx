import { useMemo } from 'react'
import { ModelPickerField } from '../../components/ModelPickerModal'
import { getInjectionSchemaForNodeType } from './agentInjectionSchema'
import { readCreativePrompt } from './workflowAssetConfig'
import WorkflowPromptSectionsField from './WorkflowPromptSectionsField'
import { ASSET_GENRES } from './workflowAssetMeta'
import { ASSET_CREATE_ROOT_OPTIONS, getAssetRootGroup } from './workflowAssetRootGroups'
import WorkflowInspectorSection from './WorkflowInspectorSection'
import { NODE_TYPES } from './nodeRegistry'

function InjectionFieldRow({ field, config, readOnly, onPatch, onPatchEnabled }) {
  const countKey = `inj_${field.key}`
  const enabledKey = `inj_enabled_${field.key}`
  const count = config?.[countKey] ?? field.defaultCount
  const enabled = config?.[enabledKey] !== false

  return (
    <div className={`wf-injection-row wf-injection-row--rich ${enabled ? 'is-on' : 'is-off'}`}>
      <label className="wf-injection-toggle">
        <input
          type="checkbox"
          checked={enabled}
          disabled={readOnly}
          onChange={(e) => onPatchEnabled?.(enabledKey, e.target.checked)}
        />
        <span className="wf-injection-toggle-ui" />
      </label>
      <div className="wf-injection-row-main">
        <strong>{field.label}</strong>
        {field.desc && <span>{field.desc}</span>}
        <code className="wf-injection-key">{field.key}</code>
      </div>
      <div className="wf-injection-row-meta">
        {field.required && <span className="wf-io-var-tag">必填</span>}
        {field.hasCount && enabled && (
          <label className="wf-injection-count">
            <input
              type="number"
              min={field.min ?? 0}
              max={field.max ?? 20}
              value={count}
              disabled={readOnly}
              onChange={(e) => onPatch?.(countKey, Number(e.target.value))}
            />
            <span>{field.countLabel || '条'}</span>
          </label>
        )}
      </div>
    </div>
  )
}

function normalizeConfigForRoot(config, rootGroupId) {
  const next = { ...(config || {}) }
  if (rootGroupId === 'state_summary') next.variant = 'summary'
  else delete next.variant
  return next
}

/** 创作资产配置 — 与 WorkflowNodeInspector 节点配置同构 */
export default function WorkflowAssetConfigForm({
  value,
  onChange,
  gatewayInfo,
  readOnly = false,
  showRootGroupPicker = false,
  mode = 'create',
}) {
  const rootGroup = getAssetRootGroup(value?.rootGroup)
  const nodeType = value?.nodeType || rootGroup?.nodeType || 'transform_agent'
  const nodeMeta = NODE_TYPES[nodeType] || {}
  const config = useMemo(() => value?.config || {}, [value?.config])
  const injectionSchema = getInjectionSchemaForNodeType(nodeType)
  const creativePrompt = readCreativePrompt(config)
  const temperature = config.temperature ?? 0.7
  const maxTokens = config.max_tokens ?? 4000
  const isAgent = !!nodeMeta.agent
  const isTextInput = nodeType === 'text_input' || nodeType === 'style_samples'

  const patch = (key, val) => {
    onChange?.({ ...value, [key]: val })
  }

  const patchConfig = (key, val) => {
    onChange?.({ ...value, config: { ...config, [key]: val } })
  }

  const patchPromptBundle = (bundle) => {
    onChange?.({ ...value, config: { ...config, ...bundle } })
  }

  const onRootGroupChange = (rootGroupId) => {
    const group = getAssetRootGroup(rootGroupId)
    if (!group) return
    onChange?.({
      ...value,
      rootGroup: rootGroupId,
      nodeType: group.nodeType,
      config: normalizeConfigForRoot(config, rootGroupId),
    })
  }

  const modelSummary = config.model_override
    ? '资产自定义模型'
    : (nodeMeta?.agent ? `${nodeMeta.agent} · 全局默认配置` : '全局默认配置')
  const promptSummary = creativePrompt ? '已配置节点提示词' : '未填写'
  const contextSummary = useMemo(() => {
    if (!injectionSchema?.fields?.length) return '无上下文'
    const on = injectionSchema.fields.filter((f) => config[`inj_enabled_${f.key}`] !== false).length
    return `${on} 项注入`
  }, [injectionSchema, config])

  const heroTitle = value?.name || (mode === 'edit' ? '未命名资产' : '新建资产')
  const heroDesc = value?.description || rootGroup?.description || nodeMeta.description

  return (
    <div className={`wf-asset-config-form ${readOnly ? 'is-readonly' : ''}`}>
      <div className="wf-inspector-hero" style={{ '--wf-node-accent': rootGroup?.color || 'var(--wf-accent)' }}>
        <span className="wf-inspector-node-icon">{rootGroup?.icon || nodeMeta.icon || '•'}</span>
        <div className="wf-inspector-hero-text">
          <div className="wf-inspector-hero-badges">
            <span className="wf-inspector-layer-badge">{rootGroup?.label || '资产'}</span>
            {readOnly && <span className="wf-inspector-cat-badge wf-inspector-cat-badge--readonly">只读</span>}
            {!readOnly && mode === 'edit' && <span className="wf-inspector-cat-badge">我的资产</span>}
            {!readOnly && mode === 'create' && <span className="wf-inspector-cat-badge">新建</span>}
          </div>
          <div className="wf-inspector-node-title">{heroTitle}</div>
          <div className="wf-inspector-node-desc">{heroDesc}</div>
        </div>
      </div>

      <WorkflowInspectorSection sectionId="basic" summary={value?.name || rootGroup?.label}>
        {showRootGroupPicker && (
          <label className="wf-field wf-field--light">
            <span>根分组</span>
            <select
              value={value?.rootGroup || 'transform'}
              disabled={readOnly || !!value?.id}
              onChange={(e) => onRootGroupChange(e.target.value)}
            >
              {ASSET_CREATE_ROOT_OPTIONS.map((g) => (
                <option key={g.id} value={g.id}>{g.label}</option>
              ))}
            </select>
            <p className="wf-inspector-hint">创建后不可更改；与创作组件库「输入 / 生成 / 检查 / 优化」分区对应</p>
          </label>
        )}
        <label className="wf-field wf-field--light">
          <span>资产名称</span>
          <input
            value={value?.name || ''}
            disabled={readOnly}
            placeholder={`例如：${rootGroup?.label || '资产'}预设`}
            onChange={(e) => patch('name', e.target.value)}
          />
        </label>
        <label className="wf-field wf-field--light">
          <span>说明</span>
          <textarea
            rows={2}
            value={value?.description || ''}
            disabled={readOnly}
            onChange={(e) => patch('description', e.target.value)}
          />
        </label>
        <label className="wf-field wf-field--light">
          <span>题材标签</span>
          <select
            value={value?.genre || 'general'}
            disabled={readOnly}
            onChange={(e) => patch('genre', e.target.value)}
          >
            {ASSET_GENRES.filter((g) => g.id !== 'all').map((g) => (
              <option key={g.id} value={g.id}>{g.label}</option>
            ))}
          </select>
        </label>
      </WorkflowInspectorSection>

      {isTextInput && (
        <WorkflowInspectorSection
          sectionId="input-content"
          defaultOpen
          summary={nodeType === 'style_samples' ? '风格样本' : (config.input_label || '长文本')}
        >
          {nodeType === 'text_input' && (
            <label className="wf-field wf-field--light">
              <span>输入名称</span>
              <input
                value={config.input_label || '长文本输入'}
                disabled={readOnly}
                onChange={(e) => patchConfig('input_label', e.target.value)}
              />
            </label>
          )}
          <label className="wf-field wf-field--light">
            <span>{nodeType === 'style_samples' ? '风格样本文本' : '输入文本'}</span>
            <textarea
              rows={14}
              maxLength={nodeType === 'style_samples' ? 30000 : 100000}
              value={nodeType === 'style_samples' ? (config.sample_text || '') : (config.input_text || '')}
              disabled={readOnly}
              placeholder={nodeType === 'style_samples'
                ? '粘贴具有代表性的叙述、对白和场景片段。'
                : '粘贴待改编、分析或转换的原文；保存后可作为独立输入组件复用。'}
              onChange={(e) => patchConfig(
                nodeType === 'style_samples' ? 'sample_text' : 'input_text',
                e.target.value,
              )}
            />
            <small>
              {String(nodeType === 'style_samples' ? (config.sample_text || '') : (config.input_text || '')).length}
              {' / '}
              {nodeType === 'style_samples' ? 30000 : 100000}
            </small>
          </label>
        </WorkflowInspectorSection>
      )}

      <WorkflowInspectorSection
        sectionId="model"
        empty={!isAgent}
        defaultOpen={isAgent}
        summary={modelSummary}
      >
        <div className="wf-inspector-model-card">
          <div className="wf-inspector-model-agent">
            <span>关联 Agent</span>
            <strong>{nodeMeta.agent}</strong>
          </div>
          <label className="wf-field wf-field--light">
            <span>推理模型</span>
            <ModelPickerField
              id={`wf-asset-model-${value?.id || 'draft'}`}
              value={config.model_override || ''}
              onChange={(v) => patchConfig('model_override', v)}
              gatewayInfo={gatewayInfo}
              disabled={readOnly}
              clearable
              placeholder="全局默认配置"
              title="选择资产模型"
            />
          </label>
          <label className="wf-field wf-field--light wf-field--slider">
            <span className="wf-slider-head">
              Temperature
              <em>{temperature}</em>
            </span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.1}
              value={temperature}
              disabled={readOnly}
              onChange={(e) => patchConfig('temperature', Number(e.target.value))}
            />
          </label>
          <label className="wf-field wf-field--light">
            <span>最大输出 Token</span>
            <input
              type="number"
              min={500}
              max={16000}
              step={500}
              value={maxTokens}
              disabled={readOnly}
              onChange={(e) => patchConfig('max_tokens', Number(e.target.value))}
            />
          </label>
        </div>
      </WorkflowInspectorSection>

      <WorkflowInspectorSection
        sectionId="prompt"
        empty={!isAgent}
        defaultOpen={!!creativePrompt}
        summary={promptSummary}
      >
        <WorkflowPromptSectionsField
          config={config}
          disabled={readOnly}
          onPatch={patchPromptBundle}
          expandSubtitle={value?.name || rootGroup?.label || ''}
          expandIcon={rootGroup?.icon || nodeMeta.icon || '✎'}
        />
      </WorkflowInspectorSection>

      <WorkflowInspectorSection
        sectionId="context"
        empty={!isAgent}
        badge={injectionSchema?.fields?.length || null}
        defaultOpen
        summary={contextSummary}
      >
        {injectionSchema ? (
          <div className="wf-ctx-block">
            <div className="wf-ctx-block-title">
              {injectionSchema.icon} Agent 注入上下文
            </div>
            <p className="wf-inspector-hint">{injectionSchema.desc}</p>
            <div className="wf-injection-list">
              {injectionSchema.fields.map((field) => (
                <InjectionFieldRow
                  key={field.key}
                  field={field}
                  config={config}
                  readOnly={readOnly}
                  onPatch={patchConfig}
                  onPatchEnabled={patchConfig}
                />
              ))}
            </div>
          </div>
        ) : (
          <p className="wf-empty-hint wf-empty-hint--compact">此根分组无额外上下文开关</p>
        )}
      </WorkflowInspectorSection>
    </div>
  )
}
