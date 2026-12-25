import { useId } from 'react'
import './writing-tip-illustration-sketch.css'

/** html-to-image often drops CSS `fill: none` on SVG; keep it as a presentation attribute. */
function StrokePath(props) {
  return (
    <path
      stroke="rgba(83, 75, 68, 0.42)"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
      fill="none"
    />
  )
}

function MarkerArrow({ id, fill = '#637f7a', size = 8 }) {
  return (
    <marker id={id} viewBox="0 0 10 10" refX="8" refY="5" markerWidth={size} markerHeight={size} orient="auto">
      <path d="M 0 0 L 10 5 L 0 10 z" fill={fill} />
    </marker>
  )
}

const POINT_FILL = {
  coral: '#d36548',
  amber: '#e2a44d',
  indigo: '#737cc2',
  teal: '#4e9589',
}

const sketchyAssets = import.meta.glob('../assets/writing-tip-sketchy/*.svg', {
  eager: true,
  query: '?raw',
  import: 'default',
})

const assetByName = (assets, name) => {
  const entry = Object.entries(assets).find(([path]) => path.endsWith(`/${name}.svg`))
  return entry?.[1]
}

const scenes = {
  7: {
    title: '十章不是拖长，而是四次清楚推进',
    layout: 'route',
    hero: 'strolling',
    heroBox: [36, 40, 235],
    props: [
      ['books', '只列十章提纲', 13, 71, 82, 'coral', -8],
      ['road-sign', '两三章一变', 43, 24, 84, 'amber', 5],
      ['strategy', '逼主角作选择', 69, 52, 82, 'teal', -4],
      ['flag', '结果打开新事', 86, 18, 78, 'indigo', 7],
    ],
  },
  8: {
    title: '第一章用四步让读者想继续看',
    layout: 'orbit',
    hero: 'unboxing',
    heroBox: [50, 51, 230],
    props: [
      ['books', '先讲世界观', 14, 30, 80, 'coral', -7],
      ['heart', '先给主角急事', 78, 30, 86, 'indigo', 4],
      ['mountain', '立刻拦住他', 73, 76, 76, 'amber', -5],
      ['star', '结尾抛意外', 22, 77, 72, 'teal', 8],
    ],
  },
  9: {
    title: '设定只分两类：现在要用，还是以后再说',
    layout: 'filter',
    hero: 'reading-side',
    heroBox: [73, 55, 215],
    props: [
      ['books', '开头塞背景史', 11, 24, 82, 'indigo', -6],
      ['brain', '规则一次讲完', 12, 70, 78, 'coral', 5],
      ['funnel', '只问：现在有用？', 43, 48, 104, 'teal', 0],
      ['key', '留下眼前限制', 64, 22, 72, 'amber', 8],
      ['question', '其余变成钩子', 63, 78, 70, 'coral', -8],
    ],
  },
  10: {
    title: '开篇先回答四个最简单的问题',
    layout: 'constellation',
    hero: 'meditating',
    heroBox: [50, 52, 210],
    props: [
      ['books', '别只介绍主角', 17, 25, 78, 'coral', -6],
      ['target', '问：他现在要什么', 82, 25, 74, 'indigo', 7],
      ['alert', '问：失败失去什么', 18, 77, 72, 'amber', 5],
      ['present', '前三章给小结果', 82, 77, 82, 'teal', -5],
    ],
  },
  11: {
    title: '想让读者记住主角，就看这四件事',
    layout: 'proof',
    hero: 'selfie',
    heroBox: [50, 51, 225],
    props: [
      ['books', '只贴性格标签', 14, 27, 78, 'coral', -7],
      ['target', '写清他要什么', 84, 27, 76, 'amber', 6],
      ['gear', '让缺点把事搞砸', 15, 76, 82, 'indigo', 5],
      ['checklist', '用选择证明他', 83, 77, 80, 'teal', -6],
    ],
  },
  12: {
    title: '把模糊愿望变成一件能完成的事',
    layout: 'target',
    hero: 'sprinting',
    heroBox: [28, 57, 225],
    props: [
      ['question', '愿望写得太大', 16, 22, 72, 'amber', -7],
      ['hourglass', '换成限时任务', 49, 22, 78, 'coral', 4],
      ['target', '写清成功标准', 80, 29, 100, 'indigo', -4],
      ['flag', '下一步就能写', 73, 78, 76, 'teal', 7],
    ],
  },
  13: {
    title: '性格要真的改变人物的选择',
    layout: 'fork',
    hero: 'dancing',
    heroBox: [50, 66, 220],
    props: [
      ['books', '只写“他很善良”', 49, 23, 88, 'amber', 0],
      ['road-sign', '放进两难现场', 17, 70, 86, 'coral', -5],
      ['balance', '选择必须有代价', 81, 70, 82, 'teal', 5],
      ['growth', '下次选择变了', 83, 25, 66, 'indigo', 7],
    ],
  },
  14: {
    title: '人物成长，就是后来做了不同的选择',
    layout: 'stairs',
    hero: 'roller-skating',
    heroBox: [25, 68, 225],
    props: [
      ['books', '只说“他成长了”', 12, 25, 72, 'indigo', -6],
      ['road-sign', '再给相似难题', 39, 65, 72, 'coral', 6],
      ['lightbulb', '让他看见新事实', 63, 43, 78, 'amber', -5],
      ['flag', '这次做不同选择', 87, 20, 80, 'teal', 6],
    ],
  },
  15: {
    title: '主角越强，越要让能力有难处',
    layout: 'boundary',
    hero: 'levitate',
    heroBox: [50, 51, 225],
    props: [
      ['star', '能力总能赢', 13, 25, 78, 'indigo', -6],
      ['lock', '先设一条边界', 84, 25, 78, 'coral', 6],
      ['battery', '再让使用有代价', 14, 78, 80, 'teal', 5],
      ['balance', '逼他换解法', 84, 78, 82, 'amber', -5],
    ],
  },
  16: {
    title: '能推动剧情的缺点，会让人物做错决定',
    layout: 'cycle',
    hero: 'coffee',
    heroBox: [50, 52, 215],
    props: [
      ['books', '只写“他不合群”', 82, 24, 76, 'indigo', 6],
      ['link', '给缺点一个来处', 17, 24, 82, 'coral', -5],
      ['shield-check', '它曾经保护过他', 82, 77, 82, 'teal', -5],
      ['alert', '现在让它害他', 17, 77, 72, 'amber', 6],
    ],
  },
  17: {
    title: '先让读者知道：他为什么非去不可',
    layout: 'flow',
    hero: 'jumping',
    heroBox: [48, 58, 215],
    props: [
      ['books', '为了推进硬去', 10, 25, 76, 'coral', -6],
      ['heart', '先点出他在意谁', 32, 72, 76, 'amber', 6],
      ['lightning', '再触发危机', 68, 26, 80, 'teal', -5],
      ['compass', '危险也会赴约', 90, 71, 72, 'indigo', 6],
    ],
  },
  18: {
    title: '讨喜不是完美，而是让人愿意相信他',
    layout: 'petals',
    hero: 'loving',
    heroBox: [50, 52, 220],
    props: [
      ['star', '主角总是完美', 15, 26, 78, 'coral', -6],
      ['rocket', '先做一件好事', 84, 26, 82, 'teal', 5],
      ['backpack', '让他承担后果', 15, 77, 80, 'indigo', 6],
      ['heart', '允许他害怕', 84, 78, 76, 'amber', -5],
    ],
  },
  19: {
    title: '普通人的成长，是一步步能做更多事',
    layout: 'climb',
    hero: 'running',
    heroBox: [22, 71, 220],
    props: [
      ['star', '开局就很能打', 12, 30, 72, 'indigo', -5],
      ['lock', '先让限制可见', 42, 72, 82, 'teal', 6],
      ['seedling', '反复用小长处', 65, 47, 86, 'amber', -5],
      ['flag', '每次多一种选择', 88, 19, 80, 'coral', 6],
    ],
  },
  20: {
    title: '双主角必须谁也不能被拿掉',
    layout: 'duo',
    hero: 'strolling',
    secondaryHero: 'reading',
    heroBox: [27, 58, 185],
    secondaryHeroBox: [73, 58, 185],
    props: [
      ['star', 'A 一个人全能', 13, 22, 74, 'coral', -6],
      ['key', 'B 有不可替代项', 87, 22, 70, 'amber', 6],
      ['link', '让 A 的选择影响 B', 50, 27, 72, 'teal', 0],
      ['handshake', '高潮必须合作', 50, 81, 86, 'indigo', 0],
    ],
  },
}

const sceneSemantics = {
  7: { kind: 'sequence', cue: '别平均铺章：每两三章，都让局面换一次。', roles: ['mistake', 'action', 'action', 'result'], badges: ['误区', '推进', '选择', '结果'], notes: ['每章都在赶路，故事看起来没进展', '线索被抢，原计划必须作废', '救同伴，还是先抢回线索？', '小事解决后，大麻烦才出现'], conclusion: ['作者检查', '每两三章都让人物面对新的局面', 51, 88] },
  8: { kind: 'sequence', cue: '开篇先给急事，再制造阻碍与钩子。', roles: ['mistake', 'action', 'action', 'result'], badges: ['误区', '急事', '阻碍', '钩子'], notes: ['读者还不知道主角现在急什么', '今晚必须带家人进城', '城门关闭，进不去就会失去家人', '守门人却递来一封密信'], conclusion: ['读者会追读', '想得到、很难得到，而且输不起', 50, 91] },
  9: { kind: 'filter', cue: '只保留会改变眼前选择的设定。', roles: ['mistake', 'mistake', 'action', 'action', 'result'], badges: ['塞太多', '塞太多', '筛选', '留下', '钩子'], notes: ['王朝百年历史一起讲，读者记不住', '未用到的法术规则也一次说完', '它会改变主角眼前的做法吗？', '城门只认通行证，人物立刻受限', '通行证为何失效，留到后面揭晓'], conclusion: ['只问一句', '不说它，人物还能做决定吗？', 42, 90] },
  10: { kind: 'checklist', cue: '把读者最先会问的事，前三章答出来。', roles: ['mistake', 'action', 'action', 'result'], badges: ['误区', '问题 1', '问题 2', '回报'], notes: ['外貌、身份讲完了，人物却还没行动', '他现在要救谁？', '失败会失去谁？', '先拿到半张地图，再遇新麻烦'], conclusion: ['检查开篇', '四个答案能否让人物立刻行动？', 50, 91] },
  11: { kind: 'formula', cue: '别写标签；让人物的目标和选择被看见。', roles: ['mistake', 'action', 'action', 'result'], badges: ['误区', '目标', '缺点', '证明'], notes: ['“冷酷、很强、很帅”，读者仍记不住他', '今天一定要拿到通行证', '不求助，所以决定独自闯关', '关键局里，只有他会这样选'], conclusion: ['人物立住', '读者知道他要什么，也知道他会怎么选', 50, 91] },
  12: { kind: 'formula', cue: '把“想变强”换成读者能判断成败的任务。', roles: ['mistake', 'action', 'action', 'result'], badges: ['误区', '期限', '标准', '可写'], notes: ['“我要变强”，人物不知道下一步做什么', '天黑前拿到城门通行证', '带家人离城才算真正成功', '每个行动都有明确成败'], conclusion: ['目标够具体', '别人一眼能看出他成功了没有', 47, 89] },
  13: { kind: 'decision', cue: '性格要放进两难，让它改变人物的选择。', roles: ['mistake', 'action', 'action', 'result'], badges: ['误区', '两难', '代价', '变化'], notes: ['只写“他很善良”，剧情不会变化', '救陌生人，还是继续追凶？', '救了人，也放跑凶手', '下次先留线索，再去救人'], conclusion: ['性格不是标签', '换一种性格，就会做出另一种选择', 50, 91] },
  14: { kind: 'sequence', cue: '成长要让读者看见：同类难题下，选择变了。', roles: ['mistake', 'action', 'action', 'result'], badges: ['误区', '难题', '新认识', '变化'], notes: ['只说“他成长了”，读者看不到证据', '再遇同伴受困，还是独自行动吗？', '危急时同伴反而救了他', '再次遇险，他主动开口求助'], conclusion: ['这就是成长', '同样的问题，后来做了不同选择', 53, 89] },
  15: { kind: 'constraints', cue: '先限制能力，再让主角不得不换办法。', roles: ['mistake', 'action', 'action', 'result'], badges: ['误区', '边界', '代价', '变招'], notes: ['读心术一开，所有问题都没了', '读心术听不到机器的想法', '每用一次，就会丢失一段记忆', '最后只能靠信任，而不是能力'], conclusion: ['强者也会紧张', '能力不是每次都能轻松解决问题', 50, 91] },
  16: { kind: 'cycle', cue: '好缺点有来处，也会一次次害他做错选择。', roles: ['mistake', 'action', 'action', 'result'], badges: ['误区', '来处', '曾有用', '后果'], notes: ['只写“他不合群”，读者不懂他为何这样', '小时候求助被背叛，所以凡事自己扛', '它曾让他避开再次受骗', '也让他错过真正的同伴'], conclusion: ['缺点能推动故事', '它会让人物持续做出麻烦的决定', 50, 91] },
  17: { kind: 'sequence', cue: '行动前先让读者知道：他为什么非去不可。', roles: ['mistake', 'action', 'action', 'result'], badges: ['误区', '在意', '危机', '行动'], notes: ['角色突然赴险，读者只觉得是剧情需要', '他最怕妹妹再次失踪', '这时收到妹妹的求救信', '明知像陷阱，也会独自赴约'], conclusion: ['行动有理由', '读者知道他为何愿意冒这个险', 50, 90] },
  18: { kind: 'balance', cue: '讨喜来自可相信的行动，不是永远正确。', roles: ['mistake', 'action', 'action', 'result'], badges: ['误区', '行动', '担责', '真实'], notes: ['总是正确、从不害怕，反而不像真人', '看到孩子落水，他先跳下去', '救人闯祸后，自己接受处罚', '他会怕，也愿意负责'], conclusion: ['读者愿意相信', '做好事、有底线，也允许他害怕', 50, 91] },
  19: { kind: 'sequence', cue: '普通人不用开挂：让限制与小进步连续出现。', roles: ['mistake', 'action', 'action', 'result'], badges: ['误区', '限制', '长处', '进步'], notes: ['开局什么都会，读者难以代入', '没有人脉，只是一个学徒', '靠观察，一次次选对线索', '从跟班变成能定计划的人'], conclusion: ['普通人也能吸引人', '不是突然变强，而是多了一种选择', 55, 90] },
  20: { kind: 'dual', cue: '让两条线彼此制造后果，高潮谁也删不掉。', roles: ['mistake', 'action', 'action', 'result'], badges: ['误区', 'B 的作用', '双向后果', '高潮'], notes: ['删掉 B，A 仍能独自解决全部问题', 'B 能读懂唯一留下的密码', 'A 暴露线索，迫使 B 一起逃亡', 'A 负责选择，B 负责破解'], conclusion: ['双主角不是陪衬', '拿掉任何一个人，故事都无法完成', 50, 90] },
}

const compactPositions = {
  7: [[18, 63], [41, 50], [64, 68], [87, 50]],
  8: [[18, 64], [41, 49], [64, 68], [87, 46]],
  9: [[10, 30], [10, 69], [40, 49], [77, 30], [77, 69]],
  10: [[17, 30], [83, 30], [17, 69], [83, 69]],
  11: [[18, 54], [44, 30], [45, 72], [78, 54]],
  12: [[17, 66], [44, 33], [72, 33], [82, 66]],
  13: [[50, 27], [20, 64], [54, 69], [84, 56]],
  14: [[18, 62], [41, 50], [64, 68], [87, 48]],
  15: [[50, 27], [20, 65], [50, 68], [80, 65]],
  16: [[50, 25], [80, 50], [50, 73], [20, 50]],
  17: [[18, 63], [41, 48], [64, 68], [87, 49]],
  18: [[17, 30], [83, 30], [17, 69], [83, 69]],
  19: [[18, 70], [41, 60], [64, 50], [87, 38]],
  20: [[20, 40], [80, 40], [50, 57], [50, 78]],
}

const compactMobilePositions = {
  default: [[18, 51], [42, 35], [61, 63], [83, 42]],
  7: [[18, 63], [41, 50], [64, 68], [87, 50]],
  8: [[18, 64], [41, 49], [64, 68], [87, 46]],
  9: [[17, 22], [17, 67], [50, 45], [83, 22], [83, 67]],
  10: [[20, 31], [80, 31], [20, 68], [80, 68]],
  11: [[18, 54], [46, 30], [46, 72], [80, 54]],
  12: [[18, 66], [42, 33], [72, 33], [82, 66]],
  13: [[50, 27], [19, 64], [53, 69], [84, 56]],
  14: [[18, 62], [41, 50], [64, 68], [87, 48]],
  15: [[50, 27], [20, 65], [50, 68], [80, 65]],
  16: [[50, 25], [80, 50], [50, 73], [20, 50]],
  17: [[18, 63], [41, 48], [64, 68], [87, 49]],
  18: [[20, 31], [80, 31], [20, 68], [80, 68]],
  19: [[18, 70], [41, 60], [64, 50], [87, 38]],
  20: [[20, 40], [80, 40], [50, 57], [50, 78]],
}

const compactConnectorPaths = {
  7: ['M137 214 C187 202 258 176 312 170', 'M312 170 C367 177 429 222 486 231', 'M486 231 C542 221 608 181 661 170'],
  8: ['M137 218 C190 205 255 174 312 167', 'M312 167 C365 177 431 223 486 231', 'M486 231 C540 218 607 170 661 156'],
  9: ['M76 102 C180 102 215 140 280 164', 'M76 235 C180 235 215 194 280 170', 'M340 164 C430 142 492 104 585 102', 'M340 170 C430 194 492 232 585 235'],
  10: ['M130 102 H630', 'M630 102 C590 162 245 167 130 235', 'M130 235 H630'],
  11: ['M137 184 C260 184 430 174 593 184', 'M334 102 C410 112 493 145 570 171', 'M342 245 C426 235 493 210 570 194'],
  12: ['M129 224 L334 112', 'M334 112 H547', 'M547 112 L623 224'],
  13: ['M380 92 C300 134 220 176 152 218', 'M380 92 L410 235', 'M152 218 C330 260 510 236 638 190', 'M410 235 C505 228 570 208 638 190'],
  14: ['M137 211 C190 198 253 177 312 170', 'M312 170 C367 180 430 222 486 231', 'M486 231 C542 216 607 174 661 163'],
  15: ['M380 92 C300 146 218 189 152 221', 'M152 221 H380', 'M380 221 H608'],
  16: ['M380 85 C500 91 588 120 608 170', 'M608 170 C600 224 500 253 380 248', 'M380 248 C260 243 170 214 152 170', 'M152 170 C160 119 255 91 380 85'],
  17: ['M137 214 C189 201 255 172 312 163', 'M312 163 C368 180 431 222 486 231', 'M486 231 C542 219 608 178 661 167'],
  18: ['M130 102 C290 102 470 102 630 102', 'M630 102 C525 144 290 193 130 235', 'M130 235 H630'],
  19: ['M137 238 C191 226 253 213 312 204', 'M312 204 C368 192 429 180 486 170', 'M486 170 C542 158 608 143 661 129'],
  20: ['M152 136 C244 144 310 162 380 194', 'M608 136 C526 144 452 162 380 194', 'M380 194 C380 214 380 238 380 265'],
}

const timelineLayouts = new Set(['route', 'orbit', 'stairs', 'flow', 'climb'])

const timelineContentOffsets = {
  7: [-58, -58, -58, -58],
  8: [-58, -58, -58, -58],
  14: [-58, -58, -58, -58],
  17: [-58, -58, -58, -58],
  19: [-58, -58, -58, -58],
}

const diagramContentOffsets = {
  20: [-10, -10, -56, -24],
}

const refinedSceneData = {
  7: {
    title: '前十章完成一次清楚的小循环',
    cue: '别平均铺十章：目标、变局、选择、结算要依次发生。',
    axis: ['章节向前', '局面变化'],
    path: 'M160 210 C235 210 280 178 365 176 C455 174 500 211 590 206 C690 200 748 151 840 146',
    points: [[160, 210], [365, 176], [590, 206], [840, 146]],
    nodes: [
      { icon: 'target', badge: '1—3章', title: '立短期目标', note: '十章内看得见成败', tone: 'coral' },
      { icon: 'road-sign', badge: '4—7章', title: '持续改变条件', note: '信息、对手、代价升级', tone: 'amber' },
      { icon: 'balance', badge: '8—9章', title: '逼出关键选择', note: '不能再拖延或逃避', tone: 'indigo' },
      { icon: 'flag', badge: '第10章', title: '结算实际得失', note: '结果带出下一目标', tone: 'teal' },
    ],
    conclusion: ['十章检查', '目标有结果，局面也进入下一轮'],
  },
  8: {
    title: '第一章用四个答案建立追读期待',
    cue: '读者先看人物眼前的麻烦，不必先听完整世界观。',
    axis: ['章节向前', '追读期待'],
    path: 'M160 215 C240 213 290 194 365 187 C455 178 510 158 590 153 C690 146 755 116 840 108',
    points: [[160, 215], [365, 187], [590, 153], [840, 108]],
    nodes: [
      { icon: 'heart', badge: '想要', title: '眼前需求', note: '今晚带家人进城', tone: 'coral' },
      { icon: 'mountain', badge: '阻碍', title: '阻碍真的发生', note: '城门此刻已经关闭', tone: 'amber' },
      { icon: 'alert', badge: '代价', title: '失败会失去', note: '赶不上就失去家人', tone: 'indigo' },
      { icon: 'question', badge: '章末', title: '原有判断改变', note: '守门人递来一封密信', tone: 'teal' },
    ],
    conclusion: ['追读公式', '想得到 × 有阻碍 × 输不起 × 新问题'],
  },
  9: {
    title: '设定先通过“当前冲突”过滤器',
    cue: '删掉这条设定，读者还能看懂人物为什么这样选吗？',
    conclusion: ['投放原则', '影响眼前选择的现在写，其余用到再说'],
  },
  10: {
    title: '把开篇放进一本书里做五项检查',
    cue: '五个问题连得起来，读者才知道为什么要继续看。',
    conclusion: ['开篇闭环', '人物主动行动，读者得到阶段回报'],
  },
  11: {
    title: '人物不是标签，而是一套会做决定的逻辑',
    cue: '目标、动机和缺点，最后都要落到一个关键选择上。',
    center: { icon: 'checklist', title: '关键选择', note: '只有他会这样选' },
    nodes: [
      { icon: 'target', title: '明确目标', note: '三天内通过考核', tone: 'coral' },
      { icon: 'heart', title: '非做不可', note: '失败会失去什么', tone: 'amber' },
      { icon: 'alert', title: '缺点介入', note: '让计划付出代价', tone: 'indigo' },
      { icon: 'flag', title: '行动证明', note: '性格被读者看见', tone: 'teal' },
    ],
    conclusion: ['人物立住', '读者知道他要什么，也知道他会怎么选'],
  },
  12: {
    title: '把愿望瞄准成一个能立刻开写的任务',
    cue: '对象、期限、成败标准齐了，人物才知道下一步。',
    conclusion: ['任务够具体', '读者一眼能看出成功还是失败'],
  },
  13: {
    title: '性格要在两难里显形，不在形容词里',
    cue: '两边都有代价时，人物的选择才真正说明他是谁。',
    conclusion: ['性格被看见', '换一种性格，就会走向另一条路'],
  },
  14: {
    title: '成长要用同类难题下的不同选择证明',
    cue: '不是告诉读者“他成熟了”，而是让读者亲眼比较。',
    conclusion: ['这才是成长', '同样的问题，后来做了不同选择'],
  },
  15: {
    title: '强者的故事，要给能力画出边界',
    cue: '能力越强，规则、代价和新解法越要清楚。',
    center: { icon: 'star', title: '主角能力', note: '不是万能解法' },
    nodes: [
      { icon: 'lock', title: '有做不到的事', note: '明确作用边界', tone: 'coral' },
      { icon: 'battery', title: '使用有代价', note: '体力、时间或暴露', tone: 'amber' },
      { icon: 'shield-check', title: '对手会针对', note: '旧办法不能再用', tone: 'indigo' },
      { icon: 'strategy', title: '逼出新解法', note: '规则、信息或合作', tone: 'teal' },
    ],
    conclusion: ['紧张感保留', '强者也必须在限制里做选择'],
  },
  16: {
    title: '有效缺点会形成一条反复出错的因果环',
    cue: '它有来处，曾经保护过人物，也会在关键处害他。',
    conclusion: ['缺点能推动剧情', '关键不是删除它，而是学会识别和控制'],
  },
  17: {
    title: '行动理由要由三件事一起点燃',
    cue: '在意什么、为什么是现在、不去会失去什么，缺一不可。',
    conclusion: ['行动可信', '读者知道他为什么愿意冒险'],
  },
  18: {
    title: '讨喜来自可信的选择，不来自完美人设',
    cue: '主动、底线、担责和脆弱放在一起，人物才像真人。',
    center: { icon: 'heart', title: '读者愿意相信', note: '不是永远正确' },
    nodes: [
      { icon: 'rocket', title: '主动解决', note: '不等别人替他决定', tone: 'coral' },
      { icon: 'shield-check', title: '守住底线', note: '吃亏时仍然坚持', tone: 'amber' },
      { icon: 'backpack', title: '承担后果', note: '犯错也不推卸', tone: 'indigo' },
      { icon: 'heart', title: '允许脆弱', note: '有私心，也会害怕', tone: 'teal' },
    ],
    conclusion: ['讨喜不是完美', '有底线，也允许人物不够强大'],
  },
  19: {
    title: '普通人的成长，是每次多一种可做的选择',
    cue: '先让限制可见，再让小长处带来连续的小突破。',
    conclusion: ['成长有参与感', '不是突然变强，而是一步步能做更多事'],
  },
  20: {
    title: '双主角要像两把不同的钥匙，缺一不可',
    cue: '各自有目标、作用和决定，再让选择互相制造后果。',
    conclusion: ['双主角不是陪衬', '删掉任何一个人，核心问题都无法打开'],
  },
}

function RefinedIcon({ name }) {
  const svg = assetByName(sketchyAssets, name)
  return <span className="tip-refined-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />
}

function RefinedFrame({ number, className, children, ariaLabel }) {
  const data = refinedSceneData[number]
  return (
    <figure className={`tip-art tip-art--refined tip-art--refined-${number} ${className}`} aria-labelledby={`tip-art-title-${number}`}>
      <figcaption>
        <span>图解 </span>
        {/* <strong id={`tip-art-title-${number}`}>{data.title}</strong> */}
      </figcaption>
      <div className="tip-art-body">
        <div className="tip-art-scene tip-refined-scene" role="img" aria-label={ariaLabel}>
          <TeachingCue cue={data.cue} />
          {children}
          <p className="tip-refined-conclusion">
            <span>{data.conclusion[0]}</span>
            <strong>{data.conclusion[1]}</strong>
          </p>
        </div>
      </div>
    </figure>
  )
}

function RefinedTimeline({ number }) {
  const data = refinedSceneData[number]
  const uid = useId().replace(/:/g, '')
  const axisId = `tip-refined-axis-${number}-${uid}`
  const arrowId = `tip-refined-arrow-${number}-${uid}`
  return (
    <RefinedFrame
      number={number}
      className="tip-art--refined-timeline"
      ariaLabel={`${data.title}：${data.nodes.map((node) => `${node.badge}${node.title}，${node.note}`).join('；')}`}
    >
      <svg className="tip-refined-plot" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <MarkerArrow id={axisId} fill="#716a64" size={7} />
          <MarkerArrow id={arrowId} fill="#4e9589" />
        </defs>
        <StrokePath className="tip-refined-axis" d="M82 235 C340 237 665 233 925 235" stroke="rgba(86,79,72,0.48)" strokeWidth="2.15" strokeLinecap="round" markerEnd={`url(#${axisId})`} />
        <StrokePath className="tip-refined-axis" d="M90 239 C88 176 92 102 90 57" stroke="rgba(86,79,72,0.48)" strokeWidth="2.15" strokeLinecap="round" markerEnd={`url(#${axisId})`} />
        {data.points.map(([x, y]) => (
          <StrokePath className="tip-refined-guide" d={`M${x} 136 C${x - 2} 158 ${x + 2} ${y - 16} ${x} ${y - 7}`} stroke="rgba(87,79,72,0.2)" strokeWidth="1.15" strokeLinecap="round" strokeDasharray="3 5" key={`${x}-${y}`} />
        ))}
        <StrokePath className="tip-refined-curve-echo" d={data.path} stroke="rgba(208,96,71,0.42)" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" transform="translate(-1 1.5)" />
        <StrokePath className="tip-refined-curve" d={data.path} stroke="#4e9589" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" markerEnd={`url(#${arrowId})`} />
        {data.points.map(([x, y], index) => (
          <g className={`tip-refined-point is-${data.nodes[index].tone}`} key={`${x}-${y}-point`}>
            <circle cx={x + 1.2} cy={y - 1} r="6.5" fill="none" stroke="rgba(62,55,49,0.36)" strokeWidth="1.25" />
            <circle cx={x} cy={y} r="5" fill={POINT_FILL[data.nodes[index].tone] || POINT_FILL.coral} stroke="#fffaf2" strokeWidth="2" />
          </g>
        ))}
        <text className="tip-refined-axis-label" x="820" y="257" fill="#7c736b">{data.axis[0]}</text>
        <text className="tip-refined-axis-label" x="68" y="155" fill="#7c736b" transform="rotate(-90 68 155)">{data.axis[1]}</text>
      </svg>
      <div className="tip-refined-node-row">
        {data.nodes.map((node, index) => (
          <div
            className={`tip-refined-node is-${node.tone}`}
            style={{ '--node-x': `${data.points[index][0] / 10}%` }}
            key={node.title}
          >
            <span className="tip-refined-node-badge">{node.badge}</span>
            <RefinedIcon name={node.icon} />
            <strong>{node.title}</strong>
            <small>{node.note}</small>
          </div>
        ))}
      </div>
    </RefinedFrame>
  )
}

function RefinedFilter() {
  const data = refinedSceneData[9]
  const arrowId = `tip-refined-filter-arrow-${useId().replace(/:/g, '')}`
  return (
    <RefinedFrame number={9} className="tip-art--refined-filter" ariaLabel={`${data.title}：历史、等级和术语先进入过滤器；影响当前选择的现在写，其余以后再说。`}>
      <svg className="tip-refined-filter-lines" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <MarkerArrow id={arrowId} fill="#5c554f" />
        </defs>
        <StrokePath className="is-input" d="M276 151 C330 149 365 150 409 151" stroke="#7d756e" strokeWidth="3.1" strokeLinecap="round" markerEnd={`url(#${arrowId})`} />
        <StrokePath className="is-now" d="M573 145 C642 130 676 101 727 94" stroke="#4e9589" strokeWidth="3.1" strokeLinecap="round" markerEnd={`url(#${arrowId})`} />
        <StrokePath className="is-later" d="M573 160 C641 174 674 204 727 211" stroke="#d99b3f" strokeWidth="3.1" strokeLinecap="round" markerEnd={`url(#${arrowId})`} />
      </svg>
      <div className="tip-refined-setting-pile" aria-hidden="true">
        <span>百年历史</span><span>能力等级</span><span>宗门术语</span>
        <strong>待投放设定</strong>
      </div>
      <div className="tip-refined-filter-core">
        <RefinedIcon name="funnel" />
        <span>只问一句</span>
        <strong>删掉它，当前冲突还能懂吗？</strong>
      </div>
      <div className="tip-refined-filter-output is-now">
        <RefinedIcon name="key" />
        <span>不能</span>
        <strong>现在写</strong>
        <small>身份 · 规则 · 危险</small>
      </div>
      <div className="tip-refined-filter-output is-later">
        <RefinedIcon name="hourglass" />
        <span>能</span>
        <strong>以后说</strong>
        <small>历史 · 体系 · 术语</small>
      </div>
    </RefinedFrame>
  )
}

function OpeningBookItem({ icon, label, note, tone }) {
  return (
    <div className={`tip-refined-book-item is-${tone}`}>
      <RefinedIcon name={icon} />
      <span><strong>{label}</strong><small>{note}</small></span>
    </div>
  )
}

function RefinedOpeningBook() {
  const data = refinedSceneData[10]
  return (
    <RefinedFrame number={10} className="tip-art--refined-book" ariaLabel={`${data.title}：主角是谁、现在要什么、什么挡住他、读者等什么答案、前三章给什么回报。`}>
      <div className="tip-refined-open-book">
        <div className="tip-refined-book-page is-left">
          <OpeningBookItem icon="eye" label="主角是谁" note="谁正在行动" tone="coral" />
          <OpeningBookItem icon="target" label="现在要什么" note="主动的眼前目标" tone="amber" />
        </div>
        <div className="tip-refined-book-spine" aria-hidden="true" />
        <div className="tip-refined-book-obstacle">
          <RefinedIcon name="mountain" />
          <span><strong>什么挡住他</strong><small>阻碍已经发生</small></span>
        </div>
        <div className="tip-refined-book-page is-right">
          <OpeningBookItem icon="question" label="读者等什么" note="一个明确问题" tone="indigo" />
          <OpeningBookItem icon="present" label="前三章给什么" note="第一次阶段回报" tone="teal" />
        </div>
      </div>
    </RefinedFrame>
  )
}

function RefinedMapNode({ node, position }) {
  return (
    <div className={`tip-refined-map-node is-${position} is-${node.tone}`}>
      <RefinedIcon name={node.icon} />
      <span><strong>{node.title}</strong><small>{node.note}</small></span>
    </div>
  )
}

function _RefinedOrbitMap({ number }) {
  const data = refinedSceneData[number]
  const positions = ['north-west', 'north-east', 'south-west', 'south-east']
  return (
    <RefinedFrame
      number={number}
      className="tip-art--refined-orbit"
      ariaLabel={`${data.title}：${data.nodes.map((node) => `${node.title}，${node.note}`).join('；')}`}
    >
      <svg className="tip-refined-orbit-lines" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <marker id={`tip-refined-orbit-arrow-${number}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#637f7a" />
          </marker>
        </defs>
        <StrokePath d="M285 102 C365 108 423 123 472 143" />
        <StrokePath d="M715 102 C635 108 577 123 528 143" />
        <StrokePath d="M285 207 C365 200 423 180 472 160" />
        <StrokePath d="M715 207 C635 200 577 180 528 160" markerEnd={`url(#tip-refined-orbit-arrow-${number})`} />
      </svg>
      <div className="tip-refined-map-core">
        <RefinedIcon name={data.center.icon} />
        <strong>{data.center.title}</strong>
        <small>{data.center.note}</small>
      </div>
      {data.nodes.map((node, index) => <RefinedMapNode node={node} position={positions[index]} key={node.title} />)}
    </RefinedFrame>
  )
}

function _RefinedConcreteTarget() {
  const data = refinedSceneData[12]
  return (
    <RefinedFrame number={12} className="tip-art--refined-target" ariaLabel={`${data.title}：对象、期限和成功标准组成具体任务，再服务长期欲望。`}>
      <svg className="tip-refined-target-line" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <marker id="tip-refined-target-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#637f7a" />
          </marker>
        </defs>
        <StrokePath d="M560 155 C650 153 714 153 793 153" markerEnd="url(#tip-refined-target-arrow)" />
      </svg>
      <div className="tip-refined-task-target">
        <span className="tip-refined-target-ring is-one" /><span className="tip-refined-target-ring is-two" />
        <RefinedIcon name="target" />
        <strong>一个可执行任务</strong>
        <small>今晚带家人离城</small>
      </div>
      <div className="tip-refined-task-tag is-object"><RefinedIcon name="key" /><span><strong>对象</strong><small>要拿到什么</small></span></div>
      <div className="tip-refined-task-tag is-time"><RefinedIcon name="hourglass" /><span><strong>期限</strong><small>什么时候前</small></span></div>
      <div className="tip-refined-task-tag is-check"><RefinedIcon name="checklist" /><span><strong>成败标准</strong><small>怎样才算完成</small></span></div>
      <div className="tip-refined-long-goal"><RefinedIcon name="flag" /><span><strong>长期欲望</strong><small>每个小任务都向它靠近</small></span></div>
    </RefinedFrame>
  )
}

function _RefinedTraitFork() {
  const data = refinedSceneData[13]
  return (
    <RefinedFrame number={13} className="tip-art--refined-fork" ariaLabel={`${data.title}：面对救人或追凶的两难，选择与代价让性格被看见。`}>
      <svg className="tip-refined-fork-lines" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <marker id="tip-refined-fork-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#637f7a" />
          </marker>
        </defs>
        <StrokePath d="M500 128 C438 148 371 172 286 195" markerEnd="url(#tip-refined-fork-arrow)" />
        <StrokePath d="M500 128 C562 148 629 172 714 195" markerEnd="url(#tip-refined-fork-arrow)" />
      </svg>
      <div className="tip-refined-fork-start"><RefinedIcon name="road-sign" /><strong>两难选择</strong><small>两边都有代价</small></div>
      <div className="tip-refined-choice is-left"><RefinedIcon name="heart" /><strong>救陌生人</strong><small>放跑追凶</small></div>
      <div className="tip-refined-choice is-right"><RefinedIcon name="compass" /><strong>继续追凶</strong><small>错过救人</small></div>
      <div className="tip-refined-fork-result"><RefinedIcon name="growth" /><strong>选择暴露性格</strong><small>不是“善良”两个字</small></div>
    </RefinedFrame>
  )
}

function _RefinedGrowthCompare() {
  const data = refinedSceneData[14]
  return (
    <RefinedFrame number={14} className="tip-art--refined-growth" ariaLabel={`${data.title}：同伴受困时，过去独自硬扛，后来主动求助，读者便能看见成长。`}>
      <svg className="tip-refined-growth-lines" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <marker id="tip-refined-growth-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#637f7a" />
          </marker>
        </defs>
        <StrokePath d="M500 112 C430 125 365 148 300 175" markerEnd="url(#tip-refined-growth-arrow)" />
        <StrokePath d="M500 112 C570 125 635 148 700 175" markerEnd="url(#tip-refined-growth-arrow)" />
      </svg>
      <div className="tip-refined-same-problem"><RefinedIcon name="alert" /><strong>同类难题</strong><small>同伴再次受困</small></div>
      <div className="tip-refined-growth-side is-before"><span>过去</span><RefinedIcon name="shield-check" /><strong>独自硬扛</strong><small>不信任别人，失去同伴</small></div>
      <div className="tip-refined-growth-side is-after"><span>后来</span><RefinedIcon name="handshake" /><strong>主动求助</strong><small>选择变了，结局也变了</small></div>
      <div className="tip-refined-growth-pivot"><RefinedIcon name="lightbulb" /><strong>经历与认识</strong><small>原来的经验不总是对的</small></div>
    </RefinedFrame>
  )
}

function _RefinedFlawCycle() {
  const data = refinedSceneData[16]
  const nodes = [
    { icon: 'link', title: '过去经历', note: '求助曾被背叛', tone: 'coral' },
    { icon: 'shield-check', title: '自我保护', note: '凡事自己扛', tone: 'amber' },
    { icon: 'alert', title: '关键误判', note: '拒绝真正的同伴', tone: 'indigo' },
    { icon: 'backpack', title: '付出后果', note: '错过帮助与关系', tone: 'teal' },
  ]
  return (
    <RefinedFrame number={16} className="tip-art--refined-cycle" ariaLabel={`${data.title}：过去经历形成自我保护，在关键时刻导致误判和后果。`}>
      <svg className="tip-refined-cycle-line" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <marker id="tip-refined-cycle-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#637f7a" />
          </marker>
        </defs>
        <StrokePath d="M400 95 C570 53 720 102 731 150 C742 204 568 246 420 208 C268 168 269 116 400 95" markerEnd="url(#tip-refined-cycle-arrow)" />
      </svg>
      <div className="tip-refined-cycle-core"><RefinedIcon name="alert" /><strong>一个有用的缺点</strong><small>会保护他，也会害他</small></div>
      {nodes.map((node, index) => <RefinedMapNode node={node} position={`cycle-${index}`} key={node.title} />)}
    </RefinedFrame>
  )
}

function _RefinedActionSpark() {
  const data = refinedSceneData[17]
  return (
    <RefinedFrame number={17} className="tip-art--refined-action" ariaLabel={`${data.title}：人物在意什么、触发事件和不行动的代价一起汇成行动理由。`}>
      <svg className="tip-refined-action-lines" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <marker id="tip-refined-action-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#637f7a" />
          </marker>
        </defs>
        <StrokePath d="M295 135 C370 145 420 165 469 186" markerEnd="url(#tip-refined-action-arrow)" />
        <StrokePath d="M500 89 C500 125 500 151 500 181" markerEnd="url(#tip-refined-action-arrow)" />
        <StrokePath d="M705 135 C630 145 580 165 531 186" markerEnd="url(#tip-refined-action-arrow)" />
      </svg>
      <div className="tip-refined-action-input is-left"><RefinedIcon name="heart" /><strong>在意什么</strong><small>欲望或恐惧</small></div>
      <div className="tip-refined-action-input is-top"><RefinedIcon name="lightning" /><strong>为什么是现在</strong><small>触发事件发生</small></div>
      <div className="tip-refined-action-input is-right"><RefinedIcon name="alert" /><strong>不去会失去什么</strong><small>代价变得具体</small></div>
      <div className="tip-refined-action-core"><RefinedIcon name="compass" /><strong>他会行动</strong><small>理由完整，冒险可信</small></div>
    </RefinedFrame>
  )
}

function _RefinedOrdinaryStairs() {
  const data = refinedSceneData[19]
  const steps = [
    { icon: 'lock', title: '限制可见', note: '没资格、没人脉', tone: 'coral' },
    { icon: 'eye', title: '小长处', note: '观察到线索', tone: 'amber' },
    { icon: 'seedling', title: '连续小选择', note: '每次只多走一步', tone: 'indigo' },
    { icon: 'flag', title: '选择变多', note: '能做以前做不到的事', tone: 'teal' },
  ]
  return (
    <RefinedFrame number={19} className="tip-art--refined-stairs" ariaLabel={`${data.title}：限制、小长处、连续小选择，最后让人物拥有更多选择。`}>
      <svg className="tip-refined-stairs-line" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <marker id="tip-refined-stairs-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#637f7a" />
          </marker>
        </defs>
        <StrokePath d="M145 226 H335 V188 H535 V150 H735 V112 H865" markerEnd="url(#tip-refined-stairs-arrow)" />
      </svg>
      {steps.map((step, index) => (
        <div className={`tip-refined-stair is-${index} is-${step.tone}`} key={step.title}>
          <RefinedIcon name={step.icon} /><strong>{step.title}</strong><small>{step.note}</small>
        </div>
      ))}
    </RefinedFrame>
  )
}

function _RefinedDualKeys() {
  const data = refinedSceneData[20]
  return (
    <RefinedFrame number={20} className="tip-art--refined-dual" ariaLabel={`${data.title}：A 和 B 各自有目标与不可替代的作用，选择互相影响，才能共同打开高潮。`}>
      <svg className="tip-refined-dual-lines" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <marker id="tip-refined-dual-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#637f7a" />
          </marker>
        </defs>
        <StrokePath d="M290 142 C365 140 420 150 470 171" markerEnd="url(#tip-refined-dual-arrow)" />
        <StrokePath d="M710 142 C635 140 580 150 530 171" markerEnd="url(#tip-refined-dual-arrow)" />
        <StrokePath className="is-cross" d="M326 198 C440 232 560 232 674 198" />
      </svg>
      <div className="tip-refined-dual-key is-a"><span>A</span><RefinedIcon name="key" /><strong>独立目标</strong><small>负责关键选择</small></div>
      <div className="tip-refined-dual-key is-b"><span>B</span><RefinedIcon name="strategy" /><strong>不可替代作用</strong><small>负责破解与信息</small></div>
      <div className="tip-refined-dual-lock"><RefinedIcon name="lock" /><strong>高潮打开</strong><small>两个人的选择共同完成</small></div>
      <div className="tip-refined-dual-cross"><RefinedIcon name="link" /><strong>选择互相制造后果</strong></div>
    </RefinedFrame>
  )
}

function RefinedCharacterEngine() {
  const data = refinedSceneData[11]
  return (
    <RefinedFrame number={11} className="tip-art--character-engine" ariaLabel={`${data.title}：目标、动机和缺点进入人物发动机，最后产出只有他会做的关键选择。`}>
      <svg className="tip-story-lines tip-character-engine-lines" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <StrokePath d="M325 91 C365 93 394 109 424 128" />
        <StrokePath d="M325 197 C367 194 396 178 424 167" />
        <StrokePath d="M500 94 C500 105 500 115 500 124" />
        <StrokePath className="is-output" d="M577 148 C619 148 659 148 696 148" />
      </svg>
      <div className="tip-engine-input is-goal"><RefinedIcon name="target" /><span><strong>目标</strong><small>三天内通过考核</small></span></div>
      <div className="tip-engine-input is-motive"><RefinedIcon name="heart" /><span><strong>动机</strong><small>失败会失去家人</small></span></div>
      <div className="tip-engine-input is-flaw"><RefinedIcon name="alert" /><span><strong>缺点</strong><small>不求助，计划受损</small></span></div>
      <div className="tip-character-engine">
        <RefinedIcon name="gear" /><strong>人物发动机</strong><small>三者一起推动选择</small>
      </div>
      <div className="tip-engine-output"><RefinedIcon name="checklist" /><span><strong>关键选择</strong><small>只有他会这样选</small></span></div>
    </RefinedFrame>
  )
}

function RefinedMissionTicket() {
  const data = refinedSceneData[12]
  return (
    <RefinedFrame number={12} className="tip-art--mission-ticket" ariaLabel={`${data.title}：一张具体任务票同时写清对象、期限和成败标准，并通向长期欲望。`}>
      <svg className="tip-story-lines tip-mission-line" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <StrokePath d="M716 151 C730 149 744 149 757 151" />
      </svg>
      <div className="tip-mission-ticket">
        <div className="tip-ticket-heading"><RefinedIcon name="target" /><span><strong>短期任务</strong><small>今晚带家人离城</small></span></div>
        <div className="tip-ticket-stamp"><RefinedIcon name="key" /><strong>对象</strong><small>带谁 / 拿什么</small></div>
        <div className="tip-ticket-stamp"><RefinedIcon name="hourglass" /><strong>期限</strong><small>什么时候前</small></div>
        <div className="tip-ticket-stamp"><RefinedIcon name="checklist" /><strong>成败线</strong><small>怎样算完成</small></div>
      </div>
      <div className="tip-ticket-destination"><RefinedIcon name="flag" /><strong>长期欲望</strong><small>每张任务票都向它靠近</small></div>
    </RefinedFrame>
  )
}

function RefinedStoryFork() {
  const data = refinedSceneData[13]
  return (
    <RefinedFrame number={13} className="tip-art--story-fork" ariaLabel={`${data.title}：人物站在两条都有代价的路口，走向哪边就暴露哪种性格。`}>
      <svg className="tip-story-lines tip-story-fork-lines" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <StrokePath className="is-left" d="M438 190 C408 171 371 155 331 143" />
        <StrokePath className="is-right" d="M562 190 C592 171 629 155 669 143" />
      </svg>
      <div className="tip-fork-crossroad"><RefinedIcon name="road-sign" /><strong>必须二选一</strong><small>没有零代价的中间路</small></div>
      <div className="tip-fork-destination is-rescue"><RefinedIcon name="heart" /><strong>救陌生人</strong><small>代价：放跑追凶</small></div>
      <div className="tip-fork-destination is-chase"><RefinedIcon name="compass" /><strong>继续追凶</strong><small>代价：错过救人</small></div>
      <div className="tip-fork-footprint"><RefinedIcon name="growth" /><strong>选择就是性格证据</strong></div>
    </RefinedFrame>
  )
}

function RefinedGrowthBridge() {
  const data = refinedSceneData[14]
  return (
    <RefinedFrame number={14} className="tip-art--growth-bridge" ariaLabel={`${data.title}：过去独自硬扛，经受损失并获得新认识，后来在同类难题中主动求助。`}>
      <svg className="tip-story-lines tip-growth-bridge-lines" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <StrokePath d="M258 181 C300 168 330 158 357 153" />
        <StrokePath d="M488 149 C496 148 504 148 512 149" />
        <StrokePath d="M643 153 C670 158 700 168 742 181" />
      </svg>
      <div className="tip-growth-bank is-past"><span>过去</span><RefinedIcon name="shield-check" /><strong>独自硬扛</strong><small>同伴受困，也不开口</small></div>
      <div className="tip-growth-stone is-loss"><RefinedIcon name="alert" /><strong>真实损失</strong></div>
      <div className="tip-growth-stone is-learn"><RefinedIcon name="lightbulb" /><strong>新认识</strong></div>
      <div className="tip-growth-bank is-later"><span>后来</span><RefinedIcon name="handshake" /><strong>主动求助</strong><small>同类难题，选择改变</small></div>
    </RefinedFrame>
  )
}

function RefinedAbilityKit() {
  const data = refinedSceneData[15]
  return (
    <RefinedFrame number={15} className="tip-art--ability-kit" ariaLabel={`${data.title}：能力装进有边界的工具箱，写清做不到、使用代价和针对方式，才能逼出新解法。`}>
      <div className="tip-ability-case">
        <div className="tip-ability-main"><RefinedIcon name="star" /><strong>强大能力</strong><small>只是一件工具</small></div>
        <div className="tip-ability-limit"><RefinedIcon name="lock" /><strong>做不到</strong><small>作用边界</small></div>
        <div className="tip-ability-limit"><RefinedIcon name="battery" /><strong>用不起</strong><small>消耗代价</small></div>
        <div className="tip-ability-limit"><RefinedIcon name="shield-check" /><strong>会被防</strong><small>对手针对</small></div>
      </div>
      <svg className="tip-story-lines tip-ability-line" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true"><StrokePath d="M718 153 C731 151 744 151 757 153" /></svg>
      <div className="tip-ability-answer"><RefinedIcon name="strategy" /><strong>换一种解法</strong><small>规则、信息、关系或合作</small></div>
    </RefinedFrame>
  )
}

function RefinedFlawReturn() {
  const data = refinedSceneData[16]
  return (
    <RefinedFrame number={16} className="tip-art--flaw-return" ariaLabel={`${data.title}：过去经历形成保护壳，保护壳在关键时刻反过来伤害人物，成长是学会控制它。`}>
      <svg className="tip-story-lines tip-flaw-return-lines" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <StrokePath d="M250 136 C320 103 370 106 416 126" />
        <StrokePath d="M584 126 C630 106 680 112 750 139" />
        <StrokePath className="is-return" d="M750 189 C683 222 623 235 565 238" />
        <StrokePath className="is-return" d="M435 238 C373 234 313 218 250 189" />
      </svg>
      <div className="tip-flaw-origin"><RefinedIcon name="link" /><strong>过去受伤</strong><small>求助曾被背叛</small></div>
      <div className="tip-flaw-shell"><RefinedIcon name="shield-check" /><strong>保护壳</strong><small>凡事自己扛</small></div>
      <div className="tip-flaw-cost"><RefinedIcon name="backpack" /><strong>反过来伤人</strong><small>错过真正的同伴</small></div>
      <div className="tip-flaw-control"><RefinedIcon name="lightbulb" /><strong>成长：识别并控制</strong></div>
    </RefinedFrame>
  )
}

function RefinedMotiveLaunch() {
  const data = refinedSceneData[17]
  return (
    <RefinedFrame number={17} className="tip-art--motive-launch" ariaLabel={`${data.title}：在意的人、此刻的触发和不行动的损失，一起推动人物立刻行动。`}>
      <svg className="tip-story-lines tip-motive-launch-lines" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <StrokePath d="M300 104 C378 116 440 141 500 169" />
        <StrokePath d="M300 205 C382 199 440 187 500 176" />
        <StrokePath d="M500 106 C510 128 516 146 520 163" />
        <StrokePath className="is-launch" d="M585 171 C629 164 665 153 700 141" />
      </svg>
      <div className="tip-motive-fuel is-care"><RefinedIcon name="heart" /><strong>他在意什么</strong><small>妹妹不能再失踪</small></div>
      <div className="tip-motive-fuel is-now"><RefinedIcon name="lightning" /><strong>为什么是现在</strong><small>求救信此刻出现</small></div>
      <div className="tip-motive-fuel is-loss"><RefinedIcon name="alert" /><strong>不去会失去什么</strong><small>代价已经逼近</small></div>
      <div className="tip-motive-ignition"><RefinedIcon name="rocket" /><strong>行动点火</strong><small>明知危险，也会出发</small></div>
    </RefinedFrame>
  )
}

function RefinedTrustBridge() {
  const data = refinedSceneData[18]
  const planks = [
    ['rocket', '主动'], ['shield-check', '底线'], ['backpack', '担责'], ['heart', '脆弱'],
  ]
  return (
    <RefinedFrame number={18} className="tip-art--trust-bridge" ariaLabel={`${data.title}：主动、底线、担责和脆弱共同搭成读者信任人物的桥。`}>
      <svg className="tip-story-lines tip-trust-bridge-lines" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true"><StrokePath d="M185 213 C350 232 650 232 815 213" /></svg>
      <div className="tip-trust-start"><RefinedIcon name="star" /><strong>完美人设</strong><small>看起来正确，却不像真人</small></div>
      <div className="tip-trust-planks">
        {planks.map(([icon, label], index) => <div className={`tip-trust-plank is-${index}`} key={label}><RefinedIcon name={icon} /><strong>{label}</strong></div>)}
      </div>
      <div className="tip-trust-result"><RefinedIcon name="heart" /><strong>读者相信他</strong><small>喜欢来自可信，不是无缺点</small></div>
    </RefinedFrame>
  )
}

function RefinedChoiceLadder() {
  const data = refinedSceneData[19]
  const rungs = [
    ['lock', '限制可见', '没资格、没人脉'],
    ['eye', '用小长处', '先看见一条线索'],
    ['seedling', '连续选择', '每次多走一步'],
    ['flag', '选择变多', '能做以前做不到的事'],
  ]
  return (
    <RefinedFrame number={19} className="tip-art--choice-ladder" ariaLabel={`${data.title}：普通人从具体限制出发，依靠小长处和连续选择，逐步获得更多可能。`}>
      <svg className="tip-story-lines tip-choice-ladder-lines" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <StrokePath d="M170 234 C385 206 615 140 837 69" />
        <StrokePath d="M196 250 C411 221 641 155 862 85" />
        <StrokePath d="M265 220 L289 236 M423 178 L448 194 M585 128 L609 144 M744 78 L769 94" />
      </svg>
      {rungs.map(([icon, title, note], index) => <div className={`tip-ladder-rung is-${index}`} key={title}><RefinedIcon name={icon} /><strong>{title}</strong><small>{note}</small></div>)}
    </RefinedFrame>
  )
}

function RefinedDualLock() {
  const data = refinedSceneData[20]
  return (
    <RefinedFrame number={20} className="tip-art--dual-lock" ariaLabel={`${data.title}：A 与 B 各持一把不同的钥匙，选择互相影响，只有同时参与才能打开高潮。`}>
      <svg className="tip-story-lines tip-dual-lock-lines" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
        <StrokePath className="is-a" d="M315 139 C355 139 383 146 407 157" />
        <StrokePath className="is-b" d="M685 139 C645 139 617 146 593 157" />
        <StrokePath className="is-link" d="M315 211 C367 227 403 234 435 237" />
        <StrokePath className="is-link" d="M565 237 C597 234 633 227 685 211" />
      </svg>
      <div className="tip-dual-key-new is-a"><span className="tip-dual-key-badge">A</span><RefinedIcon name="key" /><strong>负责选择</strong><small>拥有独立目标</small></div>
      <div className="tip-dual-key-new is-b"><span className="tip-dual-key-badge">B</span><RefinedIcon name="strategy" /><strong>负责破解</strong><small>拥有不可替代信息</small></div>
      <div className="tip-dual-lock-new"><RefinedIcon name="lock" /><strong>共同打开高潮</strong><small>缺少任何一把，核心问题都打不开</small></div>
      <div className="tip-dual-mutual"><RefinedIcon name="link" /><strong>一人的选择改变另一人的处境</strong></div>
    </RefinedFrame>
  )
}

function TimelineAxes({ number, layout }) {
  if (!timelineLayouts.has(layout)) return null
  return (
    <svg className="tip-art-timeline-axes" viewBox="0 0 760 340" aria-hidden="true">
      <defs>
        <marker id={`tip-axis-arrow-${number}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#637f7a" />
        </marker>
      </defs>
      <StrokePath d="M60 270 H718" markerEnd={`url(#tip-axis-arrow-${number})`} />
      <StrokePath d="M70 274 V66" markerEnd={`url(#tip-axis-arrow-${number})`} />
      <text x="606" y="254">事件推进</text>
      <text x="62" y="157" transform="rotate(-90 62 157)">读者期待</text>
    </svg>
  )
}

function Connector({ number }) {
  return (
    <svg className="tip-art-connectors" viewBox="0 0 760 340" aria-hidden="true">
      <defs>
        <marker className="tip-art-arrow-coral" id={`tip-arrow-${number}-coral`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#637f7a" />
        </marker>
        <marker className="tip-art-arrow-teal" id={`tip-arrow-${number}-teal`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#637f7a" />
        </marker>
      </defs>
      {(compactConnectorPaths[number] || []).map((path, index) => (
        <g key={path}>
          <StrokePath className="tip-art-pencil-echo" d={path} transform={index % 2 ? 'translate(1.4 -1)' : 'translate(-1 1.2)'} />
          <StrokePath
            className={index === 0 ? 'is-main' : 'is-secondary'}
            d={path}
            markerEnd={`url(#tip-arrow-${number}-${index === 0 ? 'coral' : 'teal'})`}
          />
        </g>
      ))}
    </svg>
  )
}

function SketchyProp({ prop, note, badge, mobilePosition, role, contentOffset = 0 }) {
  const [icon, label, x, y, size, tone, rotate] = prop
  const svg = assetByName(sketchyAssets, icon)
  return (
    <div
      className={`tip-art-prop tip-art-prop--${tone} is-${role}`}
      style={{
        '--x': `${x}%`,
        '--y': `${y}%`,
        '--mobile-x': `${mobilePosition[0]}%`,
        '--mobile-y': `${mobilePosition[1]}%`,
        '--size': `${size}px`,
        '--rotate': `${rotate}deg`,
        '--content-offset': `${contentOffset}px`,
      }}
    >
      <span className="tip-art-prop-plot-point" aria-hidden="true" />
      <span className="tip-art-prop-content">
        <span className="tip-art-prop-blob" aria-hidden="true" />
        <span className="tip-art-prop-badge" aria-hidden="true">{badge}</span>
        <span className="tip-art-prop-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />
        <span className="tip-art-prop-copy">
          <strong>{label}</strong>
          <small>{note}</small>
        </span>
      </span>
    </div>
  )
}

function TeachingCue({ cue }) {
  return (
    <p className="tip-art-teaching-cue">
      <span>写作示范</span>
      <strong>{cue}</strong>
    </p>
  )
}

function LogicAnnotations({ semantic, inPlot }) {
  return (
    <p
      className={`tip-art-conclusion${inPlot ? ' is-in-plot' : ''}`}
      style={{ '--conclusion-x': `${semantic.conclusion[2]}%`, '--conclusion-y': `${semantic.conclusion[3]}%` }}
    >
      <span>{semantic.conclusion[0]}</span>
      <strong>{semantic.conclusion[1]}</strong>
    </p>
  )
}

function _SketchScene({ number }) {
  const scene = scenes[number]
  const semantic = sceneSemantics[number]
  const mobilePositions = compactMobilePositions[number] || compactMobilePositions.default
  const inTimeline = timelineLayouts.has(scene.layout)
  return (
    <figure className={`tip-art tip-art--${scene.layout} tip-art--logic-${semantic.kind}`} aria-labelledby={`tip-art-title-${number}`}>
      <figcaption>
        <span>手绘图解 · {String(number).padStart(2, '0')}</span>
        <strong id={`tip-art-title-${number}`}>{scene.title}</strong>
      </figcaption>
      <div className="tip-art-body">
        <div className="tip-art-scene" role="img" aria-label={`${scene.title}：${scene.props.map((prop, index) => `${prop[1]}，${semantic.notes[index]}`).join('；')}`}>
          <TeachingCue cue={semantic.cue} />
          <TimelineAxes number={number} layout={scene.layout} />
          <Connector number={number} />
          {scene.props.map((prop, index) => (
            <SketchyProp
              prop={[prop[0], prop[1], ...compactPositions[number][index], prop[4], prop[5], prop[6]]}
              note={semantic.notes[index]}
              badge={semantic.badges[index]}
              mobilePosition={mobilePositions[index]}
              role={semantic.roles[index]}
              contentOffset={diagramContentOffsets[number]?.[index] ?? timelineContentOffsets[number]?.[index]}
              key={`${prop[0]}-${prop[1]}`}
            />
          ))}
          <LogicAnnotations semantic={semantic} inPlot={inTimeline} />
        </div>
      </div>
    </figure>
  )
}

export const SketchTenChapters = () => <RefinedTimeline number={7} />
export const SketchExpectation = () => <RefinedTimeline number={8} />
export const SketchInfoBaskets = () => <RefinedFilter />
export const SketchOpeningChecks = () => <RefinedOpeningBook />
export const SketchCharacterProof = () => <RefinedCharacterEngine />
export const SketchConcreteGoal = () => <RefinedMissionTicket />
export const SketchTraitFork = () => <RefinedStoryFork />
export const SketchGrowthStairs = () => <RefinedGrowthBridge />
export const SketchOverpowered = () => <RefinedAbilityKit />
export const SketchUsefulFlaw = () => <RefinedFlawReturn />
export const SketchMotive = () => <RefinedMotiveLaunch />
export const SketchLikable = () => <RefinedTrustBridge />
export const SketchOrdinaryHero = () => <RefinedChoiceLadder />
export const SketchDualLeads = () => <RefinedDualLock />
