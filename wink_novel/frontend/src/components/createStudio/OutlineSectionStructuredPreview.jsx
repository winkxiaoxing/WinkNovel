import {
  extractSectionContent,
  normalizeCoreCharacters,
  normalizeRomanceData,
  normalizePowerSystems,
} from './outlineSectionUtils'

function hasText(v) {
  if (v === null || v === undefined) return false
  if (Array.isArray(v)) return v.length > 0
  if (typeof v === 'object') return Object.keys(v).length > 0
  return String(v).trim() !== ''
}

function FieldRow({ label, value, multiline = false }) {
  const text = Array.isArray(value)
    ? value.filter((x) => String(x || '').trim()).join('、')
    : String(value ?? '').trim()
  if (!text) {
    return (
      <div className="outline-sec-preview__row">
        <span className="outline-sec-preview__label">{label}</span>
        <span className="outline-sec-preview__empty">（尚未填写）</span>
      </div>
    )
  }
  return (
    <div className={`outline-sec-preview__row${multiline ? ' is-multiline' : ''}`}>
      <span className="outline-sec-preview__label">{label}</span>
      <span className="outline-sec-preview__value">{text}</span>
    </div>
  )
}

function renderPowerSystems(items) {
  const systems = normalizePowerSystems(Array.isArray(items) ? items : [])
  if (!systems.length) return <p className="outline-sec-preview__empty">（尚未填写）</p>
  return (
    <div className="outline-sec-preview__power-systems">
      {systems.map((sys, si) => (
        <div key={si} className="outline-sec-preview__power-system">
          <FieldRow label="体系名称" value={sys.名称} />
          <FieldRow label="来源" value={sys.来源} />
          <FieldRow label="通用限制" value={sys.通用限制} multiline />
          {Array.isArray(sys.等级列表) && sys.等级列表.length > 0 ? (
            <ul className="outline-sec-preview__list">
              {sys.等级列表.map((lv, i) => (
                <li key={i}>
                  <strong>{String(lv?.等级名 || `等级 ${i + 1}`)}</strong>
                  {lv?.核心能力 ? <p className="outline-sec-preview__value is-multiline">{lv.核心能力}</p> : null}
                  {lv?.进阶条件 ? <p className="outline-sec-preview__meta">进阶：{lv.进阶条件}</p> : null}
                  {lv?.跨级战斗 ? <p className="outline-sec-preview__meta">跨级：{lv.跨级战斗}</p> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="outline-sec-preview__empty">（尚无等级列表）</p>
          )}
        </div>
      ))}
    </div>
  )
}

function formatTags(tags) {
  if (Array.isArray(tags)) return tags.filter((x) => String(x || '').trim()).join('、')
  if (typeof tags === 'string') return tags.trim()
  return ''
}

function formatStateBlock(state) {
  if (!state || typeof state !== 'object') return ''
  return [state.身份, state.等级, state.处境, state.已知能力].filter(Boolean).join(' · ')
}

function renderCharacters(data) {
  const normalized = normalizeCoreCharacters(data)
  const protagonist = normalized?.主角 || {}
  const supports = Array.isArray(normalized?.核心配角) ? normalized.核心配角 : []
  const hasProtagonist = hasText(protagonist)
  const hasSupports = supports.length > 0
  if (!hasProtagonist && !hasSupports) return <p className="outline-sec-preview__empty">（尚未填写）</p>
  return (
    <div className="outline-sec-preview__group">
      {hasProtagonist && (
        <div className="outline-sec-preview__card">
          <div className="outline-sec-preview__card-title">主角{protagonist.姓名 ? ` · ${protagonist.姓名}` : ''}</div>
          <FieldRow label="功能标签" value={formatTags(protagonist.功能标签)} />
          <FieldRow label="初始状态" value={formatStateBlock(protagonist.初始状态)} multiline />
          <FieldRow label="设定终态" value={formatStateBlock(protagonist.设定终态)} multiline />
          <FieldRow label="核心能力" value={protagonist.核心能力} multiline />
          <FieldRow label="动机" value={protagonist.动机 || protagonist.核心动机} multiline />
          <FieldRow label="性格" value={protagonist.性格 || protagonist.性格标签} />
          <FieldRow label="等级路线" value={protagonist.等级路线} multiline />
        </div>
      )}
      {supports.map((c, i) => (
        <div key={i} className="outline-sec-preview__card">
          <div className="outline-sec-preview__card-title">{String(c?.姓名 || `配角 ${i + 1}`)}</div>
          <FieldRow label="功能标签" value={formatTags(c?.功能标签)} />
          <FieldRow label="与主角关系" value={c?.与主角关系} multiline />
          <FieldRow label="基础设定" value={c?.基础设定} multiline />
        </div>
      ))}
    </div>
  )
}

function renderVolumes(data) {
  const entries = data && typeof data === 'object' ? Object.entries(data) : []
  if (!entries.length) return <p className="outline-sec-preview__empty">（尚未填写）</p>
  return (
    <div className="outline-sec-preview__group">
      {entries.map(([key, vol]) => (
        <div key={key} className="outline-sec-preview__card">
          <div className="outline-sec-preview__card-title">{key}</div>
          <FieldRow label="对应章节" value={vol?.对应章节} />
          <FieldRow label="主欲望层" value={vol?.主欲望层} />
          <FieldRow label="本卷故事" value={vol?.本卷故事} multiline />
          <FieldRow label="主角等级变化" value={vol?.主角等级变化} multiline />
          <FieldRow label="主角处境变化" value={vol?.主角处境变化} multiline />
          <FieldRow label="卷末期待位" value={vol?.卷末期待位} multiline />
        </div>
      ))}
    </div>
  )
}

function renderRomance(data) {
  const romance = normalizeRomanceData(data)
  if (!hasText(romance)) return <p className="outline-sec-preview__empty">（尚未填写）</p>
  const targets = Array.isArray(romance.主要感情对象) ? romance.主要感情对象 : []
  return (
    <div className="outline-sec-preview__group">
      <FieldRow label="类型" value={romance.类型} />
      {targets.length > 0 ? targets.map((t, i) => (
        <div key={i} className="outline-sec-preview__card">
          <div className="outline-sec-preview__card-title">{t.姓名 || `感情对象 ${i + 1}`}</div>
          <FieldRow label="关系发展" value={t.与主角关系发展} multiline />
        </div>
      )) : (
        <FieldRow label="主要感情对象" value="" />
      )}
    </div>
  )
}

/** 将区块内容渲染为小白友好的结构化预览（非 JSON） */
export default function OutlineSectionStructuredPreview({ sectionKey, content, title = '当前内容', tag = '只读预览' }) {
  const data = content ?? {}

  let body = null
  if (sectionKey === 'basic') {
    const info = data.小说信息 || {}
    const skeleton = data.叙事骨架 || {}
    const world = data.世界背景 || {}
    body = (
      <div className="outline-sec-preview__group">
        <div className="outline-sec-preview__card">
          <div className="outline-sec-preview__card-title">小说信息</div>
          <FieldRow label="书名" value={info.书名} />
          <FieldRow label="类型" value={info.类型} />
          <FieldRow label="主题" value={info.主题} />
          <FieldRow label="总章节数" value={Number(info.总章节数) > 0 ? `${info.总章节数} 章` : ''} />
        </div>
        <div className="outline-sec-preview__card">
          <div className="outline-sec-preview__card-title">叙事骨架</div>
          <FieldRow label="结构模型" value={skeleton.结构模型} />
          <FieldRow label="读者欲望入口" value={skeleton.读者欲望入口} />
          <FieldRow label="选型依据" value={skeleton.选型依据} multiline />
        </div>
        <FieldRow label="全书故事" value={data.全书故事} multiline />
        <FieldRow label="完美结局画面" value={data.完美结局画面} multiline />
        <div className="outline-sec-preview__card">
          <div className="outline-sec-preview__card-title">世界背景</div>
          <FieldRow label="世界运行规则" value={world.世界运行规则 || world.描述} multiline />
          <FieldRow label="核心矛盾来源" value={world.核心矛盾来源} multiline />
          <FieldRow label="硬限制与代价" value={world.硬限制与代价} multiline />
          <FieldRow label="认知层级" value={world.认知层级} multiline />
        </div>
      </div>
    )
  } else if (sectionKey === 'characters') {
    const charData = data?.核心人物 != null ? data.核心人物 : data
    const romanceData = data?.感情线
    body = (
      <div className="outline-sec-preview__group">
        {renderCharacters(charData)}
        {romanceData != null ? renderRomance(romanceData) : null}
      </div>
    )
  } else if (sectionKey === 'info') {
    body = (
      <>
        <FieldRow label="书名" value={data.书名} />
        <FieldRow label="类型" value={data.类型} />
        <FieldRow label="主题" value={data.主题} />
        <FieldRow label="总章节数" value={data.总章节数 ? `${data.总章节数} 章` : ''} />
      </>
    )
  } else if (sectionKey === 'skeleton') {
    body = (
      <>
        <FieldRow label="结构模型" value={data.结构模型} />
        <FieldRow label="读者欲望入口" value={data.读者欲望入口} />
        <FieldRow label="选型依据" value={data.选型依据} multiline />
      </>
    )
  } else if (sectionKey === 'story' || sectionKey === 'ending') {
    const text = String(data.text || '').trim()
    body = text
      ? <p className="outline-sec-preview__prose">{text}</p>
      : <p className="outline-sec-preview__empty">（尚未填写）</p>
  } else if (sectionKey === 'world') {
    body = (
      <>
        <FieldRow label="世界运行规则" value={data.世界运行规则 || data.描述} multiline />
        <FieldRow label="核心矛盾来源" value={data.核心矛盾来源} multiline />
        <FieldRow label="硬限制与代价" value={data.硬限制与代价} multiline />
        <FieldRow label="认知层级" value={data.认知层级} multiline />
      </>
    )
  } else if (sectionKey === 'cheat') {
    body = (
      <>
        <FieldRow label="名称" value={data.名称 || data.类型} />
        <FieldRow label="作用" value={data.作用 || data.触发与交互} multiline />
        <FieldRow label="使用限制" value={data.使用限制 || data.硬限制} multiline />
      </>
    )
  } else if (sectionKey === 'power') {
    body = renderPowerSystems(data)
  } else if (sectionKey === 'romance') {
    body = renderRomance(data)
  } else if (sectionKey === 'volumes') {
    body = renderVolumes(data)
  } else {
    body = <p className="outline-sec-preview__empty">（尚未填写）</p>
  }

  const showHead = Boolean(title || tag)

  return (
    <section className="outline-sec-preview">
      {showHead && (
        <div className="outline-sec-preview__head">
          {title ? <strong>{title}</strong> : <span />}
          {tag && <span className="outline-sec-preview__tag">{tag}</span>}
        </div>
      )}
      <div className="outline-sec-preview__body">{body}</div>
    </section>
  )
}

/** 从 outline 或 patch 对象渲染区块预览 */
export function OutlineSectionPreviewFromOutline({ outline, sectionKey, title, tag }) {
  const content = extractSectionContent(outline, sectionKey)
  return (
    <OutlineSectionStructuredPreview
      sectionKey={sectionKey}
      content={content}
      title={title}
      tag={tag}
    />
  )
}
