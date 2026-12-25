import writingTipsData from './writingTips.json' with { type: 'json' }

const FEATURED_TIP_STORAGE_KEY = 'wink.featuredWritingTipId'
const FEATURED_TIP_EVENT = 'wink:featured-writing-tip-change'

export const WRITING_TIP_CATEGORIES = Array.isArray(writingTipsData.categories)
  ? writingTipsData.categories
  : ['全部']

export const WRITING_TIPS = Array.isArray(writingTipsData.tips)
  ? writingTipsData.tips
  : []

const tipById = new Map(WRITING_TIPS.map((tip) => [tip.id, tip]))

export function getWritingTipById(id) {
  if (!id) return null
  return tipById.get(id) || null
}

export function getDefaultFeaturedWritingTipId() {
  const configured = writingTipsData.defaultFeaturedId
  if (configured && tipById.has(configured)) return configured
  return WRITING_TIPS[0]?.id || null
}

/** @deprecated Prefer getFeaturedWritingTip() so homepage can follow user selection. */
export const FEATURED_WRITING_TIP =
  getWritingTipById(getDefaultFeaturedWritingTipId()) || WRITING_TIPS[0] || null

export function getFeaturedWritingTipId() {
  if (typeof window !== 'undefined') {
    try {
      const stored = window.localStorage.getItem(FEATURED_TIP_STORAGE_KEY)
      if (stored && tipById.has(stored)) return stored
    } catch {
      // ignore storage access errors
    }
  }
  return getDefaultFeaturedWritingTipId()
}

export function getFeaturedWritingTip() {
  return getWritingTipById(getFeaturedWritingTipId()) || FEATURED_WRITING_TIP
}

export function setFeaturedWritingTipId(id) {
  if (!tipById.has(id)) return getFeaturedWritingTip()
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(FEATURED_TIP_STORAGE_KEY, id)
      window.dispatchEvent(new CustomEvent(FEATURED_TIP_EVENT, { detail: { id } }))
    } catch {
      // ignore storage access errors
    }
  }
  return getWritingTipById(id)
}

export function subscribeFeaturedWritingTip(listener) {
  if (typeof window === 'undefined') return () => {}
  const onCustom = (event) => listener(event.detail?.id || getFeaturedWritingTipId())
  const onStorage = (event) => {
    if (event.key === FEATURED_TIP_STORAGE_KEY) listener(getFeaturedWritingTipId())
  }
  window.addEventListener(FEATURED_TIP_EVENT, onCustom)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(FEATURED_TIP_EVENT, onCustom)
    window.removeEventListener('storage', onStorage)
  }
}

export function countWritingTipTitleChars(title) {
  return Array.from(String(title || '').replace(/[\s·，。？！：；、“”‘’（）()]/g, '')).length
}

export function splitWritingTipTitle(tip) {
  if (tip?.titleLine1 && tip?.titleLine2) {
    return [tip.titleLine1, tip.titleLine2]
  }
  const title = String(tip?.title || '')
  const marks = ['为什么', '怎样', '到底', '如何', '什么时候', '什么样的', '哪些', '多久']
  for (const mark of marks) {
    const idx = title.indexOf(mark)
    if (idx > 1 && idx < title.length - 2) {
      return [title.slice(0, idx), title.slice(idx)]
    }
  }
  const mid = Math.ceil(title.length / 2) || 0
  return [title.slice(0, mid), title.slice(mid)]
}

export { FEATURED_TIP_STORAGE_KEY, FEATURED_TIP_EVENT }
