import './writing-tip-illustration.css'
import {
  SketchTenChapters,
  SketchExpectation,
  SketchInfoBaskets,
  SketchOpeningChecks,
  SketchCharacterProof,
  SketchConcreteGoal,
  SketchTraitFork,
  SketchGrowthStairs,
  SketchOverpowered,
  SketchUsefulFlaw,
  SketchMotive,
  SketchLikable,
  SketchOrdinaryHero,
  SketchDualLeads,
} from './WritingTipSketchIllustrations'
import WritingTipLyricIllustration from './WritingTipLyricIllustrations'
import WritingTipExtendedIllustration from './WritingTipExtendedIllustrations'

function IllustrationFrame({ id, label, title, className = '', children }) {
  return (
    <figure className={`tip-illustration ${className}`} aria-labelledby={`${id}-title`}>
      <figcaption>
        <span>{label}</span>
        <strong id={`${id}-title`}>{title}</strong>
      </figcaption>
      {children}
    </figure>
  )
}

function OpeningTimeline({ tip }) {
  const labels = ['300字', '1000字', '3000字', '章末']
  const notes = ['先发生事情', '主角目标出现', '状态产生变化', '留下具体问题']

  return (
    <figure className="tip-illustration tip-illustration--timeline" aria-labelledby="tip-illustration-001-title">
      <figcaption>
        <span>开篇图解</span>
        <strong id="tip-illustration-001-title">三千字不是写满，而是连续完成四次推进</strong>
      </figcaption>
      <div className="tip-timeline" aria-label="开篇三千字推进时间轴">
        {tip.points.slice(0, 4).map((point, index) => (
          <div className="tip-timeline-step" key={point.title}>
            <div className="tip-timeline-scale">
              <span>{labels[index]}</span>
              <i aria-hidden="true" />
            </div>
            <strong>{notes[index]}</strong>
            <small>{point.title}</small>
          </div>
        ))}
      </div>
      <div className="tip-illustration-footnote">
        <span>读者的注意力</span>
        <i aria-hidden="true" />
        <strong>每到一个节点，都要得到新信息或新结果</strong>
      </div>
    </figure>
  )
}

function GoldenThreeChapters({ tip }) {
  const chapters = [
    { no: '第一章', action: '提出问题', result: '读者知道要追什么' },
    { no: '第二章', action: '主角行动', result: '问题开始发生变化' },
    { no: '第三章', action: '兑现回报', result: '解决一层，再抬高一层' },
  ]
  return (
    <IllustrationFrame
      id="tip-illustration-002"
      label="三章图解"
      title="黄金三章不是三个开头，而是一段完整的小闭环"
      className="tip-illustration--chapters"
    >
      <div className="tip-chapter-arc">
        {chapters.map((chapter, index) => (
          <div className="tip-chapter-card" key={chapter.no}>
            <span>{chapter.no}</span>
            <i style={{ '--tip-bar-height': `${42 + index * 21}%` }} aria-hidden="true" />
            <strong>{chapter.action}</strong>
            <small>{tip.points[index]?.title || chapter.result}</small>
          </div>
        ))}
      </div>
      <div className="tip-diagram-verdict">
        <span>删除测试</span>
        <strong>删掉任何一章，目标—行动—结果都应该断裂</strong>
      </div>
    </IllustrationFrame>
  )
}

function FirstSentence({ tip }) {
  return (
    <IllustrationFrame
      id="tip-illustration-003"
      label="起句图解"
      title="第一句话的任务，是制造一个必须继续读的瞬间"
      className="tip-illustration--first-line"
    >
      <div className="tip-line-compare">
        <div className="is-weak">
          <span>通用开头</span>
          <p>清晨，第一缕阳光照进安静的房间。</p>
          <small>换一本小说仍然成立</small>
        </div>
        <div className="is-strong">
          <span>有效起句</span>
          <p>门锁正在从外面转动，可她明明独居。</p>
          <small>动作发生，同时出现异常</small>
        </div>
      </div>
      <div className="tip-line-formula">
        {['正在发生的动作', '不正常的细节', '连接本章冲突'].map((text, index) => (
          <div key={text}><span>{index + 1}</span><strong>{tip.points[index]?.title || text}</strong></div>
        ))}
      </div>
    </IllustrationFrame>
  )
}

function ConflictCollision({ tip }) {
  return (
    <IllustrationFrame
      id="tip-illustration-004"
      label="冲突图解"
      title="自然冲突来自目标相撞，不是作者突然安排争吵"
      className="tip-illustration--conflict"
    >
      <div className="tip-conflict-goals">
        <div><span>主角目标</span><strong>今天必须拿到通行证</strong><small>{tip.points[0]?.title}</small></div>
        <i aria-hidden="true">×</i>
        <div><span>对手目标</span><strong>绝不能放任何人通过</strong><small>{tip.points[1]?.title}</small></div>
      </div>
      <div className="tip-conflict-outcomes">
        <div><span>计划被迫改变</span><strong>{tip.points[2]?.title}</strong></div>
        <b aria-hidden="true">→</b>
        <div><span>局势留下后果</span><strong>{tip.points[3]?.title}</strong></div>
      </div>
    </IllustrationFrame>
  )
}

function CharacterEntrance({ tip }) {
  return (
    <IllustrationFrame
      id="tip-illustration-005"
      label="登场图解"
      title="让主角在做决定时出现，读者才有东西可以记住"
      className="tip-illustration--entrance"
    >
      <div className="tip-entrance-stage">
        <div className="tip-entrance-task">
          <span>具体任务</span>
          <strong>救人，还是保住唯一的证据？</strong>
          <small>{tip.points[0]?.title}</small>
        </div>
        <div className="tip-entrance-spotlight">
          <i aria-hidden="true" />
          <span aria-hidden="true">人</span>
          <strong>做出有代价的选择</strong>
        </div>
        <div className="tip-entrance-memory">
          <span>读者记住</span>
          <strong>原则 + 方法 + 后果</strong>
          <small>{tip.points[3]?.title}</small>
        </div>
      </div>
      <div className="tip-entrance-proof">
        <span>{tip.points[1]?.title}</span><i aria-hidden="true">+</i><span>{tip.points[2]?.title}</span>
      </div>
    </IllustrationFrame>
  )
}

function SettingFilter({ tip }) {
  return (
    <IllustrationFrame
      id="tip-illustration-006"
      label="设定图解"
      title="设定先经过“是否影响当前行动”的过滤器"
      className="tip-illustration--setting"
    >
      <div className="tip-setting-flow">
        <div className="tip-setting-pile">
          <span>世界观资料库</span>
          <div><i>历史</i><i>等级</i><i>地理</i><i>宗门</i><i>术语</i><i>规则</i></div>
        </div>
        <div className="tip-setting-filter">
          <span aria-hidden="true">▽</span>
          <strong>当前必须知道？</strong>
          <small>{tip.points[0]?.title}</small>
        </div>
        <div className="tip-setting-output">
          <span>现在写</span>
          <strong>会改变人物选择的规则</strong>
          <small>{tip.points[1]?.title}</small>
        </div>
      </div>
      <div className="tip-setting-later"><span>其余设定</span><strong>等人物真正用到时再说</strong></div>
    </IllustrationFrame>
  )
}

export default function WritingTipIllustration({ tip, eager = false }) {
  const illustrations = {
    'tip-001': OpeningTimeline,
    'tip-002': GoldenThreeChapters,
    'tip-003': FirstSentence,
    'tip-004': ConflictCollision,
    'tip-005': CharacterEntrance,
    'tip-006': SettingFilter,
    'tip-007': SketchTenChapters,
    'tip-008': SketchExpectation,
    'tip-009': SketchInfoBaskets,
    'tip-010': SketchOpeningChecks,
    'tip-011': SketchCharacterProof,
    'tip-012': SketchConcreteGoal,
    'tip-013': SketchTraitFork,
    'tip-014': SketchGrowthStairs,
    'tip-015': SketchOverpowered,
    'tip-016': SketchUsefulFlaw,
    'tip-017': SketchMotive,
    'tip-018': SketchLikable,
    'tip-019': SketchOrdinaryHero,
    'tip-020': SketchDualLeads,
  }
  if (tip?.format === 'lyric' || String(tip?.id || '').startsWith('lyric-')) {
    return <WritingTipLyricIllustration tip={tip} eager={eager} />
  }
  const Illustration = illustrations[tip?.id]
  if (Illustration) return <Illustration tip={tip} />
  if (/^tip-(02[1-9]|0[3-4][0-9]|050)$/.test(tip?.id || '')) return <WritingTipExtendedIllustration tip={tip} />
  return null
}
