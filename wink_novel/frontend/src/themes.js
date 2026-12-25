/** @typedef {'dark' | 'light'} ThemeMode */

/**
 * @typedef {Object} ThemeLanding
 * @property {string} kicker
 * @property {string} titleLine1
 * @property {string} titleLine2
 * @property {string} fadeBottom
 */

/**
 * @typedef {Object} AppTheme
 * @property {string} id
 * @property {string} name
 * @property {string} desc
 * @property {string} icon
 * @property {'basic' | 'guofeng'} category
 * @property {ThemeMode} mode
 * @property {string | null} bgImage
 * @property {string} preview
 * @property {ThemeLanding} landing
 */

/** @type {AppTheme[]} */
export const APP_THEMES = [
  {
    id: 'dark',
    name: '深邃',
    desc: '默认暗色 · 靛蓝微光',
    icon: '🌙',
    category: 'basic',
    mode: 'dark',
    bgImage: null,
    preview: '#070b14',
    landing: {
      kicker: '深宵执笔 · 星河入卷',
      titleLine1: '以深寂为幕',
      titleLine2: '藏连载星河，写无尽长卷',
      fadeBottom: '#04050a',
    },
  },
  {
    id: 'light',
    name: '清朗',
    desc: '明亮简洁 · 天青书案',
    icon: '☀️',
    category: 'basic',
    mode: 'light',
    bgImage: null,
    preview: '#f3f6fc',
    landing: {
      kicker: '晴窗落笔 · 章法自成',
      titleLine1: '以清朗为纸',
      titleLine2: '理千章脉络，写井然之书',
      fadeBottom: '#f4f7ff',
    },
  },
  {
    id: 'mojing-paper',
    name: '墨纸金韵',
    desc: '暖宣纸色 · 书卷意境 · 金色点缀',
    icon: '📖',
    category: 'guofeng',
    mode: 'light',
    bgImage: '/themes/scroll-paper.png',
    preview: '#f4ecd8',
    landing: {
      kicker: '墨砚轻磨 · 笔下生境',
      titleLine1: '以 AI 之笔',
      titleLine2: '构万界之境，写不朽之书',
      fadeBottom: '#f4ecd8',
    },
  },
  {
    id: 'ink-paper',
    name: '宣纸墨韵',
    desc: '淡墨远山 · 纸色温润',
    icon: '📜',
    category: 'guofeng',
    mode: 'light',
    bgImage: '/themes/ink-paper.png',
    preview: '#efe6d4',
    landing: {
      kicker: '宣纸渐染 · 墨韵生香',
      titleLine1: '以淡墨为韵',
      titleLine2: '染远山意趣，写纸上春秋',
      fadeBottom: '#f5f0e6',
    },
  },
  {
    id: 'mist-mountain',
    name: '烟霞山居',
    desc: '云霭层峦 · 青灰悠远',
    icon: '🏔️',
    category: 'guofeng',
    mode: 'light',
    bgImage: '/themes/mist-mountain.png',
    preview: '#c5d8e4',
    landing: {
      kicker: '云岚入岫 · 烟霞入卷',
      titleLine1: '以烟霞为墨',
      titleLine2: '绘云峦幻境，写山居长卷',
      fadeBottom: '#e8f0f4',
    },
  },
  {
    id: 'bamboo-grove',
    name: '竹影清风',
    desc: '翠竹幽篁 · 清气满怀',
    icon: '🎋',
    category: 'guofeng',
    mode: 'light',
    bgImage: '/themes/bamboo-grove.png',
    preview: '#d4e4d0',
    landing: {
      kicker: '竹影横窗 · 清风满卷',
      titleLine1: '以清风为伴',
      titleLine2: '写竹林侠气，续江湖篇章',
      fadeBottom: '#e8f2e6',
    },
  },
  {
    id: 'crimson-dusk',
    name: '暮山胭脂',
    desc: '落照远山 · 暖意余晖',
    icon: '🌅',
    category: 'guofeng',
    mode: 'light',
    bgImage: '/themes/crimson-dusk.png',
    preview: '#e8b8a0',
    landing: {
      kicker: '落日熔金 · 余晖入卷',
      titleLine1: '以落照为染',
      titleLine2: '染远山胭脂，写炽柔书卷',
      fadeBottom: '#f2e4dc',
    },
  },
  {
    id: 'night-ink',
    name: '夜墨山水',
    desc: '月照墨峰 · 静夜沉吟',
    icon: '🌃',
    category: 'guofeng',
    mode: 'dark',
    bgImage: '/themes/night-ink.png',
    preview: '#0e1828',
    landing: {
      kicker: '月落寒江 · 墨峰静立',
      titleLine1: '以月色为灯',
      titleLine2: '照墨峰静夜，写星下长卷',
      fadeBottom: '#0c1420',
    },
  },
]

export const THEME_BY_ID = Object.fromEntries(APP_THEMES.map((t) => [t.id, t]))

const VALID_IDS = new Set(APP_THEMES.map((t) => t.id))

/** @param {string | null | undefined} stored */
export function resolveThemeId(stored) {
  if (stored && VALID_IDS.has(stored)) return stored
  if (stored === 'light') return 'light'
  return 'dark'
}

/** @param {string} themeId */
export function getThemeMode(themeId) {
  return THEME_BY_ID[themeId]?.mode ?? 'dark'
}

/** 非主页工作台：夜墨/深邃用暗色，其余国风与清朗用亮色 */
export function getWorkShellTheme(themeId) {
  return getThemeMode(themeId) === 'dark' ? 'dark' : 'light'
}

/** @param {string} themeId */
export function themeHasBgImage(themeId) {
  return Boolean(THEME_BY_ID[themeId]?.bgImage)
}

/** @param {string} themeId */
export function isGuofengTheme(themeId) {
  return THEME_BY_ID[themeId]?.category === 'guofeng'
}

/** @param {string} themeId */
export function getThemeCategory(themeId) {
  return THEME_BY_ID[themeId]?.category ?? 'basic'
}

export const LANDING_GENRE_CHIPS = ['仙侠', '玄幻', '历史', '都市', '轻小说']

/** 主页展示：每套主题独立文案与布局倾向 */
export function getLandingVariant(themeId) {
  const def = THEME_BY_ID[themeId] ?? THEME_BY_ID.dark
  const landing = def.landing ?? THEME_BY_ID.dark.landing
  const guofeng = def.category === 'guofeng'
  const isLight = def.mode === 'light'
  return {
    themeId: def.id,
    guofeng,
    isLight,
    heroImage: def.bgImage,
    kicker: landing.kicker,
    titleLine1: landing.titleLine1,
    titleLine2: landing.titleLine2,
    subtitle:
      '问卷立项、大纲与卷纲规划、按章写作与逻辑审稿，再配合实体记忆、状态追踪账本与 Trace，让长篇连载尽量「写得动、接得上、查得到」。',
    fadeBottom: landing.fadeBottom,
  }
}
