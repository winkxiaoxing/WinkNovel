import './writing-tip-extended-illustrations.css'

const sketchyAssets = import.meta.glob('../assets/writing-tip-sketchy/*.svg', {
  eager: true,
  query: '?raw',
  import: 'default',
})

const iconByName = (name) => {
  const entry = Object.entries(sketchyAssets).find(([path]) => path.endsWith(`/${name}.svg`))
  return entry?.[1] || ''
}

// 21–50 共用一套严格画布；layout 只负责表达关系，不负责制造装饰差异。
const visualConfig = {
  21: { layout: 'orbit', icons: ['target', 'heart', 'balance', 'checklist'], cue: '让欲望、需要和害怕失去的东西，一起进入人物的选择。', focus: ['gear', '选择现场', '想要 × 需要 × 代价'] },
  22: { layout: 'route', icons: ['heart', 'backpack', 'growth', 'flag'], cue: '配角不是临时工具，他也该走完一小段属于自己的路。', focus: ['flag', '配角自己的路', '诉求 → 承担 → 变化 → 去向'] },
  23: { layout: 'cycle', icons: ['key', 'compass', 'alert', 'checklist'], cue: '记忆点要能反复出现，并在压力下发生变化。', focus: ['key', '行为锚点', '平时稳定，危机时变形'] },
  24: { layout: 'fork', icons: ['shield-check', 'eye', 'lightning', 'handshake'], cue: '先让读者相信表面形象，再用有原因的情境揭开另一面。', focus: ['shield-check', '面具裂开', '触发有因，关系有变'] },
  25: { layout: 'bridge', icons: ['link', 'handshake', 'balance', 'heart'], cue: '信任不是一句“我相信你”，而是一次次可验证的兑现。', focus: ['handshake', '信任刻度', '一次承诺，一次证明'] },
  26: { layout: 'filter', icons: ['eye', 'brain', 'hourglass', 'backpack'], cue: '人物可以判断错，但错误必须来自当时真实存在的盲区。', focus: ['brain', '误判链', '信息盲区 → 错选 → 代价'] },
  27: { layout: 'orbit', icons: ['star', 'key', 'balance', 'flag'], cue: '群像不是人人同时抢镜，而是让焦点有秩序地轮换。', focus: ['star', '镜头调度', '一次只照亮少数人'] },
  28: { layout: 'cycle', icons: ['lock', 'eye', 'link', 'lightning'], cue: '秘密每转一圈，都应改变一次行动、关系或风险。', focus: ['lock', '秘密的重量', '隐瞒必须持续改变选择'] },
  29: { layout: 'route', icons: ['target', 'checklist', 'rocket', 'flag'], cue: '新人物先用行动改变局势，读者自然会想知道他是谁。', focus: ['rocket', '出场许可', '先改局势，再报姓名'] },
  30: { layout: 'filter', icons: ['target', 'alert', 'link', 'checklist'], cue: '人物小传只保留能进入场景、影响选择的内容。', focus: ['checklist', '正文可用', '写不进场景的设定就删'] },
  31: { layout: 'stairs', icons: ['target', 'alert', 'backpack', 'strategy'], cue: '升级要换条件、加代价、逼出新方法，而不是只加敌人。', focus: ['mountain', '升级轨道', '条件、代价、方法都变化'] },
  32: { layout: 'fork', icons: ['target', 'balance', 'link', 'lightning'], cue: '争吵只有触碰目标，并改变决定或关系，才算进入剧情。', focus: ['balance', '争的不是话', '目标与关系必须改变'] },
  33: { layout: 'route', icons: ['link', 'ladder', 'handshake', 'flag'], cue: '长篇矛盾要能拆成阶段结果，并从结果里长出下一层。', focus: ['link', '长篇矛盾', '一层结果带出下一层'] },
  34: { layout: 'stairs', icons: ['lock', 'hourglass', 'heart', 'strategy'], cue: '每次升级都让旧办法失效，主角才需要真正改变。', focus: ['strategy', '换规则', '旧办法必须失效'] },
  35: { layout: 'fork', icons: ['heart', 'link', 'hourglass', 'growth'], cue: '两个选项都重要、也都要付出代价，才会形成真正两难。', focus: ['balance', '两难时刻', '得到一个，也会失去一个'] },
  36: { layout: 'orbit', icons: ['eye', 'balance', 'lock', 'compass'], cue: '把双方都写到“有理由”，对立才不只是好人与坏人。', focus: ['compass', '双方都合理', '立场会随信息移动'] },
  37: { layout: 'filter', icons: ['flag', 'hourglass', 'lock', 'balance'], cue: '目标不能丢、期限正在逼近、退路又被关闭，选择才成立。', focus: ['lock', '关闭退路', '等待本身也会失败'] },
  38: { layout: 'cycle', icons: ['alert', 'backpack', 'strategy', 'checklist'], cue: '每一道困难承担不同作用，并把影响带进下一轮。', focus: ['mountain', '阻碍有分工', '每一关留下新条件'] },
  39: { layout: 'bridge', icons: ['strategy', 'handshake', 'backpack', 'key'], cue: '解决方式来自人物优势，胜利也可以靠交换与放弃。', focus: ['key', '换一种赢法', '信息、交换、牺牲'] },
  40: { layout: 'orbit', icons: ['target', 'heart', 'alert', 'star'], cue: '高潮让核心目标、关键关系和最大代价在同一刻汇流。', focus: ['star', '高潮汇流', '目标 × 关系 × 最大代价'] },
  41: { layout: 'route', icons: ['target', 'checklist', 'flag', 'growth'], cue: '一章只抓住一个核心变化，结尾状态必须不同。', focus: ['growth', '本章变化', '章尾状态 ≠ 章首'] },
  42: { layout: 'cycle', icons: ['target', 'mountain', 'flag', 'checklist'], cue: '场景不是记录经过，而是完成一次目标受阻后的变化。', focus: ['flag', '场景闭环', '目标 → 阻碍 → 结果'] },
  43: { layout: 'filter', icons: ['hourglass', 'rocket', 'heart', 'lightbulb'], cue: '重复过程压缩，关键选择和情绪转折展开。', focus: ['hourglass', '快慢旋钮', '过程快，选择慢'] },
  44: { layout: 'funnel', icons: ['target', 'link', 'flag', 'checklist'], cue: '先确定本章唯一结果，再合并、移动或删除旁支。', focus: ['funnel', '一章一件事', '只留下核心结果'] },
  45: { layout: 'bridge', icons: ['key', 'handshake', 'alert', 'hourglass'], cue: '过渡段也要给下一场戏增加信息、关系或风险。', focus: ['link', '过渡也推进', '信息、关系或风险'] },
  46: { layout: 'route', icons: ['rocket', 'compass', 'alert', 'books'], cue: '先发生动作，再补坐标与必要前情，开场才不会原地热身。', focus: ['rocket', '开场三秒', '动作 + 坐标 + 异常'] },
  47: { layout: 'fork', icons: ['question', 'rocket', 'present', 'lightning'], cue: '章末留下具体问题，并让答案直接牵动下一步处境。', focus: ['question', '具体钩子', '下一章必须推进答案'] },
  48: { layout: 'filter', icons: ['books', 'hourglass', 'key', 'flag'], cue: '没有新选择、关系变化和不可替代信息的过程，可以跳过。', focus: ['funnel', '跳过测试', '无选择、无变化就省略'] },
  49: { layout: 'cycle', icons: ['target', 'strategy', 'link', 'heart'], cue: '让目标、手段和情绪轮换，上章结果成为本章条件。', focus: ['gear', '章节换气', '目标、手段、情绪轮换'] },
  50: { layout: 'stairs', icons: ['target', 'balance', 'flag', 'growth'], cue: '章节边界跟着一次完整变化走，不跟着固定字数走。', focus: ['balance', '章节边界', '一次完整的状态变化'] },
}

const tones = ['coral', 'amber', 'indigo', 'teal']

function SketchIcon({ name }) {
  return <span className="tip-extended-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconByName(name) }} />
}

function Node({ point, icon, index }) {
  return (
    <div className={`tip-extended-node is-${tones[index]} is-node-${index}`}>
      <span className="tip-extended-node-index">{String(index + 1).padStart(2, '0')}</span>
      <span className="tip-extended-node-mark"><SketchIcon name={icon} /></span>
      <strong>{point?.title || '让局面继续变化'}</strong>
    </div>
  )
}

const connectorPaths = {
  route: ['M176 128 C195 116 208 116 226 128', 'M376 128 C395 141 408 141 426 128', 'M576 128 C595 116 608 116 626 128'],
  stairs: ['M176 172 C201 167 211 153 226 146', 'M368 136 C392 129 408 113 426 105', 'M576 96 C599 89 608 72 626 66'],
  orbit: ['M196 71 C248 73 285 90 326 111', 'M604 71 C552 73 515 90 474 111', 'M196 176 C248 171 285 151 326 132', 'M604 176 C552 171 515 151 474 132'],
  fork: ['M370 58 C325 65 279 82 218 106', 'M430 58 C475 65 521 82 582 106', 'M218 146 C274 172 322 185 370 190', 'M582 146 C526 172 478 185 430 190'],
  bridge: ['M176 156 C211 121 250 99 275 91', 'M375 91 C392 85 408 85 425 91', 'M525 91 C550 99 589 121 624 156'],
  cycle: ['M198 64 C322 30 478 30 602 64', 'M654 92 C686 118 686 146 654 172', 'M602 198 C478 224 322 224 198 198', 'M146 172 C114 146 114 118 146 92'],
  filter: ['M196 71 C253 75 291 94 326 111', 'M196 176 C253 171 291 151 326 132', 'M474 111 C509 94 547 75 604 71', 'M474 132 C509 151 547 171 604 176'],
  funnel: ['M196 71 C253 75 291 94 326 111', 'M196 176 C253 171 291 151 326 132', 'M474 121 C519 121 557 96 604 80', 'M474 126 C519 132 557 157 604 174'],
}

function Connector({ layout, number }) {
  return (
    <svg className="tip-extended-connectors" viewBox="0 0 800 236" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <marker id={`tip-extended-arrow-${number}-main`} viewBox="0 0 10 10" refX="8.3" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path className="is-marker-main" d="M 0 0 L 10 5 L 0 10 z" fill="#d1644b" />
        </marker>
        <marker id={`tip-extended-arrow-${number}-secondary`} viewBox="0 0 10 10" refX="8.3" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#4d9187" />
        </marker>
      </defs>
      {(connectorPaths[layout] || connectorPaths.route).map((path, index) => (
        <g key={path}>
          <path fill="none" className="tip-extended-pencil-echo" d={path} transform={index % 2 ? 'translate(1.2 -0.8)' : 'translate(-0.8 1)'} />
          <path
            fill="none"
            className={index === 0 ? 'is-main' : 'is-secondary'}
            d={path}
            markerEnd={`url(#tip-extended-arrow-${number}-${index === 0 ? 'main' : 'secondary'})`}
          />
        </g>
      ))}
    </svg>
  )
}

function Focus({ focus, layout }) {
  return (
    <div className={`tip-extended-focus is-${layout}`}>
      <SketchIcon name={focus[0]} />
      <span>
        <strong>{focus[1]}</strong>
        <small>{focus[2]}</small>
      </span>
    </div>
  )
}

export default function WritingTipExtendedIllustration({ tip }) {
  const number = Number(tip?.id?.match(/\d+$/)?.[0])
  const config = visualConfig[number] || visualConfig[21]
  const points = tip?.points?.slice(0, 4) || []
  const conclusion = tip?.checklist || '让这一步改变人物、信息、关系或局势。'
  const section = number <= 30 ? 'character' : number <= 40 ? 'conflict' : 'rhythm'

  return (
    <figure className={`tip-art tip-extended tip-extended--${config.layout} tip-extended--${section} tip-extended--${number}`} aria-labelledby={`tip-extended-title-${number}`}>
      <figcaption>
        <span>手绘图解 · {String(number).padStart(2, '0')}</span>
        <strong id={`tip-extended-title-${number}`}>{tip.title}</strong>
      </figcaption>
      <div className="tip-extended-scene" role="img" aria-label={`${tip.title}：${points.map((point) => point.title).join('；')}`}>
        <p className="tip-art-teaching-cue"><span>写作示范</span><strong>{config.cue}</strong></p>
        <div className="tip-extended-board">
          <Connector layout={config.layout} number={number} />
          <Focus focus={config.focus} layout={config.layout} />
          <div className="tip-extended-nodes">
            {points.map((point, index) => <Node point={point} icon={config.icons[index]} index={index} key={point.title} />)}
          </div>
        </div>
        <p className="tip-refined-conclusion"><span>一眼验收</span><strong>{conclusion}</strong></p>
      </div>
    </figure>
  )
}
