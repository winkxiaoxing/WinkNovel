import { useCallback, useEffect, useMemo, useState } from 'react'
import { listPromptOptionsForNode, resolvePromptContent } from './workflowPromptCatalog'
import { readCreativePrompt } from './workflowAssetConfig'

function displayPresetLabel(config) {
  if (config?.prompt_preset_label) return config.prompt_preset_label
  if (config?.prompt_preset_id) {
    return String(config.prompt_preset_id).replace(/\.md$/i, '').replace(/^asset:/, '资产 · ')
  }
  const creative = readCreativePrompt(config)
  if (creative) return `${creative.slice(0, 20)}…`
  return ''
}

export default function WorkflowPromptPickerField({
  nodeType,
  config = {},
  readOnly = false,
  onApply,
}) {
  const [open, setOpen] = useState(false)
  const [groups, setGroups] = useState([])
  const [loading, setLoading] = useState(false)
  const [applying, setApplying] = useState('')
  const [msg, setMsg] = useState('')

  const selectedLabel = useMemo(() => displayPresetLabel(config), [config])

  const load = useCallback(async () => {
    setLoading(true)
    setMsg('')
    try {
      const g = await listPromptOptionsForNode(nodeType)
      setGroups(g)
      if (!g.length) setMsg('暂无可用模板，可在创作资产中创建')
    } catch (e) {
      setMsg(e?.message || '加载模板失败')
    } finally {
      setLoading(false)
    }
  }, [nodeType])

  useEffect(() => {
    if (!open) return undefined
    load()
    return undefined
  }, [open, load])

  const handlePick = async (item) => {
    if (readOnly || !item) return
    setApplying(item.id)
    try {
      const { creative } = await resolvePromptContent(item)
      onApply?.({
        prompt_preset_id: item.id,
        prompt_preset_kind: item.kind,
        prompt_preset_label: item.label,
        creative_prompt: creative || '',
        system_prompt: '',
        user_prompt: '',
      })
      setOpen(false)
    } catch (e) {
      setMsg(e?.message || '加载模板内容失败')
    } finally {
      setApplying('')
    }
  }

  const handleClear = () => {
    if (readOnly) return
    onApply?.({
      prompt_preset_id: '',
      prompt_preset_kind: '',
      prompt_preset_label: '',
      creative_prompt: '',
      system_prompt: '',
      user_prompt: '',
    })
  }

  return (
    <div className="wf-prompt-picker-field">
      <button
        type="button"
        className={`wf-prompt-picker-trigger${!selectedLabel ? ' is-empty' : ''}`}
        disabled={readOnly}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="wf-prompt-picker-trigger-icon">💬</span>
        <span className="wf-prompt-picker-trigger-text">
          {selectedLabel || '从模板库填入创作指令…'}
        </span>
        <span className="wf-prompt-picker-trigger-action">{open ? '收起' : '选择'}</span>
      </button>
      {config?.prompt_preset_id && !readOnly && (
        <button type="button" className="wf-prompt-picker-clear" onClick={handleClear}>
          清除绑定
        </button>
      )}

      {open && (
        <div className="wf-prompt-picker-panel">
          {loading && <div className="wf-prompt-picker-loading">加载模板…</div>}
          {msg && !loading && <p className="wf-prompt-picker-msg">{msg}</p>}
          {!loading && groups.map((group) => (
            <div key={group.id} className="wf-prompt-picker-group">
              <div className="wf-prompt-picker-group-head">{group.label}</div>
              <ul className="wf-prompt-picker-list">
                {group.items.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={`wf-prompt-picker-item${config?.prompt_preset_id === item.id ? ' is-active' : ''}${applying === item.id ? ' is-loading' : ''}`}
                      disabled={!!applying}
                      onClick={() => handlePick(item)}
                    >
                      <span className="wf-prompt-picker-item-name">{item.label}</span>
                      {item.meta && <span className="wf-prompt-picker-item-meta">{item.meta}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
