import { useCallback, useEffect, useRef, useState } from 'react'
import { PowerSystem, VolumeCard } from './OutlineShared'

const VOLUME_REQUIRED_FIELDS = ['对应章节', '主欲望层', '本卷故事', '主角等级变化', '主角处境变化', '卷末期待位']

function hasText(v) {
  if (v === null || v === undefined) return false
  if (Array.isArray(v)) return v.length > 0
  if (typeof v === 'object') return Object.keys(v).length > 0
  return String(v).trim() !== ''
}

function renderMaybeObject(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map((x) => String(x)).filter(Boolean).join(' / ')
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, null, 2)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

function deepClone(obj) {
  try {
    return JSON.parse(JSON.stringify(obj))
  } catch {
    return {}
  }
}

function safeStringify(data) {
  try {
    return JSON.stringify(data ?? null, null, 2)
  } catch {
    return ''
  }
}

/** 双击进入编辑，失焦保存并恢复展示；Esc 取消 */
function DblClickEdit({
  className,
  value,
  placeholder,
  multiline,
  emptyLabel,
  onCommit,
  formatDisplay,
  displayAs = 'p',
}) {
  const [editing, setEditing] = useState(false)
  const [local, setLocal] = useState('')
  const taRef = useRef(null)

  useEffect(() => {
    if (!editing) setLocal(String(value ?? ''))
  }, [value, editing])

  useEffect(() => {
    if (editing && taRef.current) {
      taRef.current.focus()
      try {
        taRef.current.select()
      } catch {
        /* ignore */
      }
    }
  }, [editing])

  const rawStr = String(value ?? '')
  const displayStr = formatDisplay ? formatDisplay(rawStr) : rawStr
  const showMissing = !String(displayStr ?? '').trim()

  if (!onCommit) {
    const Tag = displayAs === 'inline' ? 'span' : 'p'
    return (
      <Tag className={className}>
        {showMissing ? <span className="outline-missing">{emptyLabel || '（未填写）'}</span> : displayStr}
      </Tag>
    )
  }

  const wrapCls = displayAs === 'inline' ? 'outline-dbl-target outline-dbl-inline' : 'outline-dbl-target'

  if (!editing) {
    const Tag = displayAs === 'inline' ? 'span' : 'p'
    const Wrapper = displayAs === 'inline' ? 'span' : 'div'
    return (
      <Wrapper
        className={wrapCls}
        onDoubleClick={(e) => {
          e.preventDefault()
          setLocal(rawStr)
          setEditing(true)
        }}
        title="双击编辑"
        role="presentation"
      >
        <Tag className={className}>
          {showMissing ? <span className="outline-missing">{emptyLabel || '（未填写）'}</span> : displayStr}
        </Tag>
      </Wrapper>
    )
  }

  const rows = multiline
    ? Math.min(16, Math.max(3, Math.ceil((local || '').length / 48) || 3))
    : 2
  return (
    <textarea
      ref={taRef}
      className={`${className} outline-field-edit outline-field-edit--active${displayAs === 'inline' ? ' outline-field-edit--block' : ''}`.trim()}
      rows={rows}
      value={local}
      placeholder={placeholder || ''}
      spellCheck={false}
      onChange={(e) => setLocal(e.target.value)}
      onBlur={() => {
        setEditing(false)
        if (local !== rawStr) onCommit(local)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          setLocal(rawStr)
          setEditing(false)
        }
      }}
    />
  )
}

/** 焦点离开整块表单时保存（用于多字段内联编辑） */
function BlurSaveForm({ className, children, onSave }) {
  const ref = useRef(null)
  return (
    <div
      ref={ref}
      className={className}
      onBlur={(e) => {
        const t = e.relatedTarget
        if (ref.current && t && ref.current.contains(t)) return
        onSave()
      }}
    >
      {children}
    </div>
  )
}

function StoryObjectView({ story, editable, onCommitKey }) {
  if (!story || typeof story !== 'object' || Array.isArray(story)) return null
  const order = ['起点', '推动', '核心阻碍', '终局变化', '代价', '完美结局画面']
  const entries = []
  order.forEach((k) => {
    const v = story?.[k]
    if (hasText(v)) entries.push([k, v])
  })
  Object.entries(story).forEach(([k, v]) => {
    if (order.includes(k)) return
    if (hasText(v)) entries.push([k, v])
  })
  if (entries.length === 0) return null
  return (
    <div className="outline-story-obj">
      {entries.map(([k, v]) => (
        <div key={k} className="outline-story-row">
          <span className="outline-story-key">{k}</span>
          {editable && onCommitKey ? (
            <DblClickEdit
              className="outline-story-val"
              multiline
              value={typeof v === 'object' ? safeStringify(v) : String(v ?? '')}
              emptyLabel="（空）"
              onCommit={(s) => {
                let out = s
                if (typeof v === 'object' && v !== null) {
                  try {
                    const j = JSON.parse(s)
                    if (j && typeof j === 'object') out = j
                  } catch {
                    out = s
                  }
                } else {
                  try {
                    const j = JSON.parse(s)
                    if (j && typeof j === 'object' && !Array.isArray(j)) out = j
                  } catch {
                    out = s
                  }
                }
                onCommitKey(k, out)
              }}
            />
          ) : (
            <span className="outline-story-val">{renderMaybeObject(v)}</span>
          )}
        </div>
      ))}
    </div>
  )
}

const FUNCTION_TAG_PALETTE = {
  全局人物: '#7ab6ff',
  情绪人物: '#ff9eb1',
  困境人物: '#ff8b73',
  方法人物: '#8ee09a',
  冲突人物: '#ffa64d',
  伪装人物: '#c488ff',
  任务人物: '#ffd166',
  背景人物: '#9aa5b1',
}

const DESIRE_TIER_PALETTE = {
  生存欲: '#ff9eb1',
  贪欲: '#ffb86b',
  色欲: '#c488ff',
  个欲: '#7ab6ff',
  奢欲: '#ffd166',
}

function desireTierColor(tier) {
  const key = String(tier || '').trim()
  if (!key) return null
  for (const [name, color] of Object.entries(DESIRE_TIER_PALETTE)) {
    if (key.includes(name)) return color
  }
  return '#8ab7ff'
}

function FunctionTagChips({ tags }) {
  const list = Array.isArray(tags) ? tags.filter(Boolean) : []
  if (list.length === 0) return null
  return (
    <span className="fn-tag-chips">
      {list.map((t, i) => (
        <span
          key={i}
          className="fn-tag-chip"
          style={{ background: (FUNCTION_TAG_PALETTE[t] || '#8ab7ff') + '33', color: FUNCTION_TAG_PALETTE[t] || '#8ab7ff' }}
        >
          {t}
        </span>
      ))}
    </span>
  )
}

function DesireBadge({ tier }) {
  const color = desireTierColor(tier)
  if (!color) return null
  return (
    <span
      className="desire-badge"
      style={{
        color,
        background: color + '24',
        borderColor: color + '55',
      }}
    >
      {tier}
    </span>
  )
}

function _volumeFieldFillRate(data) {
  if (!data || typeof data !== 'object') return 0
  const filled = VOLUME_REQUIRED_FIELDS.filter((k) => hasText(data[k])).length
  return filled / VOLUME_REQUIRED_FIELDS.length
}

function _powerSystemCompleteness(sys) {
  if (!sys || typeof sys !== 'object') return 0
  const levels = Array.isArray(sys.等级列表) ? sys.等级列表 : []
  if (levels.length === 0) return 0
  const coreFilled = levels.filter((lv) => hasText(lv?.核心能力)).length
  const stepFilled = levels.filter((lv) => hasText(lv?.进阶条件)).length
  const base = (coreFilled + stepFilled) / (levels.length * 2)
  const nameBonus = hasText(sys.名称) ? 0.2 : 0
  return Math.min(1, base * 0.8 + nameBonus)
}

function OverviewChips({ info, volumes }) {
  const items = []
  if (info.类型) items.push({ label: '类型', value: info.类型, accent: '#7ab6ff' })
  if (info.总章节数) items.push({ label: '总章节', value: `${info.总章节数} 章`, accent: '#ffb86b' })
  const volKeys = volumes ? Object.keys(volumes) : []
  if (volKeys.length > 0) items.push({ label: '卷数', value: `${volKeys.length} 卷`, accent: '#8ee09a' })
  if (info.主题) items.push({ label: '主题', value: info.主题, accent: '#c488ff', wide: true })
  if (items.length === 0) return null
  return (
    <div className="outline-chip-row">
      {items.map((it, i) => (
        <div key={i} className={`outline-chip ${it.wide ? 'wide' : ''}`} style={{ borderColor: it.accent + '55' }}>
          <span className="outline-chip-label" style={{ color: it.accent }}>{it.label}</span>
          <span className="outline-chip-value">{it.value}</span>
        </div>
      ))}
    </div>
  )
}

function SectionTitle({ icon, title, subtitle, action }) {
  return (
    <div className="outline-sec-head">
      <span className="outline-sec-icon" aria-hidden>{icon}</span>
      <div className="outline-sec-head-main">
        <h3 className="outline-sec-title">{title}</h3>
        {subtitle && <p className="outline-sec-sub">{subtitle}</p>}
      </div>
      {action ? <div className="outline-sec-action">{action}</div> : null}
    </div>
  )
}

function _HealthCollapsible({ items }) {
  const [open, setOpen] = useState(true)
  if (items.length === 0) {
    return (
      <div className="outline-health-ok">
        <span className="outline-health-ok-icon">✓</span>
        所有必填字段均已就位，结构一致性未发现异常。
      </div>
    )
  }
  const errCount = items.filter((i) => i.level === 'error').length
  const warnCount = items.length - errCount
  return (
    <div className={`outline-health-wrap ${open ? 'open' : ''}`}>
      <button type="button" className="outline-health-toggle" onClick={() => setOpen(v => !v)}>
        <span className="outline-health-pill">
          {errCount > 0 && <span className="outline-health-pill-err">{errCount} 严重</span>}
          {warnCount > 0 && <span className="outline-health-pill-warn">{warnCount} 提示</span>}
        </span>
        <span className="outline-health-toggle-text">
          大纲健康检查
        </span>
        <span className="outline-health-arrow">{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <ul className="outline-health-list">
          {items.map((r, i) => (
            <li key={i} className={`outline-health-item ${r.level}`}>
              <span className="outline-health-dot" />
              {r.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function CharAvatar({ name, accent }) {
  const label = String(name || '').trim().slice(0, 1) || '?'
  return (
    <span className="char-avatar" style={{ background: `linear-gradient(135deg, ${accent}44, ${accent}22)`, color: accent, borderColor: accent + '55' }}>
      {label}
    </span>
  )
}

function PowerSystemEditForm({ draft, setDraft }) {
  const levels = Array.isArray(draft?.等级列表) ? draft.等级列表 : []
  const setTop = (key, val) => setDraft((d) => ({ ...d, [key]: val }))
  const setLv = (i, key, val) => setDraft((d) => {
    const arr = [...(Array.isArray(d.等级列表) ? d.等级列表 : [])]
    const row = { ...(arr[i] || {}) }
    row[key] = val
    arr[i] = row
    return { ...d, 等级列表: arr }
  })
  const addLevel = () => setDraft((d) => ({
    ...d,
    等级列表: [...(Array.isArray(d.等级列表) ? d.等级列表 : []), { 等级名: '', 核心能力: '', 进阶条件: '', 跨级战斗: '' }],
  }))
  const removeLevel = (i) => setDraft((d) => {
    const arr = [...(Array.isArray(d.等级列表) ? d.等级列表 : [])]
    arr.splice(i, 1)
    return { ...d, 等级列表: arr }
  })
  return (
    <div className="outline-inline-form outline-power-form">
      <div className="outline-power-meta-row">
        <label className="outline-inline-field">
          <span className="outline-inline-label">体系名称</span>
          <input value={String(draft?.名称 ?? '')} onChange={(e) => setTop('名称', e.target.value)} />
        </label>
        <label className="outline-inline-field">
          <span className="outline-inline-label">来源</span>
          <input value={String(draft?.来源 ?? '')} onChange={(e) => setTop('来源', e.target.value)} />
        </label>
      </div>
      <label className="outline-inline-field outline-inline-field--block">
        <span className="outline-inline-label">通用限制</span>
        <textarea rows={2} value={String(draft?.通用限制 ?? '')} onChange={(e) => setTop('通用限制', e.target.value)} />
      </label>
      <div className="outline-inline-subhead">等级列表</div>
      {levels.map((lv, i) => (
        <div key={i} className="outline-level-card">
          <div className="outline-level-card-toolbar">
            <span className="outline-level-card-title">等级 {i + 1}</span>
            <button type="button" className="outline-level-remove-btn" onClick={() => removeLevel(i)}>移除</button>
          </div>
          <label className="outline-inline-field outline-inline-field--block">
            <span className="outline-inline-label">等级名</span>
            <input placeholder="如：筑基" value={String(lv?.等级名 ?? '')} onChange={(e) => setLv(i, '等级名', e.target.value)} />
          </label>
          <div className="outline-level-pair">
            <label className="outline-inline-field outline-inline-field--block">
              <span className="outline-inline-label">核心能力</span>
              <textarea rows={2} placeholder="简述" value={String(lv?.核心能力 ?? '')} onChange={(e) => setLv(i, '核心能力', e.target.value)} />
            </label>
            <label className="outline-inline-field outline-inline-field--block">
              <span className="outline-inline-label">进阶条件</span>
              <textarea rows={2} placeholder="简述" value={String(lv?.进阶条件 ?? '')} onChange={(e) => setLv(i, '进阶条件', e.target.value)} />
            </label>
          </div>
          <label className="outline-inline-field outline-inline-field--block">
            <span className="outline-inline-label">跨级战斗</span>
            <textarea rows={2} placeholder="可选" value={String(lv?.跨级战斗 ?? '')} onChange={(e) => setLv(i, '跨级战斗', e.target.value)} />
          </label>
        </div>
      ))}
      <button type="button" className="btn-ghost outline-inline-add" onClick={addLevel}>+ 添加等级</button>
    </div>
  )
}

function VolumeEditForm({ draft, setDraft }) {
  const primary = ['对应章节', '主欲望层']
  const rest = VOLUME_REQUIRED_FIELDS.filter((f) => !primary.includes(f))
  return (
    <div className="outline-inline-form outline-vol-form">
      <div className="outline-vol-meta-row">
        {primary.map((field) => (
          <label key={field} className="outline-inline-field outline-inline-field--block">
            <span className="outline-inline-label">{field}</span>
            <textarea
              rows={2}
              value={String(draft?.[field] ?? '')}
              onChange={(e) => setDraft((d) => ({ ...d, [field]: e.target.value }))}
            />
          </label>
        ))}
      </div>
      {rest.map((field) => (
        <label key={field} className="outline-inline-field outline-inline-field--block">
          <span className="outline-inline-label">{field}</span>
          <textarea
            rows={field === '本卷故事' ? 5 : 3}
            value={String(draft?.[field] ?? '')}
            onChange={(e) => setDraft((d) => ({ ...d, [field]: e.target.value }))}
          />
        </label>
      ))}
    </div>
  )
}

function ProtagonistEditForm({ draft, setDraft }) {
  const init = draft?.初始状态 && typeof draft.初始状态 === 'object' ? draft.初始状态 : {}
  const fin = draft?.设定终态 && typeof draft.设定终态 === 'object' ? draft.设定终态 : {}
  const setInit = (k, v) => setDraft((d) => ({
    ...d,
    初始状态: { ...(typeof d.初始状态 === 'object' && d.初始状态 ? d.初始状态 : {}), [k]: v },
  }))
  const setFin = (k, v) => setDraft((d) => ({
    ...d,
    设定终态: { ...(typeof d.设定终态 === 'object' && d.设定终态 ? d.设定终态 : {}), [k]: v },
  }))
  const tagsStr = Array.isArray(draft?.功能标签) ? draft.功能标签.join('、') : String(draft?.功能标签 ?? '')
  return (
    <div className="outline-inline-form outline-char-form">
      <div className="outline-char-section">
        <div className="outline-inline-subhead">基础</div>
        <label className="outline-inline-field outline-inline-field--block"><span className="outline-inline-label">姓名</span><input value={String(draft?.姓名 ?? '')} onChange={(e) => setDraft((d) => ({ ...d, 姓名: e.target.value }))} /></label>
        <label className="outline-inline-field outline-inline-field--block"><span className="outline-inline-label">功能标签（顿号分隔）</span><input value={tagsStr} onChange={(e) => setDraft((d) => ({ ...d, 功能标签: e.target.value.split(/[、,，]/).map((x) => x.trim()).filter(Boolean) }))} /></label>
      </div>
      <div className="outline-char-section">
        <div className="outline-inline-subhead">能力与路线</div>
        <label className="outline-inline-field outline-inline-field--block"><span className="outline-inline-label">核心能力</span><textarea rows={2} value={String(draft?.核心能力 ?? '')} onChange={(e) => setDraft((d) => ({ ...d, 核心能力: e.target.value }))} /></label>
        <label className="outline-inline-field outline-inline-field--block"><span className="outline-inline-label">动机</span><textarea rows={2} value={String(draft?.动机 ?? '')} onChange={(e) => setDraft((d) => ({ ...d, 动机: e.target.value }))} /></label>
        <label className="outline-inline-field outline-inline-field--block"><span className="outline-inline-label">性格</span><textarea rows={2} value={String(draft?.性格 ?? '')} onChange={(e) => setDraft((d) => ({ ...d, 性格: e.target.value }))} /></label>
        <label className="outline-inline-field outline-inline-field--block"><span className="outline-inline-label">等级路线</span><textarea rows={2} value={String(draft?.等级路线 ?? '')} onChange={(e) => setDraft((d) => ({ ...d, 等级路线: e.target.value }))} /></label>
      </div>
      <div className="outline-char-section">
        <div className="outline-inline-subhead">初始状态</div>
        <div className="outline-char-mini-grid">
          {['身份', '等级', '处境', '已知能力'].map((k) => (
            <label key={k} className="outline-inline-field"><span className="outline-inline-label">{k}</span><input value={String(init[k] ?? '')} onChange={(e) => setInit(k, e.target.value)} /></label>
          ))}
        </div>
      </div>
      <div className="outline-char-section">
        <div className="outline-inline-subhead">设定终态</div>
        <div className="outline-char-mini-grid">
          <label className="outline-inline-field"><span className="outline-inline-label">身份</span><input value={String(fin.身份 ?? '')} onChange={(e) => setFin('身份', e.target.value)} /></label>
          <label className="outline-inline-field"><span className="outline-inline-label">等级</span><input value={String(fin.等级 ?? '')} onChange={(e) => setFin('等级', e.target.value)} /></label>
        </div>
      </div>
    </div>
  )
}

function SupportEditForm({ draft, setDraft }) {
  const tagsStr = Array.isArray(draft?.功能标签) ? draft.功能标签.join('、') : String(draft?.功能标签 ?? '')
  return (
    <div className="outline-inline-form outline-char-form">
      <div className="outline-char-section">
        <div className="outline-inline-subhead">配角</div>
        <label className="outline-inline-field outline-inline-field--block"><span className="outline-inline-label">姓名</span><input value={String(draft?.姓名 ?? '')} onChange={(e) => setDraft((d) => ({ ...d, 姓名: e.target.value }))} /></label>
        <label className="outline-inline-field outline-inline-field--block"><span className="outline-inline-label">功能标签（顿号分隔）</span><input value={tagsStr} onChange={(e) => setDraft((d) => ({ ...d, 功能标签: e.target.value.split(/[、,，]/).map((x) => x.trim()).filter(Boolean) }))} /></label>
      </div>
      <div className="outline-char-section">
        <label className="outline-inline-field outline-inline-field--block"><span className="outline-inline-label">与主角关系</span><textarea rows={2} value={String(draft?.与主角关系 ?? '')} onChange={(e) => setDraft((d) => ({ ...d, 与主角关系: e.target.value }))} /></label>
        <label className="outline-inline-field outline-inline-field--block"><span className="outline-inline-label">基础设定</span><textarea rows={3} value={String(draft?.基础设定 ?? '')} onChange={(e) => setDraft((d) => ({ ...d, 基础设定: e.target.value }))} /></label>
      </div>
    </div>
  )
}

function RomanceTargetEditForm({ draft, setDraft }) {
  return (
    <div className="outline-inline-form outline-char-form">
      <div className="outline-char-section">
        <div className="outline-inline-subhead">感情对象</div>
        <label className="outline-inline-field outline-inline-field--block"><span className="outline-inline-label">姓名</span><input value={String(draft?.姓名 ?? '')} onChange={(e) => setDraft((d) => ({ ...d, 姓名: e.target.value }))} /></label>
        <label className="outline-inline-field outline-inline-field--block"><span className="outline-inline-label">与主角关系发展</span><textarea rows={4} value={String(draft?.与主角关系发展 ?? '')} onChange={(e) => setDraft((d) => ({ ...d, 与主角关系发展: e.target.value }))} /></label>
      </div>
    </div>
  )
}

export default function OutlineDraftViewer({
  outline,
  onOutlineChange,
  blockActions = null,
  previewMode = 'draft',
}) {
  const editable = typeof onOutlineChange === 'function'
  const blkAct = blockActions && typeof blockActions === 'object' ? blockActions : null
  const pickBlockAction = (key) => (blkAct?.[key] ? blkAct[key] : null)

  const commit = useCallback((mutator) => {
    if (!onOutlineChange || !outline) return
    const next = deepClone(outline)
    mutator(next)
    onOutlineChange(next)
  }, [outline, onOutlineChange])

  const [editingTitle, setEditingTitle] = useState(false)
  const [titleLocal, setTitleLocal] = useState('')
  const [desireBlockEditing, setDesireBlockEditing] = useState(false)
  const [desireLocal, setDesireLocal] = useState('')
  const [powerEditIdx, setPowerEditIdx] = useState(null)
  const [powerDraft, setPowerDraft] = useState(null)
  const [volEditKey, setVolEditKey] = useState(null)
  const [volDraft, setVolDraft] = useState(null)
  const [charEdit, setCharEdit] = useState(null)
  const [charDraft, setCharDraft] = useState(null)
  const [romRowEdit, setRomRowEdit] = useState(null)
  const [romRowDraft, setRomRowDraft] = useState(null)

  useEffect(() => {
    if (!outline) return
    if (!editingTitle) setTitleLocal(String((outline.小说信息 || {}).书名 || ''))
  }, [outline, outline?.小说信息?.书名, editingTitle])

  useEffect(() => {
    if (!outline) return
    if (desireBlockEditing) return
    const sk = outline.叙事骨架 || {}
    const e = sk.读者欲望入口
    const parts = Array.isArray(e)
      ? e.map((x) => String(x || '').trim()).filter(Boolean)
      : String(e || '').trim() ? [String(e)] : []
    setDesireLocal(parts.join('\n'))
  }, [outline, desireBlockEditing])

  if (!outline) {
    const emptyTitle = previewMode === 'novel' ? '大纲尚未加载' : '等待大纲生成…'
    const emptyHint = previewMode === 'novel'
      ? '请切换标签后重试；也可使用各块「AI 填写 ✦」开始补全。'
      : '点击左侧「发送」后，结构化大纲会在这里实时更新。'
    return (
      <div className="outline-preview outline-draft-preview outline-preview-empty">
        <div className="outline-hero outline-hero-empty">
          <div>
            <h2>{emptyTitle}</h2>
            <p>{emptyHint}</p>
          </div>
        </div>
      </div>
    )
  }

  const info = outline.小说信息 || {}
  const skeleton = outline.叙事骨架 || {}
  const chars = outline.核心人物 || {}
  const volumes = outline.卷结构 || {}
  const volumeEntries = Object.entries(volumes)
  const romance = outline.感情线 || {}
  const worldBackground = (outline.世界背景 && typeof outline.世界背景 === 'object' && !Array.isArray(outline.世界背景))
    ? outline.世界背景
    : {}
  const worldKeys = ['世界运行规则', '核心矛盾来源', '硬限制与代价', '认知层级']

  const cheatSetting = outline.金手指设置 || outline.系统设置
  const cheatName = String(cheatSetting?.名称 ?? cheatSetting?.类型 ?? '').trim()
  const cheatAction = String(cheatSetting?.作用 ?? cheatSetting?.触发与交互 ?? '').trim()
  const rawLimits = cheatSetting?.使用限制 ?? cheatSetting?.硬限制 ?? ''
  const cheatLimits = Array.isArray(rawLimits)
    ? rawLimits.map((x) => String(x).trim()).filter(Boolean).join('；')
    : String(rawLimits ?? '').trim()

  const skeletonEntry = skeleton?.读者欲望入口
  const desireEntries = Array.isArray(skeletonEntry)
    ? skeletonEntry.filter((x) => String(x || '').trim())
    : String(skeletonEntry || '').trim()
      ? [String(skeletonEntry)]
      : []
  const desireText = desireEntries.join('\n')

  const protagonist = chars.主角 || {}
  const supports = Array.isArray(chars.核心配角) ? chars.核心配角 : []

  return (
    <div className="outline-preview outline-draft-preview">
      <div className="outline-hero">
        <div className="outline-hero-main">
          <div className="outline-hero-title-row">
            <span className="outline-hero-kicker">outline_agent · 最终大纲</span>
            {editable && editingTitle ? (
              <input
                className="outline-hero-title outline-field-edit outline-field-edit--active"
                value={titleLocal}
                onChange={(e) => setTitleLocal(e.target.value)}
                onBlur={() => {
                  setEditingTitle(false)
                  const cur = String((outline.小说信息 || {}).书名 || '')
                  if (titleLocal !== cur) {
                    commit((n) => {
                      n.小说信息 = { ...(n.小说信息 || {}), 书名: titleLocal }
                    })
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setTitleLocal(String((outline.小说信息 || {}).书名 || ''))
                    setEditingTitle(false)
                  }
                }}
              />
            ) : (
              <div
                className={`outline-hero-title-hit ${editable ? 'outline-dbl-target' : ''}`.trim()}
                onDoubleClick={editable ? (e) => { e.preventDefault(); setEditingTitle(true) } : undefined}
                title={editable ? '双击编辑书名' : undefined}
                role="presentation"
              >
                <h2 className="outline-hero-title">
                  {info.书名 ? `《${info.书名}》` : '草案 · 未命名'}
                </h2>
              </div>
            )}
          </div>
          <OverviewChips info={info} volumes={volumes} />
        </div>
      </div>

      {/* 保留健康检查作为“字段缺失提示”，不展示任何进度/完善度评分
      {healthReport.length > 0 && (
        <section className="outline-section">
          <SectionTitle icon="!" title="字段缺失提示" subtitle="仅提示缺字段/一致性风险，不计算评分" />
          <ul className="outline-health-list">
            {healthReport.map((r, i) => (
              <li key={i} className={`outline-health-item ${r.level}`}>
                <span className="outline-health-dot" />
                {r.text}
              </li>
            ))}
          </ul>
        </section>
      )} */}

      <section className="outline-section">
        <SectionTitle icon="⬡" title="小说信息" subtitle="书名 · 类型 · 主题 · 总章节数" action={pickBlockAction('basic')} />
        <div className="outline-kv-grid">
          <div className="outline-kv-card">
            <div className="outline-kv-title">书名</div>
            <DblClickEdit
              className="outline-kv-body"
              value={String(info.书名 ?? '')}
              emptyLabel="（未填写）"
              onCommit={editable ? ((s) => commit((n) => {
                n.小说信息 = { ...(n.小说信息 || {}), 书名: s }
              })) : undefined}
            />
          </div>
          <div className="outline-kv-card">
            <div className="outline-kv-title">类型</div>
            <DblClickEdit
              className="outline-kv-body"
              value={String(info.类型 ?? '')}
              emptyLabel="（未填写）"
              onCommit={editable ? ((s) => commit((n) => {
                n.小说信息 = { ...(n.小说信息 || {}), 类型: s }
              })) : undefined}
            />
          </div>
          <div className="outline-kv-card">
            <div className="outline-kv-title">主题</div>
            <DblClickEdit
              className="outline-kv-body"
              value={String(info.主题 ?? '')}
              emptyLabel="（未填写）"
              onCommit={editable ? ((s) => commit((n) => {
                n.小说信息 = { ...(n.小说信息 || {}), 主题: s }
              })) : undefined}
            />
          </div>
          <div className="outline-kv-card">
            <div className="outline-kv-title">总章节数</div>
            <DblClickEdit
              className="outline-kv-body"
              value={String(Number(info.总章节数) > 0 ? Number(info.总章节数) : '')}
              placeholder="填写整数章数"
              emptyLabel="（未填写）"
              formatDisplay={(raw) => {
                const n = parseInt(String(raw).replace(/\D/g, ''), 10)
                return Number.isFinite(n) && n > 0 ? `${n} 章` : ''
              }}
              onCommit={editable ? ((s) => {
                const digits = String(s).replace(/\D/g, '')
                const num = digits ? parseInt(digits, 10) : 0
                commit((n) => {
                  n.小说信息 = { ...(n.小说信息 || {}), 总章节数: Number.isFinite(num) ? num : 0 }
                })
              }) : undefined}
            />
          </div>
        </div>
      </section>

      <section className="outline-section">
        <SectionTitle icon="⬡" title="叙事骨架" subtitle="结构模型 · 读者欲望入口 · 选型依据" />
        <div className="outline-kv-grid">
          <div className="outline-kv-card">
            <div className="outline-kv-title">结构模型</div>
            <DblClickEdit
              className="outline-kv-body"
              value={String(skeleton.结构模型 ?? '')}
              emptyLabel="（未填写）"
              onCommit={editable ? ((s) => commit((n) => {
                n.叙事骨架 = { ...(n.叙事骨架 || {}), 结构模型: s }
              })) : undefined}
            />
          </div>
          <div className="outline-kv-card">
            <div className="outline-kv-title">读者欲望入口</div>
            {editable && desireBlockEditing ? (
              <textarea
                className="outline-kv-body outline-field-edit outline-field-edit--active"
                rows={Math.min(12, Math.max(4, Math.ceil(desireLocal.length / 40) || 4))}
                value={desireLocal}
                placeholder="每行一条"
                spellCheck={false}
                onChange={(e) => setDesireLocal(e.target.value)}
                onBlur={() => {
                  setDesireBlockEditing(false)
                  const lines = desireLocal.split('\n').map((x) => x.trim()).filter(Boolean)
                  const cur = desireText
                  if (desireLocal !== cur) {
                    commit((n) => {
                      n.叙事骨架 = { ...(n.叙事骨架 || {}), 读者欲望入口: lines }
                    })
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setDesireLocal(desireText)
                    setDesireBlockEditing(false)
                  }
                }}
              />
            ) : (
              <div
                className={editable ? 'outline-dbl-target' : undefined}
                onDoubleClick={editable ? (ev) => {
                  ev.preventDefault()
                  setDesireLocal(desireText)
                  setDesireBlockEditing(true)
                } : undefined}
                title={editable ? '双击编辑（每行一条）' : undefined}
                role="presentation"
              >
                {desireEntries.length > 0 ? (
                  <ul className="outline-desire-list">
                    {desireEntries.map((d, i) => <li key={i}>{d}</li>)}
                  </ul>
                ) : (
                  <p className="outline-kv-body"><span className="outline-missing">（未填写）</span></p>
                )}
              </div>
            )}
          </div>
          <div className="outline-kv-card">
            <div className="outline-kv-title">选型依据</div>
            <DblClickEdit
              className="outline-kv-body"
              value={String(skeleton.选型依据 ?? '')}
              emptyLabel="（未填写）"
              onCommit={editable ? ((s) => commit((n) => {
                n.叙事骨架 = { ...(n.叙事骨架 || {}), 选型依据: s }
              })) : undefined}
            />
          </div>
        </div>
      </section>

      <section className="outline-section outline-star-section">
        <SectionTitle icon="✦" title="全书故事" subtitle="主角一生的路径结果：起点 → 推动 → 阻碍 → 终局代价" />
        {hasText(outline.全书故事) ? (
          typeof outline.全书故事 === 'object' && !Array.isArray(outline.全书故事) ? (
            <StoryObjectView
              story={outline.全书故事}
              editable={editable}
              onCommitKey={
                editable
                  ? (key, val) => commit((n) => {
                      const cur = n.全书故事 && typeof n.全书故事 === 'object' && !Array.isArray(n.全书故事) ? n.全书故事 : {}
                      n.全书故事 = { ...cur, [key]: val }
                    })
                  : undefined
              }
            />
          ) : (
            <DblClickEdit
              className="outline-text outline-star-text"
              multiline
              value={String(outline.全书故事)}
              onCommit={editable ? ((s) => commit((n) => { n.全书故事 = s })) : undefined}
            />
          )
        ) : editable ? (
          <DblClickEdit
            className="outline-text outline-missing"
            multiline
            value=""
            emptyLabel="尚未建立全书因果句（起点局面 → 核心推动 → 核心阻碍 → 终局变化/代价）。这是 outline_agent 的核心职责 1。双击填写。"
            placeholder="在此填写全书故事…"
            onCommit={(s) => {
              if (s.trim()) commit((n) => { n.全书故事 = s })
            }}
          />
        ) : (
          <p className="outline-text outline-missing">
            尚未建立全书因果句（起点局面 → 核心推动 → 核心阻碍 → 终局变化/代价）。这是 outline_agent 的核心职责 1。
          </p>
        )}
      </section>

      <section className="outline-section outline-star-section">
        <SectionTitle icon="◎" title="完美结局画面" subtitle="终局必须可被感官想象；全书故事最后一段要落到此画面" />
        {hasText(outline.完美结局画面) ? (
          typeof outline.完美结局画面 === 'object' && outline.完美结局画面 !== null && !Array.isArray(outline.完美结局画面) ? (
            <StoryObjectView
              story={outline.完美结局画面}
              editable={editable}
              onCommitKey={
                editable
                  ? (key, val) => commit((n) => {
                      const cur = n.完美结局画面 && typeof n.完美结局画面 === 'object' && !Array.isArray(n.完美结局画面) ? n.完美结局画面 : {}
                      n.完美结局画面 = { ...cur, [key]: val }
                    })
                  : undefined
              }
            />
          ) : (
            <DblClickEdit
              className="outline-text outline-star-text outline-ending-text"
              multiline
              value={String(outline.完美结局画面)}
              onCommit={editable ? ((s) => commit((n) => { n.完美结局画面 = s })) : undefined}
            />
          )
        ) : editable ? (
          <DblClickEdit
            className="outline-text outline-missing"
            multiline
            value=""
            emptyLabel="（未填写）"
            placeholder="双击填写完美结局画面"
            onCommit={(s) => commit((n) => { n.完美结局画面 = s })}
          />
        ) : (
          <p className="outline-text outline-missing">（未填写）</p>
        )}
      </section>

      <section className="outline-section">
        <SectionTitle icon="◈" title="世界背景" subtitle="运行规则 · 矛盾来源 · 硬限制 · 认知层级" />
        <div className="outline-kv-grid">
          {worldKeys.map((k) => (
            <div key={k} className="outline-kv-card">
              <div className="outline-kv-title">{k}</div>
              <DblClickEdit
                className="outline-kv-body"
                value={String(worldBackground?.[k] ?? '')}
                emptyLabel="（未填写）"
                onCommit={editable ? ((s) => commit((n) => {
                  n.世界背景 = { ...(typeof n.世界背景 === 'object' && n.世界背景 && !Array.isArray(n.世界背景) ? n.世界背景 : {}), [k]: s }
                })) : undefined}
              />
            </div>
          ))}
        </div>
      </section>

      <section className="outline-section">
        <SectionTitle icon="⚙" title="金手指设置" subtitle="名称 · 作用 · 使用限制（含代价）" action={pickBlockAction('cheat')} />
        <div className="outline-cheat-grid">
          <div className="outline-cheat-card">
            <div className="outline-kv-title">名称</div>
            <DblClickEdit
              className="outline-kv-body"
              value={cheatName}
              emptyLabel="（未填写）"
              onCommit={editable ? ((s) => commit((n) => {
                const nextCheat = { ...(n.金手指设置 || n.系统设置 || {}), 名称: s }
                n.金手指设置 = nextCheat
                delete n.系统设置
              })) : undefined}
            />
          </div>
          <div className="outline-cheat-card">
            <div className="outline-kv-title">作用</div>
            <DblClickEdit
              className="outline-kv-body"
              value={cheatAction}
              emptyLabel="（未填写）"
              onCommit={editable ? ((s) => commit((n) => {
                const base = { ...(n.金手指设置 || n.系统设置 || {}), 作用: s }
                n.金手指设置 = base
                delete n.系统设置
              })) : undefined}
            />
          </div>
          <div className="outline-cheat-card">
            <div className="outline-kv-title">使用限制</div>
            <DblClickEdit
              className="outline-kv-body"
              value={cheatLimits}
              emptyLabel="（未填写）"
              onCommit={editable ? ((s) => commit((n) => {
                const base = { ...(n.金手指设置 || n.系统设置 || {}), 使用限制: s }
                n.金手指设置 = base
                delete n.系统设置
              })) : undefined}
            />
          </div>
        </div>
      </section>

      <section className="outline-section">
        <SectionTitle icon="⚡" title="力量体系" subtitle="每体系含等级列表：能力 / 进阶 / 跨级" action={pickBlockAction('power')} />
        {Array.isArray(outline.力量体系) && outline.力量体系.length > 0 ? (
          outline.力量体系.map((sys, i) => (
            <div key={i} className="outline-dbl-power-wrap">
              {editable && powerEditIdx === i ? (
                <BlurSaveForm
                  className="outline-power-edit-shell"
                  onSave={() => {
                    commit((n) => {
                      const arr = Array.isArray(n.力量体系) ? [...n.力量体系] : []
                      arr[i] = deepClone(powerDraft || {})
                      n.力量体系 = arr
                    })
                    setPowerEditIdx(null)
                    setPowerDraft(null)
                  }}
                >
                  <PowerSystemEditForm draft={powerDraft || {}} setDraft={setPowerDraft} />
                </BlurSaveForm>
              ) : (
                <div
                  className={editable ? 'outline-dbl-target outline-dbl-power' : undefined}
                  onDoubleClick={editable ? () => {
                    setPowerEditIdx(i)
                    setPowerDraft(deepClone(sys || {}))
                  } : undefined}
                  title={editable ? '双击编辑本力量体系' : undefined}
                  role="presentation"
                >
                  <PowerSystem sys={sys} />
                </div>
              )}
            </div>
          ))
        ) : (
          <p className="outline-text outline-missing">（尚未填写力量体系）</p>
        )}
        {editable && (!Array.isArray(outline.力量体系) || outline.力量体系.length === 0) && (
          <button
            type="button"
            className="btn-ghost outline-inline-add"
            onClick={() => {
              commit((n) => {
                n.力量体系 = [{ 名称: '', 来源: '', 通用限制: '', 等级列表: [] }]
              })
              setPowerEditIdx(0)
              setPowerDraft({ 名称: '', 来源: '', 通用限制: '', 等级列表: [] })
            }}
          >
            + 添加力量体系
          </button>
        )}
      </section>

      <section className="outline-section">
        <SectionTitle icon="◇" title="核心人物" subtitle="主角须含功能标签与等级路线；配角须含姓名与标签" action={pickBlockAction('characters')} />
        {editable && charEdit === 'hero' ? (
          <BlurSaveForm
            className="outline-char-edit-shell"
            onSave={() => {
              commit((n) => {
                n.核心人物 = { ...(typeof n.核心人物 === 'object' && n.核心人物 ? n.核心人物 : {}), 主角: deepClone(charDraft || {}) }
              })
              setCharEdit(null)
              setCharDraft(null)
            }}
          >
            <ProtagonistEditForm draft={charDraft || {}} setDraft={setCharDraft} />
          </BlurSaveForm>
        ) : Object.keys(protagonist).length > 0 ? (
          <div
            className={`char-item char-item-hero ${editable ? 'outline-dbl-target' : ''}`.trim()}
            onDoubleClick={editable ? () => {
              setCharEdit('hero')
              setCharDraft(deepClone(protagonist))
            } : undefined}
            title={editable ? '双击编辑主角' : undefined}
            role="presentation"
          >
            <div className="char-item-head">
              <CharAvatar name={protagonist.姓名 || '主'} accent="#7ab6ff" />
              <strong>
                主角{protagonist.姓名 ? `·${protagonist.姓名}` : ''}
              </strong>
              <FunctionTagChips tags={protagonist.功能标签} />
            </div>
            {protagonist.初始状态 && (
              <p>
                初始状态：
                {[
                  protagonist.初始状态.身份,
                  protagonist.初始状态.等级,
                  protagonist.初始状态.处境,
                  protagonist.初始状态.已知能力,
                ].filter(Boolean).join(' · ')}
              </p>
            )}
            {protagonist.设定终态 && (
              <p className="char-final">
                设定终态：
                {typeof protagonist.设定终态 === 'object'
                  ? [protagonist.设定终态.身份, protagonist.设定终态.等级].filter(Boolean).join(' · ')
                  : String(protagonist.设定终态)}
              </p>
            )}
            {protagonist.核心能力 && <p>核心能力：{protagonist.核心能力}</p>}
            {protagonist.动机 && <p className="char-motivation">动机：{protagonist.动机}</p>}
            {protagonist.性格 && <p>性格：{protagonist.性格}</p>}
            {protagonist.等级路线 && <p>等级路线：{protagonist.等级路线}</p>}
          </div>
        ) : editable ? (
          <button
            type="button"
            className="btn-ghost outline-inline-add"
            onClick={() => {
              setCharEdit('hero')
              setCharDraft({})
            }}
          >
            + 添加主角
          </button>
        ) : (
          <p className="outline-text outline-missing">（尚未填写主角条目）</p>
        )}

        {supports.length > 0 ? (
          <div className="outline-supports">
            {supports.map((c, i) => {
              const tag = (c.功能标签 && c.功能标签[0]) || ''
              const accent = FUNCTION_TAG_PALETTE[tag] || '#9aa5b1'
              if (editable && charEdit === i) {
                return (
                  <BlurSaveForm
                    key={i}
                    className="outline-char-edit-shell"
                    onSave={() => {
                      commit((n) => {
                        const arr = [...(Array.isArray(n.核心人物?.核心配角) ? n.核心人物.核心配角 : [])]
                        arr[i] = deepClone(charDraft || {})
                        n.核心人物 = { ...(typeof n.核心人物 === 'object' && n.核心人物 ? n.核心人物 : {}), 核心配角: arr }
                      })
                      setCharEdit(null)
                      setCharDraft(null)
                    }}
                  >
                    <SupportEditForm draft={charDraft || {}} setDraft={setCharDraft} />
                  </BlurSaveForm>
                )
              }
              return (
                <div
                  key={i}
                  className={`char-item ${editable ? 'outline-dbl-target' : ''}`.trim()}
                  onDoubleClick={editable ? () => {
                    setCharEdit(i)
                    setCharDraft(deepClone(c || {}))
                  } : undefined}
                  title={editable ? '双击编辑该配角' : undefined}
                  role="presentation"
                >
                  <div className="char-item-head">
                    <CharAvatar name={c.姓名 || String(i + 1)} accent={accent} />
                    <strong>{c.姓名 || `配角${i + 1}`}</strong>
                    <FunctionTagChips tags={c.功能标签} />
                  </div>
                  {c.与主角关系 && <p>与主角关系：{c.与主角关系}</p>}
                  {c.基础设定 && <p>基础设定：{c.基础设定}</p>}
                </div>
              )
            })}
          </div>
        ) : (
          <p className="outline-text section-hint">（暂无核心配角条目）</p>
        )}
        {editable && (
          <button
            type="button"
            className="btn-ghost outline-inline-add"
            onClick={() => {
              let newIdx = 0
              commit((n) => {
                const arr = [...(Array.isArray(n.核心人物?.核心配角) ? n.核心人物.核心配角 : [])]
                newIdx = arr.length
                arr.push({ 姓名: '', 与主角关系: '', 基础设定: '', 功能标签: [] })
                n.核心人物 = { ...(typeof n.核心人物 === 'object' && n.核心人物 ? n.核心人物 : {}), 核心配角: arr }
              })
              setCharEdit(newIdx)
              setCharDraft({ 姓名: '', 与主角关系: '', 基础设定: '', 功能标签: [] })
            }}
          >
            + 添加配角
          </button>
        )}
      </section>

      <section className="outline-section">
        <SectionTitle icon="♥" title="感情线" subtitle="类型与主要感情对象（对象须为结构化条目）" />
        <p className="outline-text">
          类型：
          <DblClickEdit
            className="outline-text outline-inline-rom-type"
            displayAs="inline"
            value={String(romance.类型 ?? '')}
            emptyLabel="（未填写）"
            onCommit={editable ? ((s) => commit((n) => {
              n.感情线 = { ...(typeof n.感情线 === 'object' && n.感情线 ? n.感情线 : {}), 类型: s }
            })) : undefined}
          />
          {(romance.类型 || '无') === '无' && <span className="outline-missing" style={{ marginLeft: 8 }}>（本书不涉及主线感情）</span>}
        </p>
        {(romance.类型 || '无') !== '无' && (
          Array.isArray(romance.主要感情对象) && romance.主要感情对象.length > 0 ? (
            romance.主要感情对象.map((r, i) => {
              const row = typeof r === 'string' ? { 姓名: r, 与主角关系发展: '' } : (r && typeof r === 'object' ? r : {})
              if (editable && romRowEdit === i) {
                return (
                  <BlurSaveForm
                    key={i}
                    className="outline-char-edit-shell"
                    onSave={() => {
                      commit((n) => {
                        const arr = [...(Array.isArray(n.感情线?.主要感情对象) ? n.感情线.主要感情对象 : [])]
                        arr[i] = deepClone(romRowDraft || {})
                        n.感情线 = { ...(typeof n.感情线 === 'object' && n.感情线 ? n.感情线 : {}), 主要感情对象: arr }
                      })
                      setRomRowEdit(null)
                      setRomRowDraft(null)
                    }}
                  >
                    <RomanceTargetEditForm draft={romRowDraft || {}} setDraft={setRomRowDraft} />
                  </BlurSaveForm>
                )
              }
              return (
                <div
                  key={i}
                  className={`char-item ${editable ? 'outline-dbl-target' : ''}`.trim()}
                  onDoubleClick={editable ? () => {
                    setRomRowEdit(i)
                    setRomRowDraft(deepClone(row))
                  } : undefined}
                  title={editable ? '双击编辑该感情对象' : undefined}
                  role="presentation"
                >
                  {(row?.姓名 || typeof r === 'string') && (
                    <strong>{typeof r === 'string' ? r : row.姓名}</strong>
                  )}
                  {row?.与主角关系发展 && <p>{row.与主角关系发展}</p>}
                </div>
              )
            })
          ) : (
            <p className="outline-text section-hint">（暂无主要感情对象条目）</p>
          )
        )}
        {editable && (romance.类型 || '无') !== '无' && (
          <button
            type="button"
            className="btn-ghost outline-inline-add"
            onClick={() => {
              let newIdx = 0
              commit((n) => {
                const arr = [...(Array.isArray(n.感情线?.主要感情对象) ? n.感情线.主要感情对象 : [])]
                newIdx = arr.length
                arr.push({ 姓名: '', 与主角关系发展: '' })
                n.感情线 = { ...(typeof n.感情线 === 'object' && n.感情线 ? n.感情线 : {}), 主要感情对象: arr }
              })
              setRomRowEdit(newIdx)
              setRomRowDraft({ 姓名: '', 与主角关系发展: '' })
            }}
          >
            + 添加感情对象
          </button>
        )}
      </section>

      <section className="outline-section">
        <SectionTitle icon="▤" title="卷结构" subtitle="阶段性局面变化；相邻卷主欲望层须不同" action={pickBlockAction('volumes')} />
        {volumeEntries.length === 0 ? (
          <div className="volume-empty-hint">
            <div className="volume-empty-title">尚未按卷拆解</div>
            <div className="volume-empty-desc">
              当&quot;全书故事 + 结构模型 + 总章节数&quot;齐备时，脑洞共创 AI 会直接输出 3-5 卷齐全 patch。
              <br />
              目前缺口：
              {[
                hasText(outline.全书故事) ? null : '全书故事',
                hasText(skeleton.结构模型) ? null : '结构模型',
                Number(info.总章节数 || 0) > 0 ? null : '总章节数',
              ].filter(Boolean).join(' / ') || '无明显前置缺口，可提示 AI 补拆卷'}
            </div>
          </div>
        ) : (
          <div className="volume-timeline">
            {volumeEntries.map(([vol, data], idx) => {
              const tierColor = desireTierColor(data?.主欲望层) || 'var(--border-mid)'
              return (
                <div
                  key={vol}
                  className="volume-timeline-item"
                  style={{ '--tier-color': tierColor }}
                >
                  <span className="volume-timeline-dot" />
                  <span className="volume-timeline-idx">卷 {idx + 1}</span>
                  <div className="volume-timeline-content">
                    {editable && volEditKey === vol ? (
                      <BlurSaveForm
                        className="outline-vol-edit-shell"
                        onSave={() => {
                          commit((n) => {
                            const vs = { ...(typeof n.卷结构 === 'object' && n.卷结构 ? n.卷结构 : {}) }
                            vs[vol] = deepClone(volDraft || {})
                            n.卷结构 = vs
                          })
                          setVolEditKey(null)
                          setVolDraft(null)
                        }}
                      >
                        <VolumeEditForm draft={volDraft || {}} setDraft={setVolDraft} />
                      </BlurSaveForm>
                    ) : (
                      <div
                        className={editable ? 'outline-dbl-target outline-dbl-vol' : undefined}
                        onDoubleClick={editable ? () => {
                          setVolEditKey(vol)
                          setVolDraft(deepClone(data || {}))
                        } : undefined}
                        title={editable ? '双击编辑本卷' : undefined}
                        role="presentation"
                      >
                        <VolumeCard
                          vol={vol}
                          data={data}
                          badge={<DesireBadge tier={data?.主欲望层} />}
                        />
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
