/**
 * 桌宠口语池：碎碎念、开跑/到站绑定话、手势回复。
 * interaction.*_lines（多行）非空时优先于内置池；单行 *_line 仍兼容。
 */

export const PET_CHATTER = {
  idle: [
    '嗯……今天写点什么好呢～',
    '我在这儿放空一下下。',
    '点我可以打开画布哦。',
    '呼——有点想伸懒腰。',
    '作者君还在吗？我先蹲一会儿。',
    '发呆也是工作的一部分……大概。',
    '耳朵动一动，灵感会不会来？',
    '安静待着也挺好，等你召唤。',
    '我在这儿守着创作流水线呢。',
    '要不要一起去角落里透透气？',
    '忽然有点想跑步……忍住忍住。',
    '盯着空白页发呆，也算陪你创作吧。',
  ],
  busy: [
    '我在忙正经事呢，稍等一下下。',
    '正在干活……脑子转得飞快。',
    '写着写着，世界线有点热闹。',
    '专注输出中，先别戳我太多次～',
    '句子在排队，我帮它们过关！',
    '咳咳，剧情拐点要来了……',
    '字字珠玑？先保证字字都在。',
    '这边热火朝天，我先埋头冲。',
    '灵感来了！别打断我～',
    '段落衔接中，像缝一件小外套。',
  ],
  done: [
    '搞定！这次发挥不错吧？',
    '呼——交差啦，夸我一下也行哦。',
    '完结撒花！要不要回去看看？',
    '收工收工，尾巴都要翘起来了。',
    '这一段写顺了，开心！',
    '任务完成～我去角落蹦两下。',
    '成功！给你比个小心心。',
  ],
  error: [
    '呜……卡住了，不太对劲。',
    '糟糕，这边冒烟了，点我看看画布？',
    '先别慌，我们拆开看看哪里拧巴。',
    '咦？流程好像打结了……',
    '我有点晕，帮我瞅一眼节点？',
    '异常警报——但我们还能修！',
    '别灰心，卡住也是创作的一部分。',
  ],
}

/** 空闲决定开跑时说的话（绑定「开跑」动作） */
export const PET_WALK_LINES = [
  '让我去这里看看！',
  '我去那边转转～',
  '走走走，换个角落透气！',
  '突然想跑步，出发！',
  '跟我去这边瞧瞧？',
  '腿脚发痒，先跑一圈。',
  '风景在召唤我——冲！',
  '往上飘一点也好呀～',
  '换个高度看看世界！',
]

/** 跑完回到站立时说的话（绑定「到站」） */
export const PET_ARRIVE_LINES = [
  '到啦，这边还不错嘛。',
  '停！新据点确认～',
  '跑完了，喘口气。',
  '落地！继续陪你看稿。',
  '嗯，这个位置视野不错。',
  '回来啦，有没有想我？',
  '高度刚刚好。',
]

export const PET_GESTURE_LINES = {
  press: ['诶？', '嗯？', '摸到我了～', '轻一点呀……', '我还在呢！'],
  drag: ['拽着我飞～', '我漂起来啦！', '轻一点呀～', '方向盘交给你！', '哇，飞屋起飞！'],
  drop: ['停这儿了～', '落地！', '新位置不错嘛。', '安家成功。', '就这儿歇脚吧。'],
  click: ['带你去画布瞧瞧～', '走，看看流水线！', '点我就是打开画布咯。', '画布见！', '一起看看进度？'],
  poke: ['嘿！有事吗？', '我在听～', '戳一戳也是工作的一部分吗？', '呼？被发现了。', '怎么啦怎么啦？'],
}

/** 把多行文本拆成句子池；空则回退默认。 */
export function parseLinePool(text, fallbackPool = []) {
  const custom = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.slice(0, 40))
  if (custom.length) return custom.slice(0, 40)
  return Array.isArray(fallbackPool) && fallbackPool.length ? fallbackPool : ['……']
}

export function pickFromPool(pool, salt = 0) {
  const list = Array.isArray(pool) && pool.length ? pool : ['……']
  const index = Math.abs(Number(salt) || 0) % list.length
  return list[index]
}

export function pickPetChatter(state, salt = 0, customLines = {}) {
  const key = `${state}_lines`
  const pool = parseLinePool(customLines?.[key], PET_CHATTER[state] || PET_CHATTER.idle)
  return pickFromPool(pool, salt)
}

export function pickWalkLine(customOrInteraction = '', salt = Date.now()) {
  if (customOrInteraction && typeof customOrInteraction === 'object') {
    const single = String(customOrInteraction.walk_line || '').trim()
    if (single) return single.slice(0, 40)
    const pool = parseLinePool(customOrInteraction.walk_lines, PET_WALK_LINES)
    return pickFromPool(pool, salt)
  }
  const trimmed = String(customOrInteraction || '').trim()
  if (trimmed) return trimmed.slice(0, 40)
  return pickFromPool(PET_WALK_LINES, salt)
}

export function pickArriveLine(customOrInteraction = '', salt = Date.now()) {
  if (customOrInteraction && typeof customOrInteraction === 'object') {
    const single = String(customOrInteraction.arrive_line || '').trim()
    if (single) return single.slice(0, 40)
    const pool = parseLinePool(customOrInteraction.arrive_lines, PET_ARRIVE_LINES)
    return pickFromPool(pool, salt)
  }
  const trimmed = String(customOrInteraction || '').trim()
  if (trimmed) return trimmed.slice(0, 40)
  return pickFromPool(PET_ARRIVE_LINES, salt)
}

export function pickGestureLine(gesture, customOrInteraction = '', salt = Date.now()) {
  if (customOrInteraction && typeof customOrInteraction === 'object') {
    const single = String(customOrInteraction[`${gesture}_line`] || '').trim()
    if (single) return single.slice(0, 40)
    const pool = parseLinePool(
      customOrInteraction[`${gesture}_lines`],
      PET_GESTURE_LINES[gesture] || PET_GESTURE_LINES.poke,
    )
    return pickFromPool(pool, salt)
  }
  const trimmed = String(customOrInteraction || '').trim()
  if (trimmed) return trimmed.slice(0, 40)
  const pool = PET_GESTURE_LINES[gesture] || PET_GESTURE_LINES.poke
  return pickFromPool(pool, salt)
}

/** 语料数组 → 编辑器多行文本 */
export function poolToEditorText(pool = []) {
  return (Array.isArray(pool) ? pool : [])
    .map((line) => String(line || '').trim())
    .filter(Boolean)
    .join('\n')
}

/** 状态设置默认填充的全部碎碎念语料（每行一句） */
export function defaultInteractionLinePools() {
  return {
    idle_lines: poolToEditorText(PET_CHATTER.idle),
    busy_lines: poolToEditorText(PET_CHATTER.busy),
    done_lines: poolToEditorText(PET_CHATTER.done),
    error_lines: poolToEditorText(PET_CHATTER.error),
    walk_lines: poolToEditorText(PET_WALK_LINES),
    arrive_lines: poolToEditorText(PET_ARRIVE_LINES),
    click_lines: poolToEditorText(PET_GESTURE_LINES.click),
    drag_lines: poolToEditorText(PET_GESTURE_LINES.drag),
    drop_lines: poolToEditorText(PET_GESTURE_LINES.drop),
  }
}

/** 空语料字段填入内置默认，便于用户在状态设置里直接改。 */
export function hydrateInteractionLines(interaction = {}) {
  const defaults = defaultInteractionLinePools()
  const next = interaction && typeof interaction === 'object' ? { ...interaction } : {}
  for (const [key, text] of Object.entries(defaults)) {
    if (!String(next[key] ?? '').trim()) next[key] = text
  }
  return next
}

export function linesToEditorText(text) {
  return String(text || '')
}
