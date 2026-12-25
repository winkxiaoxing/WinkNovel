import { useState, useEffect, useRef } from 'react'
import { VolBlockChapterPlans } from './PlotPlanStudio'

const PREVIEW_COUNT = 3

/** 伏笔操作标签清理（与卷纲块共用） */
function sanitizeForeshadowOpLabel(op) {
  if (!op) return '埋下'
  return String(op).replace(/[:"\\]/g, '').trim() || '埋下'
}

function normalizeFactionChanges(value) {
  if (!value || value === '无') return []
  if (typeof value === 'string') return [{ name: '', desc: value }]
  if (typeof value === 'object' && !Array.isArray(value)) {
    return Object.entries(value)
      .filter(([k, v]) => k && v !== null && v !== undefined && String(v).trim() !== '')
      .map(([k, v]) => ({ name: k, desc: String(v) }))
  }
  return [{ name: '', desc: String(value) }]
}

/** 解析块纲存储条目（兼容外层包了一层「生成内容」JSON 字符串） */
export function parseBlockOutlineRaw(bo) {
  if (!bo || typeof bo !== 'object') return {}
  let base = { ...bo }
  if (typeof base.生成内容 === 'string' && base.生成内容.trim()) {
    try {
      const inner = JSON.parse(base.生成内容)
      if (inner && typeof inner === 'object') {
        base = { ...inner, ...base }
      }
    } catch (_) { /* ignore */ }
  }
  return base
}

function resolvePowerLevels(sys) {
  if (Array.isArray(sys?.等级列表) && sys.等级列表.length > 0) return sys.等级列表
  if (sys?.能力 || sys?.进阶方式 || sys?.进阶条件 || sys?.跨级 || sys?.跨级战斗 || sys?.核心能力) {
    return [{
      等级名: sys?.等级名 || sys?.名称 || '',
      核心能力: sys?.核心能力 || sys?.能力 || sys?.描述 || '',
      进阶条件: sys?.进阶条件 || sys?.进阶方式 || sys?.进阶 || '',
      跨级战斗: sys?.跨级战斗 || sys?.跨级 || '',
    }]
  }
  return []
}

export function PowerSystem({ sys }) {
  const [expanded, setExpanded] = useState(false)
  const levels = resolvePowerLevels(sys)
  const hasMore = levels.length > PREVIEW_COUNT
  const visible = expanded ? levels : levels.slice(0, PREVIEW_COUNT)

  return (
    <div className="system-item">
      <div className="system-header">
        <strong>{sys?.名称}</strong>
        {sys?.来源 && <span className="system-source">来源：{sys.来源}</span>}
      </div>
      {sys?.通用限制 && <p className="sys-limit">⚠ {sys.通用限制}</p>}

      {levels.length > 0 && (
        <>
          <div className="level-timeline">
            {visible.map((lv, li) => (
              <div key={li} className="level-timeline-item">
                <div className="level-timeline-dot" />
                <div className="level-timeline-content">
                  <span className="level-timeline-name">{lv?.等级名}</span>
                  {lv?.核心能力 && <span className="level-timeline-ability">{lv.核心能力}</span>}
                  {(lv?.进阶条件 || lv?.跨级战斗) && (
                    <div className="level-timeline-meta">
                      {lv?.进阶条件 && <span>进阶：{lv.进阶条件}</span>}
                      {lv?.跨级战斗 && <span>跨级：{lv.跨级战斗}</span>}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
          {hasMore && (
            <button className="level-expand-btn" onClick={() => setExpanded(v => !v)}>
              {expanded ? '▲ 收起' : `▼ 展开剩余 ${levels.length - PREVIEW_COUNT} 个等级`}
            </button>
          )}
        </>
      )}

      {!Array.isArray(sys?.等级列表) && sys?.等级 && (
        <div className="level-tag-list">
          {String(sys.等级)
            .split(/[→-]/)
            .map(s => s.trim())
            .filter(Boolean)
            .map((lv, li) => (
              <span key={li} className="level-tag">{lv}</span>
            ))}
        </div>
      )}
      {!Array.isArray(sys?.等级列表) && sys?.限制 && <p className="sys-limit">⚠ {sys.限制}</p>}
    </div>
  )
}

/** 双击/单击内联编辑（卷纲与剧情规划共用 entity-inline-edit-* 类） */
export function VoEditField({
  value,
  placeholder = '暂无内容',
  onCommit,
  trigger = 'double',
  className = '',
  multiline = true,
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
      taRef.current.select()
    }
  }, [editing])

  const startEdit = (e) => {
    e.preventDefault()
    e.stopPropagation()
    setLocal(String(value ?? ''))
    setEditing(true)
  }

  if (!onCommit) {
    return <span className={`${className}${!value ? ' is-placeholder-text' : ''}`}>{value || placeholder}</span>
  }

  if (!editing) {
    const handler = trigger === 'click' ? { onClick: startEdit } : { onDoubleClick: startEdit }
    return (
      <span
        className={`entity-inline-edit-target plot-inline-edit-target${!value ? ' is-placeholder-text' : ''}${className ? ` ${className}` : ''}`}
        {...handler}
        title={trigger === 'click' ? '点击编辑' : '双击编辑'}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            startEdit(e)
          }
        }}
      >
        {value || placeholder}
      </span>
    )
  }

  if (!multiline) {
    return (
      <input
        ref={taRef}
        type="text"
        className="entity-inline-edit-active"
        value={local}
        spellCheck={false}
        onChange={(e) => setLocal(e.target.value)}
        onBlur={() => {
          setEditing(false)
          if (local !== String(value ?? '')) onCommit(local)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            setLocal(String(value ?? ''))
            setEditing(false)
          }
          if (e.key === 'Enter') {
            e.preventDefault()
            e.target.blur()
          }
        }}
      />
    )
  }

  return (
    <textarea
      ref={taRef}
      className="entity-inline-edit-active"
      rows={Math.max(2, Math.ceil((local.length || 1) / 42))}
      value={local}
      spellCheck={false}
      onChange={(e) => setLocal(e.target.value)}
      onBlur={() => {
        setEditing(false)
        if (local !== String(value ?? '')) onCommit(local)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          setLocal(String(value ?? ''))
          setEditing(false)
        }
        // Ctrl+Enter or Shift+Enter: save and exit
        if (e.key === 'Enter' && (e.ctrlKey || e.shiftKey)) {
          e.preventDefault()
          e.target.blur()
        }
      }}
    />
  )
}

export function VolumeOutlineDetail({
  vo,
  onSaveField,
  novelName = '',
  volKey = '',
  blockOutlines = {},
  onOpenPlotPlan,
}) {
  if (!vo) return null

  // onSaveField(path, value) where path is like 'vo.本卷目标', 'seg.0.段落目标', 'block.0.块故事'
  const sf = onSaveField || null

  return (
    <div className="vol-outline-detail">

      {Array.isArray(vo.章节段规划) && vo.章节段规划.length > 0 && (
        <div className="vol-seg-list">
          {vo.章节段规划.map((seg, si) => (
            <div key={si} className="vol-seg-item">
              <div className="vol-seg-header">
                <span className="vol-seg-range">{seg.段落}</span>
              </div>

              {(seg.段落目标 || seg.核心任务 || sf) && (
                <p className="vol-seg-goal">
                  <VoEditField
                    value={seg.段落目标 || seg.核心任务}
                    onCommit={sf ? (v) => sf(`章节段规划.${si}.段落目标`, v) : null}
                  />
                </p>
              )}

              {seg.主角状态锚点 && (
                <div className="vol-seg-anchor">
                  {(seg.主角状态锚点.等级 || sf) && (
                    <div className="vol-seg-anchor-row">
                      <span className="vol-seg-anchor-label">等级</span>
                      <span className="anchor-level">
                        <VoEditField
                          value={seg.主角状态锚点.等级}
                          onCommit={sf ? (v) => sf(`章节段规划.${si}.主角状态锚点.等级`, v) : null}
                        />
                      </span>
                    </div>
                  )}
                  {(seg.主角状态锚点.处境 || sf) && (
                    <div className="vol-seg-anchor-row">
                      <span className="vol-seg-anchor-label">处境</span>
                      <span className="anchor-status">
                        <VoEditField
                          value={seg.主角状态锚点.处境}
                          onCommit={sf ? (v) => sf(`章节段规划.${si}.主角状态锚点.处境`, v) : null}
                        />
                      </span>
                    </div>
                  )}
                </div>
              )}

              {Array.isArray(seg.必发事件) && seg.必发事件.length > 0 && (
                <div className="vol-seg-events-wrap">
                  <span className="vol-seg-section-label">必发事件</span>
                  <ul className="vol-seg-events">
                    {seg.必发事件.map((ev, ei) => (
                      <li key={ei}>
                        <VoEditField
                          value={ev}
                          onCommit={sf ? (v) => sf(`章节段规划.${si}.必发事件.${ei}`, v) : null}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {!Array.isArray(seg.必发事件) && Array.isArray(seg.主要事件方向) && seg.主要事件方向.length > 0 && (
                <div className="vol-seg-events-wrap">
                  <span className="vol-seg-section-label">事件方向</span>
                  <ul className="vol-seg-events">
                    {seg.主要事件方向.map((ev, ei) => (
                      <li key={ei}>
                        <VoEditField
                          value={ev}
                          onCommit={sf ? (v) => sf(`章节段规划.${si}.主要事件方向.${ei}`, v) : null}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {seg.配角变化 && typeof seg.配角变化 === 'object' && Object.keys(seg.配角变化).length > 0 && (
                <div className="vol-seg-chars-wrap">
                  <span className="vol-seg-section-label">配角变化</span>
                  <div className="vol-seg-chars-list">
                    {Object.entries(seg.配角变化).map(([cn, cv]) => (
                      <div key={cn} className="vol-seg-char-row">
                        <span className="vol-seg-char-name">{cn}</span>
                        <span className="vol-seg-char-desc">
                          <VoEditField
                            value={cv}
                            onCommit={sf ? (v) => sf(`章节段规划.${si}.配角变化.${cn}`, v) : null}
                          />
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {!seg.配角变化 && (seg.角色弧线 || sf) && (
                <p className="vol-seg-arc">
                  <VoEditField
                    value={seg.角色弧线}
                    onCommit={sf ? (v) => sf(`章节段规划.${si}.角色弧线`, v) : null}
                  />
                </p>
              )}

              {normalizeFactionChanges(seg.阵营变化).length > 0 && (
                <div className="vol-seg-faction-wrap">
                  <span className="vol-seg-section-label">阵营变化</span>
                  {normalizeFactionChanges(seg.阵营变化).map((item, idx) => (
                    <div key={idx} className="vol-seg-faction-desc">
                      {item.name ? `${item.name}：${item.desc}` : item.desc}
                    </div>
                  ))}
                </div>
              )}

              {Array.isArray(seg.伏笔操作) && seg.伏笔操作.filter(fp => fp?.内容).length > 0 && (
                <div className="vol-seg-foreshadow-wrap">
                  <span className="vol-seg-section-label">伏笔</span>
                  <div className="vol-foreshadow-list">
                    {seg.伏笔操作
                      .filter(fp => fp?.内容)
                      .map((fp, fi) => {
                        const op = sanitizeForeshadowOpLabel(fp.操作)
                        const opClass =
                          op === '回收' ? 'resolve' : op === '激活' ? 'activate' : 'plant'
                        return (
                          <div key={fi} className="vol-foreshadow-item">
                            <span className={`vol-foreshadow-op ${opClass}`}>{op}</span>
                            <span>{fp.内容}</span>
                          </div>
                        )
                      })}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* 剧情规划已移至「🎬 剧情规划」全屏 Tab */}
      {Array.isArray(vo.卷剧情块) && vo.卷剧情块.length > 0 && (
        <div className="vol-seg-list">
          {vo.卷剧情块.map((block, bi) => (
            <div key={bi} className="vol-seg-item">
              <div className="vol-seg-header">
                <span className="vol-seg-range">
                  {block.对应章节 || `块${block.块序号 || bi + 1}`}
                </span>
                {block.块标题 && (
                  <span className="vol-seg-block-title">
                    <VoEditField
                      value={block.块标题}
                      onCommit={sf ? (v) => sf(`卷剧情块.${bi}.块标题`, v) : null}
                    />
                  </span>
                )}
              </div>

              {(block.块故事 || sf) && (
                <p className="vol-seg-goal">
                  <VoEditField
                    value={block.块故事}
                    onCommit={sf ? (v) => sf(`卷剧情块.${bi}.块故事`, v) : null}
                  />
                </p>
              )}

              {(block.主角修为锚点 ||
                block.转线类型 ||
                (Array.isArray(block.主钩子类型) && block.主钩子类型.length > 0)) && (
                <div className="vol-block-meta-compact">
                  {(block.主角修为锚点 || sf) && (
                    <div className="vol-detail-row">
                      <span className="vol-detail-label">修为锚点</span>
                      <span>
                        <VoEditField
                          value={block.主角修为锚点}
                          onCommit={sf ? (v) => sf(`卷剧情块.${bi}.主角修为锚点`, v) : null}
                        />
                      </span>
                    </div>
                  )}
                  {(block.转线类型 || sf) && (
                    <div className="vol-detail-row">
                      <span className="vol-detail-label">转线类型</span>
                      <span>
                        <VoEditField
                          value={block.转线类型}
                          onCommit={sf ? (v) => sf(`卷剧情块.${bi}.转线类型`, v) : null}
                        />
                      </span>
                    </div>
                  )}
                  {Array.isArray(block.主钩子类型) && block.主钩子类型.length > 0 && (
                    <div className="vol-seg-events-wrap">
                      <span className="vol-seg-section-label">主钩子</span>
                      <div className="vol-foreshadow-list">
                        {block.主钩子类型.map((hook, hi) => (
                          <span key={hi} className="vol-foreshadow-item">{hook}</span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {novelName && volKey && (
                <VolBlockChapterPlans
                  block={block}
                  blockIndex={bi}
                  volKey={volKey}
                  blockOutlines={blockOutlines}
                  onOpenPlotPlan={onOpenPlotPlan ? (vk, idx) => onOpenPlotPlan(vk, idx) : null}
                />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** 小说详情「卷纲」页：整卷内容可折叠，避免多卷同时展开过长 */
export function VolumeOutlineCollapsible({
  vol,
  vo: voProp,
  onSave,
  novelName = '',
  blockOutlines = {},
  writtenChapters = [],
  onBlockOutlineUpdate,
  onVolumeOutlineUpdate,
  onOutlineUpdate,
  onOpenPlotPlan,
}) {
  const [open, setOpen] = useState(false)
  // 持有本地副本以支持乐观更新
  const [vo, setVo] = useState(voProp)
  useEffect(() => { setVo(voProp) }, [voProp])

  if (!vo || typeof vo !== 'object') return null

  const seg0 = Array.isArray(vo.章节段规划) && vo.章节段规划.length > 0 ? vo.章节段规划[0] : null
  const block0 = Array.isArray(vo.卷剧情块) && vo.卷剧情块.length > 0 ? vo.卷剧情块[0] : null
  const previewSrc =
    String(vo.本卷目标 || vo.核心目标 || '').trim() ||
    (seg0 ? String(seg0.段落目标 || seg0.核心任务 || '').trim() : '') ||
    (block0 ? String(block0.块故事 || '').trim() : '') ||
    ''
  const preview = previewSrc.slice(0, 72)
  const nSeg = Array.isArray(vo.章节段规划) ? vo.章节段规划.length : 0
  const nBlock = Array.isArray(vo.卷剧情块) ? vo.卷剧情块.length : 0
  const nParts = nSeg || nBlock

  /**
   * path 格式：
   *   '本卷目标' | '节奏说明' | '核心冲突'
   *   '章节段规划.0.段落目标'
   *   '章节段规划.0.主角状态锚点.等级'
   *   '章节段规划.0.配角变化.角色名'
   *   '章节段规划.0.必发事件.2'
   *   '卷剧情块.0.块故事'
   */
  const handleSaveField = onSave ? (path, value) => {
    const keys = path.split('.')
    // 深克隆 + 按路径写入
    const next = JSON.parse(JSON.stringify(vo))
    let cur = next
    for (let i = 0; i < keys.length - 1; i++) {
      const k = keys[i]
      // 若下一级是数字索引，当前层是数组
      if (cur[k] === undefined || cur[k] === null) {
        cur[k] = isNaN(Number(keys[i + 1])) ? {} : []
      }
      cur = cur[k]
    }
    cur[keys[keys.length - 1]] = value
    // 乐观更新本地状态
    setVo(next)
    // 触发父级保存
    onSave(vol, next)
  } : null

  return (
    <div className={`volume-item volume-collapsible volume-outline-collapsible ${open ? 'open' : ''}`}>
      <div className="volume-collapse-header" onClick={() => setOpen(v => !v)}>
        <div className="volume-collapse-left">
          <strong className="volume-collapse-name">{vol}</strong>
          {nParts > 0 && (
            <span className="volume-chap-range" title="段落 / 剧情块数量">{nParts} 段</span>
          )}
          {onOpenPlotPlan && Array.isArray(vo.卷剧情块) && vo.卷剧情块.length > 0 && (
            <button
              type="button"
              className="btn-ghost btn-small plot-plan-open-btn"
              onClick={(e) => {
                e.stopPropagation()
                onOpenPlotPlan(vol)
              }}
            >
              💬 对话规划
            </button>
          )}
          {!open && preview && (
            <span className="volume-collapse-preview">
              {preview}{previewSrc.length > 72 ? '…' : ''}
            </span>
          )}
        </div>
        <span className="volume-collapse-arrow">{open ? '▲' : '▼'}</span>
      </div>
      {open && (
        <div className="volume-collapse-body">
          <VolumeOutlineDetail
            vo={vo}
            onSaveField={handleSaveField}
            novelName={novelName}
            volKey={vol}
            blockOutlines={blockOutlines}
            writtenChapters={writtenChapters}
            onBlockOutlineUpdate={onBlockOutlineUpdate}
            onVolumeOutlineUpdate={onVolumeOutlineUpdate}
            onOutlineUpdate={onOutlineUpdate}
            onOpenPlotPlan={onOpenPlotPlan}
          />
        </div>
      )}
    </div>
  )
}

/** 单块落地块纲详情（样式对齐 VolumeOutlineDetail / vol-seg-*） */
export function BlockOutlineDetail({ bo, listKey = '' }) {
  const [chapOpen, setChapOpen] = useState({})
  const [expandAll, setExpandAll] = useState(false)
  const b = parseBlockOutlineRaw(bo)
  if (!b || typeof b !== 'object') return null

  const range = b.段落 || listKey || ''
  const events = Array.isArray(b.必发事件) ? b.必发事件 : []
  const foreshadows = Array.isArray(b.伏笔计划) ? b.伏笔计划 : []
  const chapters = Array.isArray(b.章节列表) ? b.章节列表 : []
  const charDelta = b.配角变化 && typeof b.配角变化 === 'object' && !Array.isArray(b.配角变化)
    ? b.配角变化
    : null
  const factionDelta = normalizeFactionChanges(b.阵营变化)
  const anchor = b.主角状态锚点

  const hasCore =
    range ||
    b.段落目标 ||
    b.剧情目标 ||
    b.核心冲突 ||
    (Array.isArray(b.主要阻碍) && b.主要阻碍.length > 0) ||
    b.块末局面 ||
    b.叙事时间跨度 ||
    b.修炼节奏说明 ||
    anchor ||
    events.length ||
    (charDelta && Object.keys(charDelta).length) ||
    factionDelta.length ||
    foreshadows.length ||
    chapters.length ||
    b.节奏规划 ||
    b.蓝图调整备注

  if (!hasCore && b.原始数据) {
    return (
      <div className="vol-outline-detail block-outline-detail">
        <span className="vol-outline-label">原始蓝图引用</span>
        <pre className="block-outline-raw-json">{JSON.stringify(b.原始数据, null, 2)}</pre>
      </div>
    )
  }

  if (!hasCore) {
    return (
      <div className="vol-outline-detail block-outline-detail">
        <span className="vol-outline-label">未识别字段，完整存储</span>
        <pre className="block-outline-raw-json">{JSON.stringify(bo, null, 2)}</pre>
      </div>
    )
  }

  return (
    <div className="vol-outline-detail block-outline-detail">
      {range && (
        <div className="vol-seg-header" style={{ marginBottom: 6 }}>
          <span className="vol-seg-range">{range}</span>
        </div>
      )}

      {(b.叙事时间跨度 || b.修炼节奏说明) && (
        <div className="block-time-rhythm">
          {b.叙事时间跨度 && String(b.叙事时间跨度).trim() && (
            <div className="vol-detail-row block-drama-row">
              <span className="vol-detail-label">叙事时间</span>
              <span>{b.叙事时间跨度}</span>
            </div>
          )}
          {b.修炼节奏说明 && String(b.修炼节奏说明).trim() && (
            <div className="vol-detail-row block-drama-row">
              <span className="vol-detail-label">修炼节奏</span>
              <span>{b.修炼节奏说明}</span>
            </div>
          )}
        </div>
      )}

      {(b.剧情目标 || b.核心冲突 || (Array.isArray(b.主要阻碍) && b.主要阻碍.length > 0) || b.块末局面) && (
        <div className="block-drama-card">
          {b.剧情目标 && (
            <div className="vol-outline-goal">
              <span className="vol-outline-label">剧情目标</span>
              <p>{b.剧情目标}</p>
            </div>
          )}
          {b.核心冲突 && (
            <div className="vol-detail-row block-drama-row">
              <span className="vol-detail-label">冲突</span>
              <span>{b.核心冲突}</span>
            </div>
          )}
          {Array.isArray(b.主要阻碍) && b.主要阻碍.length > 0 && (
            <div className="vol-seg-events-wrap">
              <span className="vol-seg-section-label">阻碍</span>
              <ul className="vol-seg-events">
                {b.主要阻碍.map((obs, oi) => (
                  <li key={oi}>{String(obs)}</li>
                ))}
              </ul>
            </div>
          )}
          {b.块末局面 && (
            <div className="vol-detail-row block-drama-row">
              <span className="vol-detail-label">块末局面</span>
              <span>{b.块末局面}</span>
            </div>
          )}
          {b.情绪落点 && String(b.情绪落点).trim() && (
            <div className="vol-detail-row block-drama-row">
              <span className="vol-detail-label">情绪</span>
              <span>{b.情绪落点}</span>
            </div>
          )}
          {b.代价或悬念 && String(b.代价或悬念).trim() && (
            <div className="vol-detail-row block-drama-row">
              <span className="vol-detail-label">代价/悬念</span>
              <span>{b.代价或悬念}</span>
            </div>
          )}
        </div>
      )}

      {(b.段落目标) && (
        <div className="vol-outline-goal">
          <span className="vol-outline-label">段落目标</span>
          <p>{b.段落目标}</p>
        </div>
      )}

      {anchor && (anchor.等级 || anchor.处境) && (
        <div className="vol-seg-anchor">
          {anchor.等级 && (
            <div className="vol-seg-anchor-row">
              <span className="vol-seg-anchor-label">等级</span>
              <span className="anchor-level">{anchor.等级}</span>
            </div>
          )}
          {anchor.处境 && (
            <div className="vol-seg-anchor-row">
              <span className="vol-seg-anchor-label">处境</span>
              <span className="anchor-status">{anchor.处境}</span>
            </div>
          )}
        </div>
      )}

      {events.length > 0 && (
        <div className="vol-seg-events-wrap">
          <span className="vol-seg-section-label">必发事件</span>
          <ul className="vol-seg-events">
            {events.map((ev, ei) => {
              if (ev && typeof ev === 'object') {
                const t = ev.时机 || '—'
                const txt = ev.事件 || ''
                return (
                  <li key={ei}>
                    <span className="overview-pill" style={{ marginRight: 8 }}>{t}</span>
                    {txt}
                  </li>
                )
              }
              return <li key={ei}>{String(ev)}</li>
            })}
          </ul>
        </div>
      )}

      {charDelta && Object.keys(charDelta).length > 0 && (
        <div className="vol-seg-chars-wrap">
          <span className="vol-seg-section-label">配角变化</span>
          <div className="vol-seg-chars-list">
            {Object.entries(charDelta).map(([cn, cv]) => (
              <div key={cn} className="vol-seg-char-row">
                <span className="vol-seg-char-name">{cn}</span>
                <span className="vol-seg-char-desc">{String(cv)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {factionDelta.length > 0 && (
        <div className="vol-seg-faction-wrap">
          <span className="vol-seg-section-label">阵营变化</span>
          {factionDelta.map((item, idx) => (
            <div key={idx} className="vol-seg-faction-desc">
              {item.name ? `${item.name}：${item.desc}` : item.desc}
            </div>
          ))}
        </div>
      )}

      {foreshadows.length > 0 && (
        <div className="vol-seg-foreshadow-wrap">
          <span className="vol-seg-section-label">伏笔计划</span>
          <div className="vol-foreshadow-list">
            {foreshadows.map((f, fi) => {
              const op = sanitizeForeshadowOpLabel(f?.操作)
              const opClass =
                op === '回收' ? 'resolve' : op === '激活' ? 'activate' : 'plant'
              const timing = f?.时机 ? String(f.时机) : ''
              const hint = [f?.影响对象, f?.触发条件].filter(x => x && String(x).trim()).join(' · ')
              const extraDesc = f?.描述 && String(f.描述).trim()
              return (
                <div key={fi} className="vol-foreshadow-item block-fs-row">
                  <div className="block-fs-head">
                    <span className={`vol-foreshadow-op ${opClass}`}>{op}</span>
                    {timing && <span className="vol-foreshadow-stage">{timing}</span>}
                  </div>
                  <span className="block-fs-text">{f?.伏笔 || ''}</span>
                  {hint && <span className="block-fs-meta">{hint}</span>}
                  {extraDesc && <span className="block-fs-desc">{extraDesc}</span>}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {b.节奏规划 && (
        <div className="vol-outline-rhythm">
          <span className="vol-outline-label">节奏规划</span>
          <p>{b.节奏规划}</p>
        </div>
      )}

      {b.蓝图调整备注 && String(b.蓝图调整备注).trim() && (
        <div className="vol-outline-goal block-blueprint-note">
          <span className="vol-outline-label">蓝图调整备注</span>
          <p>{b.蓝图调整备注}</p>
        </div>
      )}

      {chapters.length > 0 && (
        <div className="block-chapter-plan">
          <div className="block-chapter-toolbar">
            <span className="vol-outline-label">章节列表</span>
            <div className="block-chapter-tools">
              <button
                type="button"
                className="mini-btn"
                onClick={() => { setExpandAll(v => !v); setChapOpen({}); }}
              >
                {expandAll ? '收起全部' : '展开全部'}
              </button>
            </div>
          </div>
          <div className="block-chapter-list">
            {chapters.map((ch, ci) => {
              const item = ch && typeof ch === 'object' ? ch : {}
              const no = String(item.章节号 ?? '').trim() || `第${ci + 1}章`
              const caus = String(item.本章剧情 ?? '').trim()
              const focus = String(item.本章冲突焦点 ?? '').trim()
              const actions = Array.isArray(item['关键动作/对抗']) ? item['关键动作/对抗'] : []
              const roles = Array.isArray(item.登场角色) ? item.登场角色 : []
              const hooks = String(item.章末钩子 ?? '').trim()
              const foOps = Array.isArray(item.伏笔操作) ? item.伏笔操作 : []
              const isOpen = expandAll || !!chapOpen[no]
              const toggle = () => setChapOpen(prev => ({ ...prev, [no]: !prev[no] }))
              const preview = (hooks || focus || caus).slice(0, 56)

              return (
                <div key={ci} className={`block-chapter-item ${isOpen ? 'open' : ''}`}>
                  <div className="block-chapter-head" onClick={toggle} role="button" tabIndex={0}>
                    <div className="block-chapter-head-left">
                      <span className="overview-pill">{no}</span>
                      {focus && <span className="block-chapter-focus">{focus}</span>}
                      {!isOpen && preview && (
                        <span className="block-chapter-preview">{preview}{(hooks || focus || caus).length > 56 ? '…' : ''}</span>
                      )}
                    </div>
                    <span className="block-chapter-arrow">{isOpen ? '▲' : '▼'}</span>
                  </div>

                  {isOpen && (
                    <div className="block-chapter-body">
                      {caus && (
                        <div className="block-chapter-causality">
                          <span className="vol-detail-label">故事概述</span>
                          <span>{caus}</span>
                        </div>
                      )}
                      {actions.length > 0 && (
                        <div className="vol-seg-events-wrap">
                          <span className="vol-seg-section-label">关键动作/对抗</span>
                          <ul className="vol-seg-events">
                            {actions.map((a, ai) => <li key={ai}>{String(a)}</li>)}
                          </ul>
                        </div>
                      )}
                      {(roles.length > 0 || foOps.length > 0) && (
                        <div className="block-chapter-tags">
                          {roles.length > 0 && (
                            <div className="block-chapter-roles">
                              <span className="vol-seg-section-label">登场角色</span>
                              <div className="level-tag-list">
                                {roles.map((r, ri) => (
                                  <span key={ri} className="level-tag">{String(r)}</span>
                                ))}
                              </div>
                            </div>
                          )}
                          {foOps.length > 0 && (
                            <div className="vol-seg-foreshadow-wrap">
                              <span className="vol-seg-section-label">伏笔操作</span>
                              <div className="vol-foreshadow-list">
                                {foOps.map((f, fi) => {
                                  const op = sanitizeForeshadowOpLabel(f?.操作)
                                  const opClass =
                                    op === '回收' ? 'resolve' : op === '激活' ? 'activate' : 'plant'
                                  const hint = String(f?.附注 ?? '').trim()
                                  const text = String(f?.伏笔 ?? '').trim()
                                  return (
                                    <div key={fi} className="vol-foreshadow-item block-fs-row">
                                      <div className="block-fs-head">
                                        <span className={`vol-foreshadow-op ${opClass}`}>{op}</span>
                                        {hint && <span className="vol-foreshadow-stage">{hint}</span>}
                                      </div>
                                      <span className="block-fs-text">{text}</span>
                                    </div>
                                  )
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                      {hooks && (
                        <div className="block-chapter-hook">
                          <span className="vol-detail-label">章末钩子</span>
                          <span>{hooks}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

/** 可折叠块纲卡片（交互对齐 VolumeCard）；listKey 可为版本化键「卷名|第A-B章」 */
export function BlockOutlineCollapsible({ listKey, bo }) {
  const [open, setOpen] = useState(true)
  const b = parseBlockOutlineRaw(bo)
  const rawKey = String(listKey || '')
  const pipeIdx = rawKey.indexOf('|')
  const volFromKey = pipeIdx >= 0 ? rawKey.slice(0, pipeIdx).trim() : null
  const rangeFromKey = pipeIdx >= 0 ? rawKey.slice(pipeIdx + 1).trim() : null
  const titleRange = b.段落 || rangeFromKey || rawKey || '块纲'
  const firstChapter = Array.isArray(b.章节列表) && b.章节列表.length > 0 && typeof b.章节列表[0] === 'object'
    ? b.章节列表[0]
    : null
  const previewSrc =
    b.段落目标 ||
    b.剧情目标 ||
    (firstChapter && String(firstChapter.本章剧情 ?? '').trim()) ||
    (b.叙事时间跨度 && String(b.叙事时间跨度).trim()) ||
    ''
  const preview = previewSrc.slice(0, 64)

  return (
    <div className={`volume-item volume-collapsible block-outline-card ${open ? 'open' : ''}`}>
      <div className="volume-collapse-header" onClick={() => setOpen(v => !v)}>
        <div className="volume-collapse-left">
          <strong className="volume-collapse-name">落地块纲</strong>
          {volFromKey && (
            <span className="volume-chap-range bst-storage-vol" title="存储键中的卷名">{volFromKey}</span>
          )}
          <span className="volume-chap-range">{titleRange}</span>
          {!open && preview && (
            <span className="volume-collapse-preview">
              {preview}{previewSrc.length > 64 ? '…' : ''}
            </span>
          )}
        </div>
        <span className="volume-collapse-arrow">{open ? '▲' : '▼'}</span>
      </div>
      {open && (
        <div className="volume-collapse-body">
          <BlockOutlineDetail bo={bo} listKey={listKey} />
        </div>
      )}
    </div>
  )
}

/** 卷剧情块：块故事与「主角修为锚点」同条展示（兼容旧「卷剧情节拍」字段） */
function formatBeatItem(b) {
  if (b && typeof b === 'object') {
    const num = b['块序号'] != null ? String(b['块序号']).trim() : ''
    const title = b['块标题'] != null ? String(b['块标题']).trim() : ''
    const corr = b['对应章节'] != null ? String(b['对应章节']).trim() : ''
    const ch = b['约至章'] != null ? String(b['约至章']).trim() : ''
    const story = (b['块故事'] != null ? String(b['块故事']) : (b['剧情'] != null ? String(b['剧情']) : '')).trim()
    const goal = (b['本块主角目标'] != null ? String(b['本块主角目标']) : (b['本段主角目标'] != null ? String(b['本段主角目标']) : '')).trim()
    const obstacle = b['关键阻碍'] != null ? String(b['关键阻碍']).trim() : ''
    const acceptance = b['验收标准'] != null ? String(b['验收标准']).trim() : ''
    const consequence = b['失败后果'] != null ? String(b['失败后果']).trim() : ''
    const pw = b['主角修为锚点'] != null ? String(b['主角修为锚点']).trim() : ''
    const chg = b['局面变化'] != null ? String(b['局面变化']).trim() : ''
    const exp = b['期待调控'] != null ? String(b['期待调控']).trim() : ''
    if (num || title || corr || ch || story || goal || obstacle || acceptance || consequence || pw || chg || exp) {
      const header = [num && `块${num}`, title, corr || ch].filter(Boolean).join(' · ')
      return (
        <div className="vol-beat-item">
          {header && <span className="vol-turnpoint-ch">{header}</span>}
          {story && <div className="vol-turnpoint-meta"><span className="vol-detail-label">块故事</span>{story}</div>}
          {goal && <div className="vol-turnpoint-meta"><span className="vol-detail-label">主角目标</span>{goal}</div>}
          {obstacle && <div className="vol-turnpoint-meta"><span className="vol-detail-label">关键阻碍</span>{obstacle}</div>}
          {acceptance && <div className="vol-turnpoint-meta"><span className="vol-detail-label">验收标准</span>{acceptance}</div>}
          {consequence && <div className="vol-turnpoint-meta"><span className="vol-detail-label">失败后果</span>{consequence}</div>}
          {pw && <div className="vol-beat-anchor"><span className="vol-detail-label">阶段锚点</span>{pw}</div>}
          {chg && <div className="vol-turnpoint-meta"><span className="vol-detail-label">局面</span>{chg}</div>}
          {exp && <div className="vol-turnpoint-meta"><span className="vol-detail-label">期待</span>{exp}</div>}
        </div>
      )
    }
    return <span className="vol-turnpoint-fallback">{JSON.stringify(b)}</span>
  }
  return <>{String(b ?? '')}</>
}

export function VolumeCard({ vol, data, extraContent = null, badge = null, onSaveField = null }) {
  const [open, setOpen] = useState(false)
  const sf = onSaveField ? (field, value) => onSaveField(field, value) : null
  const summary =
    data?.本卷主题句 ||
    data?.故事概述 ||
    data?.核心冲突 ||
    ''
  const volStory = data?.本卷故事 ? String(data.本卷故事).trim() : ''

  return (
    <div className={`volume-item volume-collapsible ${open ? 'open' : ''}`}>
      <div className="volume-collapse-header" onClick={() => setOpen(v => !v)}>
        <div className="volume-collapse-left">
          <strong className="volume-collapse-name">{vol}</strong>
          {data?.对应章节 && <span className="volume-chap-range">{data.对应章节}</span>}
          {badge}
          {summary && !open && (
            <span className="volume-collapse-preview">
              {summary.slice(0, 50)}{summary.length > 50 ? '…' : ''}
            </span>
          )}
        </div>
        <span className="volume-collapse-arrow">{open ? '▲' : '▼'}</span>
      </div>

      {open && (
        <div className="volume-collapse-body">
          {data?.主欲望层 && (
            <div className="vol-detail-row vol-desire-row">
              <span className="vol-detail-label">主欲望层</span>
              <span className="vol-desire-value">
                <VoEditField value={data.主欲望层} onCommit={sf ? (v) => sf('主欲望层', v) : null} />
              </span>
            </div>
          )}
          {data?.本卷主题句 && data.本卷主题句 !== summary && (
            <p className="vol-theme-line">
              <span className="vol-detail-label">主题</span>
              <VoEditField value={data.本卷主题句} onCommit={sf ? (v) => sf('本卷主题句', v) : null} />
            </p>
          )}
          {summary && (
            <p className="vol-story-desc">
              <VoEditField
                value={data?.故事概述 || data?.核心冲突 || data?.本卷主题句}
                onCommit={sf ? (v) => {
                  if (data?.故事概述 != null) sf('故事概述', v)
                  else if (data?.核心冲突 != null) sf('核心冲突', v)
                  else sf('本卷主题句', v)
                } : null}
              />
            </p>
          )}
          {volStory && (
            <div className="vol-outline-goal">
              <span className="vol-outline-label">本卷故事</span>
              <p>
                <VoEditField value={volStory} onCommit={sf ? (v) => sf('本卷故事', v) : null} />
              </p>
            </div>
          )}
          {data?.本卷核心驱动力 && (
            <div className="vol-detail-row vol-drive-row">
              <span className="vol-detail-label">驱动力</span>
              <span>
                <VoEditField value={data.本卷核心驱动力} onCommit={sf ? (v) => sf('本卷核心驱动力', v) : null} />
              </span>
            </div>
          )}
          {data?.本卷核心矛盾类型 && (
            <div className="vol-detail-row">
              <span className="vol-detail-label">矛盾类型</span>
              <span>
                <VoEditField value={data.本卷核心矛盾类型} onCommit={sf ? (v) => sf('本卷核心矛盾类型', v) : null} />
              </span>
            </div>
          )}
          {Array.isArray(data?.本卷对抗推进) && data.本卷对抗推进.length > 0 && (
            <div className="vol-detail-row vol-turnpoints-block">
              <span className="vol-detail-label">对抗推进</span>
              <div className="vol-turnpoints-list">
                {data.本卷对抗推进.map((row, idx) => {
                  const item = row && typeof row === 'object' ? row : {}
                  const who = String(item['势力或角色'] ?? '').trim()
                  const goal = String(item['诉求'] ?? '').trim()
                  const method = String(item['主要手段'] ?? '').trim()
                  const relation = String(item['与主角关系变化'] ?? '').trim()
                  const endState = String(item['卷末状态'] ?? '').trim()
                  return (
                    <div key={idx} className="vol-turnpoint-item">
                      {who && (
                        <div className="vol-turnpoint-ev">
                          <VoEditField
                            value={who}
                            onCommit={sf ? (v) => sf(`本卷对抗推进.${idx}.势力或角色`, v) : null}
                            multiline={false}
                          />
                        </div>
                      )}
                      {goal && (
                        <div className="vol-turnpoint-meta">
                          <span className="vol-detail-label">诉求</span>
                          <VoEditField value={goal} onCommit={sf ? (v) => sf(`本卷对抗推进.${idx}.诉求`, v) : null} />
                        </div>
                      )}
                      {method && (
                        <div className="vol-turnpoint-meta">
                          <span className="vol-detail-label">手段</span>
                          <VoEditField value={method} onCommit={sf ? (v) => sf(`本卷对抗推进.${idx}.主要手段`, v) : null} />
                        </div>
                      )}
                      {relation && (
                        <div className="vol-turnpoint-meta">
                          <span className="vol-detail-label">关系变化</span>
                          <VoEditField value={relation} onCommit={sf ? (v) => sf(`本卷对抗推进.${idx}.与主角关系变化`, v) : null} />
                        </div>
                      )}
                      {endState && (
                        <div className="vol-turnpoint-meta">
                          <span className="vol-detail-label">卷末状态</span>
                          <VoEditField value={endState} onCommit={sf ? (v) => sf(`本卷对抗推进.${idx}.卷末状态`, v) : null} />
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}
          {data?.主角等级变化 && (
            <p className="vol-level-change">
              等级：
              <VoEditField value={data.主角等级变化} onCommit={sf ? (v) => sf('主角等级变化', v) : null} />
            </p>
          )}
          {(() => {
            const blocks = (Array.isArray(data?.卷剧情块) && data.卷剧情块.length > 0)
              ? data.卷剧情块
              : (Array.isArray(data?.卷剧情节拍) && data.卷剧情节拍.length > 0 ? data.卷剧情节拍 : null)
            if (!blocks) return null
            return (
              <div className="vol-detail-row vol-turnpoints-block">
                <span className="vol-detail-label">卷剧情块</span>
                <div className="vol-turnpoints-list vol-beats-list">
                  {blocks.map((b, bi) => (
                    <div key={bi} className="vol-turnpoint-wrap">
                      {formatBeatItem(b)}
                    </div>
                  ))}
                </div>
              </div>
            )
          })()}
          {data?.主角处境变化 && (
            <p className="vol-status-change">
              处境：
              <VoEditField value={data.主角处境变化} onCommit={sf ? (v) => sf('主角处境变化', v) : null} />
            </p>
          )}
          {data?.卷末期待位 && (
            <div className="vol-detail-row vol-hanger-row">
              <span className="vol-detail-label">卷末承接</span>
              <span>
                <VoEditField value={data.卷末期待位} onCommit={sf ? (v) => sf('卷末期待位', v) : null} />
              </span>
            </div>
          )}
          {Array.isArray(data?.本卷伏笔) && data.本卷伏笔.length > 0 && (
            <div className="vol-detail-row">
              <span className="vol-detail-label">伏笔</span>
              <span className="vol-foreshadow-text">{data.本卷伏笔.join(' / ')}</span>
            </div>
          )}
          {extraContent}
        </div>
      )}
    </div>
  )
}
