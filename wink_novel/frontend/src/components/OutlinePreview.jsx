import { PowerSystem, VolumeCard } from './OutlineShared'
import { useAppNotice } from './common/useAppNotice'

/**
 * 大纲预览确认面板
 */
export default function OutlinePreview({ outline, onConfirm, onRegenerate, saving, error }) {
  useAppNotice(error, {
    id: 'outline-preview-error',
    title: '大纲操作未完成',
  })
  if (!outline) return null

  const info     = outline.小说信息 || {}
  const chars    = outline.核心人物 || {}
  const volumes  = outline.卷结构 || {}
  const romance  = outline.感情线 || {}
  const worldBackground = outline.世界背景
  const worldSections =
    worldBackground && typeof worldBackground === 'object' && !Array.isArray(worldBackground)
      ? Object.entries(worldBackground).filter(([, v]) => String(v ?? '').trim() !== '')
      : null
  const cheatSetting = outline.金手指设置 || outline.系统设置
  const cheatAction = String(
    (cheatSetting && typeof cheatSetting === 'object' && !Array.isArray(cheatSetting))
      ? (cheatSetting.作用 ?? cheatSetting.触发与交互 ?? '')
      : (typeof cheatSetting === 'string' ? cheatSetting : '')
  ).trim()
  const cheatName = String(
    (cheatSetting && typeof cheatSetting === 'object' && !Array.isArray(cheatSetting))
      ? (cheatSetting.名称 ?? cheatSetting.类型 ?? '')
      : ''
  ).trim()
  const rawLimits = (cheatSetting && typeof cheatSetting === 'object' && !Array.isArray(cheatSetting))
    ? (cheatSetting.使用限制 ?? cheatSetting.硬限制 ?? '')
    : ''
  const cheatLimits = Array.isArray(rawLimits)
    ? rawLimits.map(x => String(x).trim()).filter(Boolean).join('；')
    : String(rawLimits ?? '').trim()

  return (
    <div className="outline-preview">
      <h2>大纲预览</h2>
      <p className="outline-hint">请确认以下大纲内容，确认后将创建小说工作空间</p>
      <section className="outline-section">
        <h3>📚 小说信息</h3>
        <table className="info-table">
          {Object.entries(info).map(([k, v]) => (
            <tr key={k}><td className="info-key">{k}</td><td>{String(v)}</td></tr>
          ))}
        </table>
      </section>

      {outline.世界背景 && (
        <section className="outline-section">
          <h3>🌍 世界背景</h3>
          {worldSections ? (
            <div className="outline-kv-grid">
              {worldSections.map(([k, v]) => (
                <div key={k} className="outline-kv-card">
                  <div className="outline-kv-title">{k}</div>
                  <p className="outline-kv-body">{String(v)}</p>
                </div>
              ))}
            </div>
          ) : (
            <p className="outline-text">{String(worldBackground)}</p>
          )}
        </section>
      )}

      {(cheatName || cheatAction || cheatLimits) && (
        <section className="outline-section">
          <h3>⚙️ 金手指设置</h3>
          <div className="outline-cheat-grid">
            <div className="outline-cheat-card">
              <div className="outline-kv-title">名称</div>
              <p className="outline-kv-body">{cheatName || '（未填写）'}</p>
            </div>
            <div className="outline-cheat-card">
              <div className="outline-kv-title">作用</div>
              <p className="outline-kv-body">{cheatAction || '（未填写）'}</p>
            </div>
            <div className="outline-cheat-card">
              <div className="outline-kv-title">使用限制</div>
              <p className="outline-kv-body">{cheatLimits || '（未填写）'}</p>
            </div>
          </div>
        </section>
      )}

      {outline.力量体系?.length > 0 && (
        <section className="outline-section">
          <h3>⚡ 力量体系</h3>
          {outline.力量体系.map((sys, i) => <PowerSystem key={i} sys={sys} />)}
        </section>
      )}

      {Object.keys(chars).length > 0 && (
        <section className="outline-section">
          <h3>👤 核心人物</h3>
          {Object.entries(chars).map(([role, data]) => (
            <div key={role} className="char-item">
              <strong>{role}{data.姓名 && data.姓名 !== role ? `·${data.姓名}` : ''}</strong>
              {data.初始状态 && (
                <p>初始：{[data.初始状态.身份, data.初始状态.等级, data.初始状态.处境].filter(Boolean).join(' · ')}</p>
              )}
              {data.设定终态 && (
                <p className="char-final">终态：{typeof data.设定终态 === 'object'
                  ? [data.设定终态.身份, data.设定终态.等级].filter(Boolean).join(' · ')
                  : data.设定终态}
                </p>
              )}
              {data.等级路线 && <p>等级路线：{data.等级路线}</p>}
              {data.动机 && <p className="char-motivation">动机：{data.动机}</p>}
              {data.核心能力 && <p>核心能力：{data.核心能力}</p>}
              {data.初始身份 && !data.初始状态 && <p>初始身份：{data.初始身份}</p>}
              {data.最终身份 && <p className="char-final">最终身份：{data.最终身份}</p>}
              {data.关系走向 && <p>关系走向：{data.关系走向}</p>}
              {!data.初始状态 && !data.初始身份 && data.身份 && <p>{data.身份}</p>}
              {data.核心动机 && <p className="char-motivation">动机：{data.核心动机}</p>}
            </div>
          ))}
        </section>
      )}

      {romance.类型 && romance.类型 !== '无' && (
        <section className="outline-section">
          <h3>💞 感情线</h3>
          <p className="outline-text">类型：{romance.类型}</p>
          {Array.isArray(romance.主要感情对象) && romance.主要感情对象.length > 0 ? (
            romance.主要感情对象.map((r, i) => (
              <div key={i} className="char-item">
                {r.姓名 && <strong>{r.姓名}</strong>}
                {r.与主角关系发展 && <p>{r.与主角关系发展}</p>}
              </div>
            ))
          ) : (
            <p className="outline-text section-hint">（暂无主要感情对象条目）</p>
          )}
        </section>
      )}

      {Object.keys(volumes).length > 0 && (
        <section className="outline-section">
          <h3>📖 卷结构</h3>
          {Object.entries(volumes).map(([vol, data]) => (
            <VolumeCard key={vol} vol={vol} data={data} />
          ))}
        </section>
      )}

      <div className="form-actions">
        <button className="btn-ghost" onClick={onRegenerate} disabled={saving}>重新生成</button>
        <button className="btn-primary" onClick={onConfirm} disabled={saving}>
          {saving ? '创建中...' : '确认，创建工作空间 →'}
        </button>
      </div>
    </div>
  )
}
