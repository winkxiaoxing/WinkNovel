/**
 * 精简桌宠形象模型（面向写作工作流）：
 * 1) 先做一张角色原型图（内部沿用 idle 资源键作兼容回退）
 * 2) 再基于原型图做七组动作帧（四态 + 左右跑 + 上移 + 下移）
 * 旧包 thinking/writing/checking/success/poke/look/sit/react/climb 仍可读，运行时自动映射。
 */
import { defaultInteractionLinePools } from './petSpeech.js'

export const PET_STATES = [
  ['idle', '待机', '放空、眨眼，偶尔心里痒痒想去别处看看'],
  ['busy', '工作中', '埋头干活，碎碎念跟进写作进度'],
  ['done', '完成', '开心收工，尾巴都要翘起来'],
  ['error', '异常', '困惑歪头，提醒你去画布排查'],
]

/** 额外动作：没有独立静态立绘，一律用 idle（待机）静态 PNG 作参考 */
export const PET_ACTIONS = [
  ['walk', '左右奔跑', '侧面奔跑循环；左右转向由系统翻转'],
  ['rise', '上移', '向上移动循环；无素材时回退待机飘移，不播侧跑'],
  ['fall', '下移', '向下移动循环；无素材时回退待机飘移，不播侧跑'],
]

/** 原型图使用 idle 键存储，以保持旧配置和运行时兼容。 */
export const PET_CORE_REQUIRED = ['idle']

export const PET_MOTION_TARGETS = [...PET_STATES, ...PET_ACTIONS]

export const PET_WIZARD_STEPS = [
  ['prototype', '原型图'],
  ['motion', '动作帧'],
]

const DEFAULT_LINE_POOLS = defaultInteractionLinePools()

export const DEFAULT_PET_INTERACTION = {
  enable_gestures: true,
  enable_context_chatter: true,
  redact_context_chatter: false,
  click_opens_canvas: true,
  drag_reply: true,
  announce_walk: true,
  announce_arrive: true,
  chatter_interval_sec: 15,
  click_line: '',
  drag_line: '',
  drop_line: '',
  walk_line: '',
  arrive_line: '',
  /** 随机碎碎念：每行一句；默认填入内置语料供编辑 */
  idle_lines: DEFAULT_LINE_POOLS.idle_lines,
  busy_lines: DEFAULT_LINE_POOLS.busy_lines,
  done_lines: DEFAULT_LINE_POOLS.done_lines,
  error_lines: DEFAULT_LINE_POOLS.error_lines,
  walk_lines: DEFAULT_LINE_POOLS.walk_lines,
  arrive_lines: DEFAULT_LINE_POOLS.arrive_lines,
  click_lines: DEFAULT_LINE_POOLS.click_lines,
  drag_lines: DEFAULT_LINE_POOLS.drag_lines,
  drop_lines: DEFAULT_LINE_POOLS.drop_lines,
}

/** 项目内悬浮宠的页面活动偏好。 */
export const DEFAULT_ACTIVITY_PREFERENCES = {
  allow_walk: true,
  position_locked: false,
  speed: 1,
  reduced_motion: false,
  wander_interval_sec: 12,
  /** 空闲时决定开跑的概率（百分比 0–100），默认 70 */
  walk_probability: 70,
  /** 单次奔跑持续秒数 */
  walk_bout_sec: 5,
  /** 漫游轴向：horizontal | vertical | both */
  wander_axis: 'both',
}

/** @deprecated 兼容旧配置键名 */
export const DEFAULT_DESKTOP_PREFERENCES = DEFAULT_ACTIVITY_PREFERENCES

const WANDER_AXES = new Set(['horizontal', 'vertical', 'both'])

export function normalizeActivityPreferences(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const speedRaw = Number(source.speed)
  const walkProbRaw = Number(source.walk_probability)
  const walkProbability = walkProbRaw > 0 && walkProbRaw <= 1
    ? Math.round(walkProbRaw * 100)
    : Math.max(0, Math.min(100, Number.isFinite(walkProbRaw) ? Math.round(walkProbRaw) : 70))
  const axis = String(source.wander_axis || 'both').toLowerCase()
  return {
    allow_walk: source.allow_walk !== false,
    position_locked: Boolean(source.position_locked),
    speed: [0.65, 1, 1.35].includes(speedRaw)
      ? speedRaw
      : Math.max(0.25, Math.min(2.5, speedRaw || 1)),
    reduced_motion: Boolean(source.reduced_motion),
    wander_interval_sec: Math.max(3, Math.min(180, Number(source.wander_interval_sec) || 12)),
    walk_probability: walkProbability,
    walk_bout_sec: Math.max(2, Math.min(20, Number(source.walk_bout_sec) || 5)),
    wander_axis: WANDER_AXES.has(axis) ? axis : 'both',
  }
}

/** 资源查找别名：新键优先，旧六态/旧动作可回退 */
export const PET_ASSET_ALIASES = Object.freeze({
  idle: ['idle'],
  busy: ['busy', 'thinking', 'writing', 'checking'],
  done: ['done', 'success'],
  error: ['error'],
  walk: ['walk'],
  rise: ['rise', 'climb'],
  fall: ['fall', 'climb'],
  climb: ['climb', 'rise'],
  // 旧互动动作已移除，回退到待机
  react: ['idle'],
  // 旧运行态仍可能短暂出现，统一归并
  thinking: ['busy', 'thinking', 'writing', 'checking'],
  writing: ['busy', 'writing', 'thinking', 'checking'],
  checking: ['busy', 'checking', 'writing', 'thinking'],
  success: ['done', 'success'],
  poke: ['idle'],
  look: ['idle', 'look'],
  sit: ['idle', 'sit'],
})

export function resolvePetAssetKey(imagesOrAnimations = {}, state = 'idle') {
  const aliases = PET_ASSET_ALIASES[String(state || 'idle')] || [String(state || 'idle')]
  for (const key of aliases) {
    const hit = imagesOrAnimations?.[key]
    if (!hit) continue
    if (typeof hit === 'string' && hit) return { key, value: hit }
    if (hit && typeof hit === 'object' && hit.file) return { key, value: hit }
  }
  if (state !== 'idle') return resolvePetAssetKey(imagesOrAnimations, 'idle')
  return { key: 'idle', value: null }
}

export const PET_MOTION_DESCRIPTIONS = {
  idle: '待机序列：轻微吸气抬胸→头发和肩部随呼吸上扬→自然眨眼→呼气放松→轻微重心摆动。每帧的眼睑、胸肩或头发末梢必须有可见差异；双脚固定，不能变成挥手或走路，也不能复用原型站姿。',
  busy: '工作序列：视线落在身前的小稿纸/键盘→轻微低头→手指执行一次清晰敲击/书写→抬眼确认→专注侧看。每格必须是不同的头、手或视线相位；道具、身体和脚底稳定，不能复用原型站姿或切换镜头。',
  done: '一次性完成反馈：完成瞬间抬头→露出笑容→清晰的小幅举手/握拳或小跳→开心地收势并停住。每帧的手势、表情和身体重心持续推进；动作轻快、可读、不过度夸张。',
  error: '异常反馈序列：察觉问题→眉眼困惑→清晰歪头→小幅摇头→仍带困惑地收势。每格都要有不同的头部角度、眉眼或重心相位；不要哭、不要受伤、不要大幅甩动或摔倒。',
  walk: `侧面奔跑序列（必须是真正的跑步，不是站立变脸）：
- 朝画面右侧跑（只做朝右，左转由系统镜像）。
- ${'{frames}'} 帧必须是渐进式跑姿：每帧腿/手臂位置明显不同，像标准 game sprite run cycle。
- 典型节奏：右脚触地→下沉→后蹬→腾空交换→左脚触地→下沉→后蹬→腾空。手臂反向摆动，身体重心有清晰但克制的上下起伏。
- 每一格都是跑步中的独立相位，禁止把附加原型图、静止站姿或“回到原型图”的姿势放进第 1 格或最后一格。
- 禁止：每帧姿势几乎一样、只改表情、原地踏步感很弱、多方向同图、多行表。
- 角色身高/体量必须与待机基准图一致（不要缩小），脚底对齐同一基线，全身入画`,
  rise: `向上移动序列（上升 / 轻盈上飘）：
- 角色整体持续向上推进：蹬地或漂浮上扬→姿态推进→再上扬。
- ${'{frames}'} 帧每格姿势必须不同；可轻微离地，比例与镜头锁定。
- 禁止左右奔跑、禁止照抄原型站姿、禁止做成下降动作。
- 角色身高/体量与基准图一致，全身入画`,
  fall: `向下移动序列（下沉 / 轻盈下落）：
- 角色整体持续向下推进：重心下沉→姿态收束→再下落。
- ${'{frames}'} 帧每格姿势必须不同；可轻微离地，比例与镜头锁定。
- 禁止左右奔跑、禁止照抄原型站姿、禁止做成上升动作。
- 角色身高/体量与基准图一致，全身入画`,
}

export const PET_MOTION_DESCRIPTIONS_EN = {
  idle: 'idle sequence: gentle inhale with raised chest → shoulder/hair lift → natural blink → exhale → tiny weight shift. Every frame must visibly differ in eyelids, chest/shoulders, or hair tips; feet stay fixed; never reuse the neutral prototype pose.',
  busy: 'work sequence: look at a small page/keyboard → slight head dip → one clear typing/writing finger motion → glance up to check → focused side glance. Each cell needs a distinct head, hand, or gaze phase; prop, body scale, feet, and camera stay stable; never reuse the neutral prototype.',
  done: 'one-shot success: look up at completion → smile → clear small raised-hand/fist-pump or hop → settle into a happy finish. Gesture, expression, and center of mass must progress every frame; readable, light, never exaggerated.',
  error: 'concern sequence: notice problem → puzzled brows → clear head tilt → small head shake → settle while still puzzled. Each cell needs a distinct head angle, brow/eye, or weight phase. No crying, injury, falling, or dramatic motion.',
  walk: `TRUE side-view RUN SEQUENCE facing RIGHT only (system mirrors for left).
Each of the ${'{frames}'} frames MUST show clearly different leg/arm phases (contact → pass → contact), like a classic game sprite run strip.
Every cell must be an in-motion running phase: never place the attached neutral prototype, a standing pose, or a return-to-prototype pose in frame 1 or the final frame.
No near-identical standing poses, no expression-only changes, no multi-row sheet.
Keep the SAME character height/mass as the idle reference; feet on one baseline; full body`,
  rise: `UPWARD rise/float sequence (front or slight three-quarter):
Continuous ascending phases. Each of the ${'{frames}'} frames must change pose; lock scale/camera; no side-run; no descending motion; never copy the prototype stand.`,
  fall: `DOWNWARD fall/sink sequence (front or slight three-quarter):
Continuous descending phases. Each of the ${'{frames}'} frames must change pose; lock scale/camera; no side-run; no ascending motion; never copy the prototype stand.`,
}

/** 单张原型图 Prompt：它是全部动作帧唯一的身份、比例和镜头基准。 */
export const PET_ASSET_PROMPT = `生成一张单角色全身原型立绘，用作后续所有动作帧的唯一参考图。

角色：清晰、稳定、可长期复用的桌宠角色；自然放松站立，双脚完整可见，双手自然垂放，柔和中性或轻微微笑。
构图：单个角色居中，正面或轻微三分之四身；正交镜头，固定景别；从头顶到脚底完整入画。角色占画面高度约 82%–88%，上下左右保留均匀安全边距，脚底位于同一水平基线。
画布：推荐竖版 1024×1536 或 1536×2048，适合全身角色。输出一张 PNG。
背景：必须使用透明背景；禁止地面、投影、反光、渐变、纹理、环境、光晕和暗角。
质量：轮廓干净锐利，服装、发型、脸部、体型、配色完整且易辨识；适合缩小成网页悬浮宠。
禁止：多个角色、宠物伙伴、道具、文字、标签、UI、边框、logo、水印、签名、强透视、动作模糊、裁头、裁脚。`

export const PET_ASSET_PROMPT_EN = `Generate ONE full-body single-character prototype illustration to serve as the only reference image for every later animation strip.

Character: a clean, stable, reusable desktop-pet character in a relaxed neutral standing pose; both feet fully visible, hands naturally at rest, neutral expression or a soft smile.
Composition: exactly one centered character, front view or slight three-quarter view; orthographic camera and fixed framing; full body visible from top of head to soles. Character fills about 82%–88% of canvas height with even safe margins; feet sit on one horizontal baseline.
Canvas: portrait 1024×1536 or 1536×2048 preferred. Output one PNG only.
Background: transparent preferred. If transparency is unavailable, use perfectly flat #FFFFFF only. No floor, cast shadow, reflection, gradient, texture, environment, glow, or vignette.
Quality: crisp clean silhouette; complete and readable face, hair, outfit, body shape, and palette; suitable for a small web desktop pet.
Avoid: multiple characters, companion pets, props, text, labels, UI, borders, logo, watermark, signature, strong perspective, motion blur, cropped head, or cropped feet.`

export function buildPetMotionPrompt(state, frames = 6) {
  const key = String(state || 'idle')
  const label = PET_MOTION_TARGETS.find(([k]) => k === key)?.[1] || key
  const frameCount = Math.max(4, Math.min(24, Number(frames) || 6))
  const action = String(PET_MOTION_DESCRIPTIONS[key] || '保持角色一致，做幅度轻微的连续动作')
    .replaceAll('{frames}', String(frameCount))
  const oneShot = key === 'done'
  const viewRule = key === 'walk'
    ? '镜头为严格侧面，角色始终朝画面右侧；系统会在运行时负责镜像。'
    : key === 'rise' || key === 'fall'
      ? `镜头为正面或轻微三分之四；角色以垂直${key === 'rise' ? '上升' : '下降'}为主，不要做成左右奔跑或相反方向。`
      : '镜头为严格正面，角色脸部始终朝向镜头；禁止转头、侧脸、三分之四侧身或改变面部朝向。'
  const canvasSpec = frameCount === 8
    ? '每格固定 512×1024，总画布固定 4096×1024'
    : `每格推荐 512×1024，总画布推荐 ${frameCount * 512}×1024`
  const refNote = '附加图片是唯一的原型图。严格保留其脸、发型、服装、配色、体型、镜头、角色高度和脚底基线；不要换装、重设计或缩小角色。'
  const walkExtra = key === 'walk'
    ? `
## 奔跑专项（对照标准 game sprite run cycle）
- 只输出 **1 行 × ${frameCount} 列**，不要多行、不要同时画向左跑。
- 这是逐帧动画条，不是角色设定图：**必须画满 ${frameCount} 格，每格只能有 1 个完整角色**。禁止 2×2、四宫格、空格和复制同一站姿。
- 从左到右严格使用不同相位：右脚触地 → 下沉 → 后蹬 → 腾空交换 → 左脚触地 → 下沉 → 后蹬 → 腾空。帧数少于 8 时按顺序均匀选取；多于 8 时在相邻相位间补过渡帧。
- 每帧的腿、手臂和身体重心必须明显不同；第 1 格和第 ${frameCount} 格都必须是奔跑中的不同相位，绝不能照抄附加原型图、静止站姿或回归原型图。
- 手臂与腿反向摆动；头发/裙摆可有轻微惯性，但主体比例锁定。
- 若生成结果每帧看起来几乎一样，视为失败，必须拉开帧间差异。`
    : ''

  return `根据附加原型图，生成「${label}」的 ${frameCount} 帧逐帧动作条。只输出图片，不要解释。
必须锁定角色身份：脸、发型、服装、配色、体型、画风和镜头都不能改变。

## 输出（必须）
- 只输出一张完整 PNG，不要文字、编号、时间轴、UI、对话框、水印。
- 必须使用透明 Alpha 背景（PNG RGBA），不允许纯白或任何实色背景；无纹理、渐变、场景、地面、投影、反光、光晕或暗角。

## 系统格式（硬性）
- 严格 **1 行 × ${frameCount} 列** 横条；每格等宽、纵向画格比例固定 1:2、零间隙、无描边、无外框。
- ${canvasSpec}；必须保持一整行，不允许自动排成多行。
- ${frameCount} 帧从左到右依次播放；角色在每格中全身完整，水平居中、脚底对齐同一基线。
- 角色身高/体量必须与基准图一致（不要缩小）。
- 所有格子都必须是该动作中不同的连续相位：禁止任何一格直接照抄附加原型图、静止中性站姿或前一格；相邻帧的手脚、头部、躯干重心或表情至少有一项清晰变化。
- 每个角色、肢体、头发和饰品必须完整留在自己的格内，距左右格线至少保留约 5% 安全边距；禁止越过格线、与相邻格角色重叠或露出相邻格残影。
- 禁止：多行表、散图拼贴、GIF、单帧大图、一格多角色、空格、文字或任意 UI。

## 参考关系
${refNote}

## 动作内容（贴合「${label}」）
${action}
${walkExtra}

## 朝向（硬性）
${viewRule}

## 序列规则
${oneShot
    ? '一次性动作：最后一帧停在明确的完成姿势。'
    : '这是连续动作序列：不要要求最后一帧回到第一帧，不要把原型图或静止站姿当作首帧或尾帧；每一格都必须是该动作中的不同阶段。'}

## 一致性
发型服装画风与基准图一致；镜头固定；角色完整、轮廓清晰，适合缩小到网页桌宠尺寸。避免强透视、镜头推拉、动作模糊、裁切肢体、换装和复制同一帧。`
}

export function buildPetMotionPromptEn(state, frames = 6) {
  const key = String(state || 'idle')
  const label = PET_MOTION_TARGETS.find(([k]) => k === key)?.[0] || key
  const frameCount = Math.max(4, Math.min(24, Number(frames) || 6))
  const action = String(PET_MOTION_DESCRIPTIONS_EN[key] || 'subtle looping motion, keep character consistent')
    .replaceAll('{frames}', String(frameCount))
  const oneShot = key === 'done'
  const viewRule = key === 'walk'
    ? 'Strict side view, always facing RIGHT; the system mirrors the strip at runtime.'
    : key === 'rise' || key === 'fall'
      ? `Front or slight three-quarter view; vertical ${key === 'rise' ? 'upward' : 'downward'} motion only — never a side-run or the opposite vertical direction.`
      : 'Strict front view, face always directed at the camera. No head turn, profile, three-quarter turn, or changing face direction.'
  const canvasSpec = frameCount === 8
    ? 'Each frame is exactly 512×1024; total canvas is exactly 4096×1024.'
    : `Each frame is preferably 512×1024; total canvas is preferably ${frameCount * 512}×1024.`
  const refNote = 'The attached image is the ONLY prototype reference. Preserve its exact face, hair, outfit, palette, body type, camera, character height, and foot baseline. Do not redesign, change costume, or shrink the character.'
  const walkExtra = key === 'walk'
    ? `
RUN CYCLE RULES:
- Exactly 1 row × ${frameCount} cols; RIGHT-facing only.
- This is a frame-by-frame animation strip, NOT a character lineup: fill all ${frameCount} cells, one full character per cell, never a 2×2 layout, empty cell, or copied standing pose.
- Use this ordered gait: right contact → compression → push-off → airborne switch → left contact → compression → push-off → airborne. For fewer frames, sample the order evenly; for more frames, add in-between poses.
- Every frame must visibly change leg position, opposite arm swing, and center of mass. Frame 1 and final frame must both be different in-motion run phases, never a copied prototype or standing pose.
- Same character height as idle; one character per cell; feet share one baseline.`
    : ''

  return `Generate image: Single PNG sprite sheet, 1 row × ${frameCount} columns, zero gap between frames, transparent alpha background, no shadows, no text, no UI, no borders.
From the attached prototype image, generate a ${frameCount}-frame "${label}" animation strip. Image only.
Lock identity: face, hair, outfit, palette, body type, art style, camera, and scale must not change.

HARD FORMAT:
- Exactly 1 row × ${frameCount} columns; equal-width portrait cells with a fixed 1:2 ratio; no gaps/borders/labels. ${canvasSpec} Keep ONE uninterrupted row; never wrap frames into multiple rows.
- Full body each cell; centered; feet on one baseline; transparent alpha background only.
- Same character scale as reference (do not shrink).
- Every cell is a distinct consecutive phase of the action: never copy the attached prototype, a neutral standing pose, or the preceding cell. Between adjacent frames, clearly change at least one of limbs, head, torso weight, or expression.
- Keep every character, limb, hair strand, and accessory completely inside its own cell, with about 5% safe margin from each vertical grid boundary. Never cross into a neighboring cell, overlap adjacent characters, or leave a neighboring-frame remnant.
- No multi-row sheets, collages, GIF, blank cells, text, UI, or multiple characters in one cell.

REFERENCE:
${refNote}

MOTION:
${action}
${walkExtra}

VIEW (HARD RULE):
${viewRule}

SEQUENCE RULE:
${oneShot ? 'One-shot: hold the finished pose on the last frame.' : 'Do not force the final frame to return to frame 1. Never use the attached prototype or a neutral standing pose as the first or final frame; every cell must be a distinct phase of this action.'}

Keep costume/style/camera fixed. Clean readable silhouette for a small web desktop pet; avoid perspective shifts, motion blur, cropped limbs, costume changes, and duplicate frames.`
}

export function countReadyMotions(animations = {}) {
  return PET_MOTION_TARGETS.filter(([key]) => Boolean(resolvePetAssetKey(animations, key).value)).length
}
