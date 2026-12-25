/** Live WinkNovel UI embeds for series soft slides (3–6). */

export const PRIMARY_SOFT_SHOT = {
  id: 'workbench',
  label: '章节创作界面',
  embed: 'workbench',
}

export const SOFT_SHOTS = [
  PRIMARY_SOFT_SHOT,
  {
    id: 'bookshelf',
    label: '书架',
    embed: 'list',
  },
  {
    id: 'home',
    label: '主页',
    embed: 'home',
  },
  {
    id: 'tips-read',
    label: '写作干货',
    embed: 'tips_read',
  },
  {
    id: 'prompts',
    label: '提示词',
    embed: 'prompts',
  },
  {
    id: 'ai-config',
    label: 'AI 配置',
    embed: 'ai_config',
  },
  {
    id: 'workflow',
    label: '工作流',
    embed: 'workflow',
  },
]

function hashSeed(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * Soft slide 1 is always the novel creation workbench.
 * Remaining slots are random distinct shots from the rest.
 */
export function pickSoftShots(seed, count = 4, salt = 0) {
  const others = SOFT_SHOTS.filter((item) => item.id !== PRIMARY_SOFT_SHOT.id)
  let state = hashSeed(`${seed}:${salt}`)
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state
  }
  for (let i = others.length - 1; i > 0; i -= 1) {
    const j = next() % (i + 1)
    ;[others[i], others[j]] = [others[j], others[i]]
  }
  const restCount = Math.max(0, Math.min(count - 1, others.length))
  return [PRIMARY_SOFT_SHOT, ...others.slice(0, restCount)]
}

function buildEmbedSrc(embed, cacheKey = 0) {
  const params = new URLSearchParams()
  params.set('wink_series_embed', embed)
  if (cacheKey) params.set('embed_k', String(cacheKey))
  return `${window.location.pathname}?${params.toString()}`
}

/**
 * Live iframe at design size — app reflows as if the browser were 1080×1440.
 */
export default function WritingTipSoftShot({ shot, cacheKey = 0 }) {
  if (!shot?.embed) return null
  return (
    <figure className="tip-soft-shot tip-soft-shot--live">
      <iframe
        className="tip-soft-live-iframe"
        title={`WinkNovel · ${shot.label}`}
        src={buildEmbedSrc(shot.embed, cacheKey)}
        loading="eager"
        referrerPolicy="same-origin"
      />
    </figure>
  )
}
