const PREVIEW_FIELDS = [
  { key: '章节名称', label: '章节名称', zone: '标题' },
  { key: '本章剧情', label: '本章剧情', primary: true, zone: '主线' },
  { key: '本章目标', label: '本章目标', zone: '推进' },
  { key: '主角修为变化', label: '主角修为变化', zone: '推进' },
  { key: '关键事件', label: '关键事件', list: true, zone: '推进' },
  { key: '场景设定', label: '场景 / 出场', zone: '场景' },
  { key: '冲突', label: '冲突 / 阻碍', zone: '场景' },
  { key: '伏笔', label: '伏笔', zone: '钩子' },
  { key: '章末钩子', label: '章末钩子', hook: true, zone: '钩子' },
]

const ZONE_ORDER = ['标题', '主线', '推进', '场景', '钩子']

function splitLines(text) {
  return String(text || '')
    .split(/\n+/)
    .map((s) => s.replace(/^[\s\-•·*\d.)、]+/, '').trim())
    .filter(Boolean)
}

function fieldText(draft, key) {
  return String(draft?.[key] || '').trim()
}

function renderFieldCell(f, draft) {
  const raw = fieldText(draft, f.key)
  const empty = !raw
  const lines = f.list && raw ? splitLines(raw) : null
  return (
    <div
      key={f.key}
      className={[
        'plan-preview__cell',
        f.primary ? 'plan-preview__cell--primary' : '',
        f.hook ? 'plan-preview__cell--hook' : '',
        empty ? 'plan-preview__cell--empty' : '',
      ].filter(Boolean).join(' ')}
    >
      <h5 className="plan-preview__cell-label">{f.label}</h5>
      {empty ? (
        <p className="plan-preview__cell-empty">（未填写）</p>
      ) : lines && lines.length > 1 ? (
        <ul className="plan-preview__list">
          {lines.map((line, i) => <li key={i}>{line}</li>)}
        </ul>
      ) : (
        <p className="plan-preview__cell-text">{raw}</p>
      )}
    </div>
  )
}

export default function ChapterPlanPreview({
  draft = {},
  chapterNum,
  chapterTitle,
  statusLabel,
  statusCls,
  showEmptyFields = false,
  embedded = false,
}) {
  const plot = fieldText(draft, '本章剧情')
  const fieldsToShow = showEmptyFields
    ? PREVIEW_FIELDS
    : PREVIEW_FIELDS.filter((f) => fieldText(draft, f.key))

  if (!showEmptyFields && !plot && fieldsToShow.length === 0) {
    return (
      <div className="plan-preview plan-preview--empty">
        <p>暂无剧情规划，可使用「AI 协助」生成或手动填写。</p>
      </div>
    )
  }

  const zones = ZONE_ORDER.map((zoneName) => ({
    name: zoneName,
    fields: fieldsToShow.filter((f) => f.zone === zoneName),
  })).filter((z) => z.fields.length > 0)

  return (
    <div className={`plan-preview${embedded ? ' plan-preview--embedded' : ''}`}>
      {!embedded && (
        <div className="plan-preview__head">
          <div>
            <h4 className="plan-preview__title">
              第 {chapterNum} 章
              {(chapterTitle || fieldText(draft, '章节名称')) && (
                <span className="plan-preview__subtitle">
                  · {chapterTitle || fieldText(draft, '章节名称')}
                </span>
              )}
            </h4>
            {plot && (
              <span className="plan-preview__meta">本章剧情 {plot.length} 字</span>
            )}
          </div>
          {statusLabel && <span className={statusCls || 'plan-detail-card__status'}>{statusLabel}</span>}
        </div>
      )}

      {zones.map((zone) => (
        <section key={zone.name} className="plan-preview__zone">
          <h5 className="plan-preview__zone-title">{zone.name}</h5>
          <div className="plan-preview__zone-body">
            {zone.fields.map((f) => renderFieldCell(f, draft))}
          </div>
        </section>
      ))}
    </div>
  )
}
