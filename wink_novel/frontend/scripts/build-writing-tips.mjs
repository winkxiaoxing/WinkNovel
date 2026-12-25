#!/usr/bin/env node
/**
 * Rebuild frontend/src/data/writingTips.json from WENAN.md + curated banks
 * distilled from videos_design/干货.
 * Usage: node scripts/build-writing-tips.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, '../../..')
const mdPath = join(root, 'videos_design/WENAN.md')
const outPath = join(__dirname, '../src/data/writingTips.json')

function categoryByNumber(n) {
  if (n <= 10) return '开篇'
  if (n <= 30) return '人物'
  if (n <= 40) return '情节'
  if (n <= 50) return '节奏'
  if (n <= 60) return '爽点'
  if (n <= 70) return '感情'
  if (n <= 80) return '配角'
  return '结构'
}

function splitTitle(title) {
  const marks = ['为什么', '怎样', '到底', '如何', '什么时候', '什么样的', '哪些', '多久']
  for (const mark of marks) {
    const idx = title.indexOf(mark)
    if (idx > 1 && idx < title.length - 2) return [title.slice(0, idx), title.slice(idx)]
  }
  const mid = Math.ceil(title.length / 2)
  return [title.slice(0, mid), title.slice(mid)]
}

const BANKS = {
  开篇: [
    { title: '前三行先同步危机', detail: '开篇最强的不是介绍，是让读者和主角同时掉进异常。环境越极端，好奇心越重，设定可以后补。' },
    { title: '先闻其名再出场', detail: '用路人对话侧写逼格与传闻，人未到场先立人设。读者会自己追问：他到底是谁。' },
    { title: '羞辱要为后面打脸蓄力', detail: '退婚、当众否定、天才变废柴之所以管用，是因为屈辱写透了，兑现时才够狠。' },
    { title: '危机要大到逃不掉', detail: '亡国、灭门、倒计时这类开局能立刻加压。读者留下，是想看主角怎么在死局里走活。' },
  ],
  人物: [
    { title: '用人物视角接管感官', detail: '少用上帝旁观，多让读者跟着主角的眼睛、心跳和判断走。镜头一拉远，刚起来的情绪就断。' },
    { title: '先让读者在逻辑上认可', detail: '救人、冒险、退让都要有收益或代价。逻辑站住后，情感投入才不会被骂成圣母。' },
    { title: '关系要靠共患难长出来', detail: '一起挨过伤、扛过局，配角才从工具人变成软肋。以后豁命去救，读者才会觉得理所当然。' },
    { title: '欲望写具体才有戏', detail: '“想变强”太虚；“三天内过考核/夺回令牌”才能逼出阻碍、选择和结果。' },
  ],
  情节: [
    { title: '冲突来自两方目标互斥', detail: '吵架和打斗只是外表。真正冲突是两边都合理，却没法同时得逞，于是必须出手。' },
    { title: '升级靠规则变化不靠加人', detail: '多几个打手不等于升级。时间限制、身份牵连、资源切断，才会逼出新解法。' },
    { title: '内部冲突要逼出取舍', detail: '主角既要赢外面的对手，也要面对自己无法兼得的需求。选择有重量，情节才有记忆点。' },
    { title: '解决后必须留下新后果', detail: '打赢只是过程。身份、关系、资源至少改一项，下一场冲突才有新燃料。' },
  ],
  节奏: [
    { title: '每章只盯一个有效变化', detail: '写完用一句话说清本章改变了什么。若只能说“继续调查”，说明目标还不够硬。' },
    { title: '平缓处塞进有效信息', detail: '赶路、训练、过渡也能塞线索、关系变或对手动作，别只记流水过程。' },
    { title: '高潮处砍解释留动作', detail: '关键选择发生时句子要短、信息要密。背景说明挪到前后，节奏才不塌。' },
    { title: '旧问题收口时生新问题', detail: '给一次回报后，立刻抬高代价或扩大牵连，追读感才会连续而不疲。' },
  ],
  爽点: [
    { title: '爽前先把期待钉死', detail: '读者要清楚主角想得到什么、被谁压着、成功后世界会怎样。期待不足，赢了也无感。' },
    { title: '压抑要合理且有期限', detail: '压是为了蓄力，不是无限受辱。压得越久，回报越要明确，否则只剩憋屈。' },
    { title: '兑现要看得见收益', detail: '身份、资源、关系或目标进度至少跳一格。全场震惊却无收益，爽感会空。' },
    { title: '重复情绪不重复过程', detail: '同类爽感可以反复给，但触发条件、对手和代价必须换。否则读者会提前喊剧透。' },
  ],
  感情: [
    { title: '先写关系代价再写心动', detail: '突然相爱最假。先让两人因目标结盟、因利益冲突、因共患难产生依赖，心动才站得住。' },
    { title: '误会要服务人物需求', detail: '为误会而误会只会烦。误会应来自信息差或立场冲突，并改变下一步行动。' },
    { title: '暧昧靠克制不靠堆甜', detail: '点到为止的试探、回避和反问，比连续糖分轰炸更抓人。氛围比直白表白更有后劲。' },
    { title: '分手要有不可逆损失', detail: '说散就散没有重量。必须让身份、信任或共同目标碎掉一块，读者才会心疼。' },
  ],
  配角: [
    { title: '反派要有自己的正当理由', detail: '反派不是专职捣乱。他在维护规则、争夺利益或保护自己的人，对立才会可信。' },
    { title: '配角高光别抢走因果', detail: '配角可以帅，但关键转折仍要落在主角选择上。否则主角会变成旁观者。' },
    { title: '工具人一眼假的原因', detail: '出场只为送线索、送装备、送羞辱，离场后世界毫无缺口。给欲望，他才像真人。' },
    { title: '退场要收完关系账', detail: '重要角色离开前，把恩怨、承诺和未解线结清或转交。否则读者会觉得作者弃子。' },
  ],
  结构: [
    { title: '长线目标拆成可完成副本', detail: '主线太远读者等不及。把大目标拆成阶段小胜，每段都有结果，中段才不塌。' },
    { title: '中点要让旧计划失效', detail: '不是简单失败，而是证明主角对敌人或规则的理解从一开始就不完整，必须换策略。' },
    { title: '支线要给主线回流资源', detail: '支线可以热闹，但结束时要带回信息、盟友或代价。否则就是跑偏。' },
    { title: '设定只在影响行动时出现', detail: '等级、历史、体系都应进入选择与后果。开篇说明书越全，劝退越快。' },
  ],
}

const WHY = {
  开篇: ['读者前三十秒只问：追不追得下去。', '开篇留人，靠的是问题而不是完整世界观。'],
  人物: ['人物立住，后面冲突才有人替他心疼。', '读者记住的是选择，不是设定表。'],
  情节: ['热闹不等于冲突，互斥目标才等于冲突。', '每次解决都要改代价，故事才会向前滚。'],
  节奏: ['字数多不代表推进，变化密度才代表节奏。', '读者厌的是重复空转，不是篇幅本身。'],
  爽点: ['爽感是期待被兑现，不是围观惊呼。', '没有压抑的胜利，读起来像放空炮。'],
  感情: ['感情线靠代价生长，不靠作者宣布相爱。', '情绪要落到行动，哭和生气才不够。'],
  配角: ['配角有欲望，世界才立体。', '工具人退场后，故事不该毫无缺口。'],
  结构: ['结构是让读者持续看见进展的轨道。', '中段崩溃，多半是开篇目标失去新压力。'],
}

const ANTI = {
  开篇: '最常见翻车：天气、履历、设定连开三页，事情还没发生。',
  人物: '最常见翻车：标签很多，关键局里却谁都能替他做决定。',
  情节: '最常见翻车：靠突然发脾气制造对立，双方其实没什么夺不走。',
  节奏: '最常见翻车：章章都有事件，局势却一动不动。',
  爽点: '最常见翻车：打脸现场很吵，身份资源关系全没变。',
  感情: '最常见翻车：甜得很勤，关系代价一行没有。',
  配角: '最常见翻车：反派出场只为被打，打完世界照旧。',
  结构: '最常见翻车：大纲很全，落笔后仍在原地打转。',
}

const HOW = {
  开篇: ['落笔时先写正在发生的异常，再补最小必要信息。', '把设定拆进行动后果里，别先发说明书。'],
  人物: ['关键局里只保留他能做、别人做不了的选择。', '写行动前先回答：失败他会失去什么。'],
  情节: ['先写清双方想要的结果，再安排无法兼得的阻碍。', '解决一场冲突时，故意留下下一场的导火索。'],
  节奏: ['章末用一句话验收：局势比章首多了哪一块变化。', '高潮段落删解释、留动作，信息密度拉满。'],
  爽点: ['爽点前先让读者看见压制与明确期待。', '兑现时写清收益落在身份、资源还是关系上。'],
  感情: ['先写共同目标与互相掣肘，再写靠近。', '用一次有代价的选择证明关系重量。'],
  配角: ['给配角独立欲望，再让欲望与主角相撞。', '退场前结清承诺、恩怨或把线索转交。'],
  结构: ['把长线目标拆成可完成的阶段副本。', '中点设计一次让旧理解失效的不可逆变化。'],
}

function expandPoint(point, tip, idx) {
  const base = point.detail.replace(/[。！？]+$/, '')
  let detail
  if (idx % 3 === 2) detail = `${base}。${ANTI[tip.category]}`
  else detail = `${base}。${WHY[tip.category][idx % WHY[tip.category].length]}`
  if (detail.length < 70) {
    const how = HOW[tip.category][idx % HOW[tip.category].length]
    if (!detail.includes(how.slice(0, 6))) detail = `${detail.replace(/。$/, '')}。${how}`
  }
  if (!detail.endsWith('。')) detail += '。'
  if (detail.length > 140) detail = `${detail.slice(0, 138).replace(/[，、；：\s]+$/, '')}。`
  return { title: point.title, detail }
}

function desiredCount(number) {
  const seed = (number * 13 + 7) % 10
  if (seed <= 5) return 4
  if (seed <= 7) return 5
  return 6
}

function buildPoints(tip, rawPoints) {
  const target = desiredCount(tip.number)
  const bank = BANKS[tip.category] || []
  let points = rawPoints.map((p, i) => expandPoint(p, tip, i))
  const used = new Set(points.map((p) => p.title))
  if (points.length > target) points = points.slice(0, target)
  else {
    for (const b of bank) {
      if (points.length >= target) break
      if (used.has(b.title)) continue
      used.add(b.title)
      points.push({ title: b.title, detail: b.detail })
    }
  }
  return points.slice(0, Math.max(4, Math.min(6, points.length)))
}

function checklist(cat) {
  return {
    开篇: '开篇留下的问题，必须能在后文用行动回答。',
    人物: '换掉姓名后剧情仍能原样走，人就还没立住。',
    情节: '双方都不在乎结果的冲突，读者也不会在乎。',
    节奏: '一章说不清改变了什么，就还没写完。',
    爽点: '没有钉死的期待，赢了也像放空炮。',
    感情: '没有代价的心动，很快会腻。',
    配角: '配角离场后世界毫无缺口，他就只是过场。',
    结构: '中段还在重复开篇同一招，读者会先放弃。',
  }[cat]
}

const md = readFileSync(mdPath, 'utf8')
const sections = md.split(/^##\s+/m).slice(1)
const tips = []

for (const section of sections) {
  const lines = section.split(/\n/)
  const numMatch = lines[0].trim().match(/^(\d+)/)
  if (!numMatch) continue
  const number = Number(numMatch[1])
  const body = lines.slice(1).join('\n')
  const title = (body.match(/标题：\s*(.+)/) || [])[1]?.trim()
  const homeIntro = (body.match(/首页介绍：\s*([\s\S]*?)\n\s*\n\s*干货内容：/) || [])[1]
    ?.trim()
    .replace(/\n+/g, '')
  const pointsBlock = (body.match(/干货内容：\s*\n+([\s\S]*)$/) || [])[1] || ''
  const rawPoints = []
  for (const line of pointsBlock.split(/\n/)) {
    const m = line.match(/^\d+\.\s*\*\*(.+?)\*\*[：:]\s*(.+)$/)
    if (m) rawPoints.push({ title: m[1].trim(), detail: m[2].trim() })
  }
  if (!title || !homeIntro || rawPoints.length < 3) continue
  const category = categoryByNumber(number)
  const [titleLine1, titleLine2] = splitTitle(title)
  const tip = {
    id: `tip-${String(number).padStart(3, '0')}`,
    number,
    category,
    title,
    titleLine1,
    titleLine2,
    summary: homeIntro,
    homeIntro,
  }
  const points = buildPoints(tip, rawPoints)
  tips.push({
    ...tip,
    points,
    heroPoints: points.map((p) => p.title),
    checklist: checklist(category),
    tags: [category, '写作干货'],
  })
}

const out = {
  version: 2,
  source: 'videos_design/WENAN.md',
  enrichedFrom: 'videos_design/干货',
  defaultFeaturedId: 'tip-011',
  categories: ['全部', '开篇', '人物', '情节', '节奏', '爽点', '感情', '配角', '结构'],
  tips,
}

writeFileSync(outPath, `${JSON.stringify(out, null, 2)}\n`)
console.log(`wrote ${tips.length} tips -> ${outPath}`)
