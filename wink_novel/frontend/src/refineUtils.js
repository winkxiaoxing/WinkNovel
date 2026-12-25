import { marked } from 'marked'
import DOMPurify from 'dompurify'

/** 润色流式 JSON 正文抽取（与 NovelDetail 一致） */
export function extractBodyFromWriterRaw(rawText) {
  const raw = String(rawText || '')
  if (!raw.trim()) return ''

  const codeFenceMatch = raw.match(/```json\s*([\s\S]*?)\s*```/i)
  const jsonCandidate = codeFenceMatch ? codeFenceMatch[1] : raw
  const l = jsonCandidate.indexOf('{')
  const r = jsonCandidate.lastIndexOf('}')
  if (l >= 0 && r > l) {
    const block = jsonCandidate.slice(l, r + 1)
    try {
      const obj = JSON.parse(block)
      if (obj && typeof obj === 'object' && typeof obj.正文 === 'string') {
        return obj.正文
      }
    } catch {
      /* partial */
    }
  }

  let keyIdx = raw.indexOf('"正文"')
  if (keyIdx < 0) keyIdx = raw.indexOf('"正文内容"')

  if (keyIdx >= 0) {
    const colonIdx = raw.indexOf(':', keyIdx)
    if (colonIdx >= 0) {
      const firstQuote = raw.indexOf('"', colonIdx + 1)
      if (firstQuote >= 0) {
        let i = firstQuote + 1
        let escaped = false
        let buf = ''
        while (i < raw.length) {
          const ch = raw[i]
          if (escaped) {
            if (ch === 'n') buf += '\n'
            else if (ch === 'r') buf += '\r'
            else if (ch === 't') buf += '\t'
            else if (ch === '"') buf += '"'
            else if (ch === '\\') buf += '\\'
            else buf += ch
            escaped = false
            i += 1
            continue
          }
          if (ch === '\\') {
            escaped = true
            i += 1
            continue
          }
          if (ch === '"') break
          buf += ch
          i += 1
        }
        if (buf.trim()) return buf
      }
    }
    return ''
  }

  const trimmed = raw.trim()
  if (trimmed.length < 30) return ''
  const head = trimmed.replace(/^\uFEFF/, '')
  if (head.startsWith('{') || head.startsWith('```json')) return ''
  const nl = trimmed.indexOf('\n')
  const firstLine = nl >= 0 ? trimmed.slice(0, nl).trim() : trimmed
  if (firstLine.startsWith('#') && firstLine.includes('章')) {
    return nl >= 0 ? trimmed.slice(nl + 1).trim() : ''
  }
  if (!trimmed.slice(0, 400).includes('{')) return trimmed
  return ''
}

/** 将流式阶段可能出现的转义文本（如 \\n）转回可读正文 */
export function normalizeStreamRefineBody(text) {
  const raw = String(text || '')
  if (!raw) return ''
  if (!raw.includes('\\')) return raw
  let out = ''
  let escaped = false
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (!escaped) {
      if (ch === '\\') {
        escaped = true
      } else {
        out += ch
      }
      continue
    }
    if (ch === 'n') out += '\n'
    else if (ch === 'r') out += '\r'
    else if (ch === 't') out += '\t'
    else if (ch === '"') out += '"'
    else if (ch === '\\') out += '\\'
    else out += ch
    escaped = false
  }
  if (escaped) out += '\\'
  return out
}

export function extractRefinePresetIntro(content, maxLen = 280) {
  const text = String(content || '').trim()
  if (!text) return '（暂无介绍）'
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  for (const line of lines) {
    if (line.startsWith('#')) continue
    if (line.startsWith('|')) continue
    if (line.startsWith('```')) continue
    const cleaned = line.replace(/^[-*>\s]+/, '').trim()
    if (cleaned.length >= 8) {
      return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned
    }
  }
  return lines[0]?.slice(0, maxLen) || '（暂无介绍）'
}

export function formatPresetMtime(mtime) {
  if (!mtime) return ''
  return new Date(mtime * 1000).toLocaleString()
}

export function formatPresetSize(size) {
  if (typeof size !== 'number') return ''
  return `${Math.round((size / 1024) * 10) / 10} KB`
}

/** 侧栏/列表用：截取 Markdown 并渲染为安全 HTML */
export function buildRefinePromptPreviewHtml(content, maxLen = 720) {
  const text = String(content || '').trim()
  if (!text) return ''
  const truncated = text.length > maxLen ? `${text.slice(0, maxLen)}\n\n…` : text
  return buildChatMarkdownHtml(truncated)
}

/** 对话 Markdown 输入：去掉多余空行，避免渲染成大量空白段落 */
export function normalizeChatMarkdownInput(content) {
  return String(content || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 对话气泡：完整 Markdown → 安全 HTML（支持 GFM、换行） */
export function buildChatMarkdownHtml(content, options = {}) {
  const { breaks = true } = options
  const text = normalizeChatMarkdownInput(content)
  if (!text) return ''
  try {
    const raw = marked.parse(text, { gfm: true, breaks, async: false })
    return DOMPurify.sanitize(String(raw || ''))
  } catch {
    return DOMPurify.sanitize(`<p>${text.replace(/</g, '&lt;')}</p>`)
  }
}

/** 大纲共创 / 脑洞聊天：段落间距更紧凑 */
export function buildOutlineChatMarkdownHtml(content) {
  return buildChatMarkdownHtml(content, { breaks: true })
}

export const WRITING_STYLE_OPTIONS = [
  '无',
  '默认',
  '冷峻',
  '热血',
  '诙谐',
  '克制纪实',
  '稳健叙事',
  '口语化强代入',
  '沉浸镜头',
  '强压迫感',
]

/** 与后端 agent_injection_io._expand_writing_style_for_injection 保持一致 */
export const WRITING_STYLE_PREVIEW = {
  无: [],
  默认: [
    '核心目标：像人在现场经历，而不是作者在讲故事。',
    '优先写：动作、反应、环境变化、对话。',
    '少写：解释、总结、抽象概括。',
    '信息通过冲突、观察、行为自然露出。',
    '旁白保持短句，避免连续长段解释。',
    '每一句都默认服务于：推进、施压、暴露信息。',
  ],
  口语化强代入: [
    '允许碎句、停顿、重复、临时改口。',
    '对话允许不完整，像真实人在说话。',
    '旁白依旧克制，不能变成作者吐槽。',
    '禁止书面化连接：「因此」「于是」「正常来说」「换句话说」。',
    '禁止大段复盘与逻辑总结。',
    '优先使用角色当下感受，而非客观分析。',
  ],
  克制纪实: [
    '语言冷静，不主动煽情。',
    '少形容词，少修辞，少比喻。',
    '不评价画面，只呈现画面。',
    '情绪必须通过动作体现。',
    '禁止自检式描写，例如「整齐、均匀、没有瑕疵、十分标准」。',
    '禁止旁白替读者总结气氛。',
    '镜头感优先于文学性。',
  ],
  稳健叙事: [
    '节奏稳定，但不能像流程说明。',
    '禁止「先…然后…接着…最后…」式推进。',
    '不把设定解释写成说明文。',
    '世界观信息必须依附事件出现。',
    '章节始终保持事件驱动。',
    '每段都应存在动态变化。',
  ],
  冷峻: [
    '句子短硬，少情绪渲染。',
    '对话直接，不绕弯。',
    '禁止长破折号解释句。',
    '禁止文艺感自我沉浸。',
    '画面优先于心理。',
    '冲突优先于抒情。',
  ],
  热血: [
    '冲突阶段加快句长。',
    '多用动作切句。',
    '情绪通过行动爆发，而不是口号。',
    '禁止激情演讲式台词。',
    '禁止反复强调「愤怒、热血、不甘」。',
    '爽感来自压迫后的反击，不来自旁白鼓动。',
  ],
  诙谐: [
    '幽默来自人物反应与局势反差。',
    '不使用作者下场吐槽。',
    '不故意抖包袱。',
    '对话允许轻微跑偏，但必须服务人物关系。',
    '禁止网络段子式强行玩梗。',
    '优先「人有意思」，不是「句子有意思」。',
  ],
  沉浸镜头: [
    '默认采用近距离跟随视角。',
    '优先写角色能立刻注意到的东西。',
    '禁止上帝视角解释环境。',
    '环境描写只写当前真正会被注意的部分。',
    '描写顺序遵循视线与动作路径。',
    '避免全景式环境介绍。',
  ],
  强压迫感: [
    '信息不要一次说清。',
    '优先制造未知、迟疑、误判。',
    '人物交流允许信息不对称。',
    '不提前解释危险来源。',
    '让角色先反应，再理解。',
    '压力通过细节持续累积。',
  ],
}

export function getWritingStylePreviewLines(style) {
  const key = String(style || '').trim() || '默认'
  return WRITING_STYLE_PREVIEW[key] || WRITING_STYLE_PREVIEW['默认']
}

export function getWritingStylePreviewText(style) {
  return getWritingStylePreviewLines(style).join('；')
}
