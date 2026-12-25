/** 卷 / 块 / 章 结构导航树（纯函数，可单测） */

import { parseChapterRange } from './chapterRangeUtils.js'

export function parseChapterNumFromLabel(label) {
  const m = String(label || '').match(/第\s*(\d+)\s*章/)
  return m ? parseInt(m[1], 10) : null
}

export function parseCorrespondingChapterRangeToEnds(text) {
  const range = parseChapterRange(text)
  if (!range) return null
  return { start: range[0], end: range[1] }
}

export function parseOutlineChapterRange(bo, storageKey) {
  const extract = (str) => {
    const range = parseChapterRange(str)
    if (!range) return null
    return { start: range[0], end: range[1] }
  }
  if (bo && typeof bo === 'object' && bo.段落) {
    const r = extract(bo.段落)
    if (r && r.start > 0) return r
  }
  const r2 = extract(storageKey)
  if (r2 && r2.start > 0) return r2
  const fallback = String(storageKey).match(/(\d+)/)
  if (fallback) {
    const n = parseInt(fallback[1], 10)
    return { start: n, end: n }
  }
  return { start: 0, end: 0 }
}

export function getChapterPlotPlanCard(blockOutlines, chapterNum) {
  const n = Number(chapterNum)
  if (!n || !blockOutlines || typeof blockOutlines !== 'object') return null

  const candidates = []
  for (const [key, bo] of Object.entries(blockOutlines)) {
    if (!bo || typeof bo !== 'object') continue
    const { start, end } = parseOutlineChapterRange(bo, key)
    if (start > 0 && start <= n && n <= end) {
      candidates.push({ span: end - start, bo })
    }
  }
  candidates.sort((a, b) => a.span - b.span)

  const scan = (bo) => {
    const list = Array.isArray(bo?.章节列表) ? bo.章节列表 : []
    for (const ch of list) {
      if (parseChapterNumFromLabel(ch?.章节号) === n) return ch
    }
    return null
  }

  for (const { bo } of candidates) {
    const card = scan(bo)
    if (card) return card
  }
  for (const bo of Object.values(blockOutlines)) {
    const card = scan(bo)
    if (card) return card
  }
  return null
}

export function chapterHasPlotPlan(blockOutlines, chapterNum) {
  const card = getChapterPlotPlanCard(blockOutlines, chapterNum)
  return Boolean(String(card?.本章剧情 || '').trim())
}

/** 已填写「本章剧情」的最大章号；无规划则返回 0 */
export function getLastPlannedChapterNumber(blockOutlines) {
  if (!blockOutlines || typeof blockOutlines !== 'object') return 0
  let max = 0
  for (const bo of Object.values(blockOutlines)) {
    const list = Array.isArray(bo?.章节列表) ? bo.章节列表 : []
    for (const ch of list) {
      const n = parseChapterNumFromLabel(ch?.章节号)
      if (!n) continue
      if (String(ch?.本章剧情 || '').trim()) max = Math.max(max, n)
    }
  }
  return max
}

export function isChapterNavVisible(blockOutlines, chapterNum, writtenSet) {
  const n = Number(chapterNum)
  if (!n || n < 1) return false
  return chapterHasPlotPlan(blockOutlines, n) || writtenSet.has(n)
}

function normalizeVolumeOutlineVo(rawVo) {
  if (!rawVo || typeof rawVo !== 'object') return null
  let vo = rawVo
  if (!vo.章节段规划 && typeof vo.生成内容 === 'string') {
    try {
      const inner = JSON.parse(vo.生成内容)
      if (inner && typeof inner === 'object') vo = inner
    } catch {
      return rawVo
    }
  }
  return vo
}

function blockHasPlanContent(block) {
  if (!block || typeof block !== 'object') return false
  return Boolean(
    String(block.块故事 || '').trim()
    || String(block.块标题 || '').trim()
    || String(block.对应章节 || '').trim(),
  )
}

function truncateText(text, max = 24) {
  const s = String(text || '').trim()
  if (!s) return ''
  return s.length <= max ? s : `${s.slice(0, max)}…`
}

function blockNavLabel(block, blockIndex) {
  const title = String(block.块标题 || '').trim()
  if (title) return title
  const story = String(block.块故事 || '').trim()
  if (story) return truncateText(story, 20)
  const blockRange = String(block.对应章节 || '').trim()
  return blockRange || `块${blockIndex + 1}`
}

function collectVolumeKeys(outlineVolumes, volumeOutlines) {
  const outlineKeys = outlineVolumes && typeof outlineVolumes === 'object'
    ? Object.keys(outlineVolumes)
    : []
  // 卷列表以大纲为准；仅在大纲尚无卷结构时回退到卷纲键
  const keys = outlineKeys.length > 0
    ? outlineKeys
    : (volumeOutlines && typeof volumeOutlines === 'object' ? Object.keys(volumeOutlines) : [])
  return [...keys].sort((a, b) => {
    const pa = parseCorrespondingChapterRangeToEnds(
      outlineVolumes?.[a]?.对应章节 || volumeOutlines?.[a]?.对应章节 || '',
    )
    const pb = parseCorrespondingChapterRangeToEnds(
      outlineVolumes?.[b]?.对应章节 || volumeOutlines?.[b]?.对应章节 || '',
    )
    if (pa && pb) return pa.start - pb.start
    return a.localeCompare(b, 'zh-CN')
  })
}

/**
 * @returns {{
 *   volumes: Array<{
 *     volKey: string,
 *     label: string,
 *     rangeLabel: string,
 *     blocks: Array<{
 *       volKey: string,
 *       blockIndex: number,
 *       label: string,
 *       rangeLabel: string,
 *       start: number,
 *       end: number,
 *       blockStory: string,
 *       chapters: Array<{ chapterNum: number, hasPlot: boolean, isWritten: boolean }>
 *     }>,
 *     empty: boolean
 *   }>
 * }}
 */
export function buildNovelStructureNav({
  outlineVolumes = {},
  volumeOutlines = {},
  blockOutlines = {},
  writtenChapters = [],
  scope = 'chapter',
}) {
  const writtenSet = new Set((writtenChapters || []).map(Number).filter((n) => n > 0))
  const isPlanScope = scope === 'plan'
  const volKeys = collectVolumeKeys(outlineVolumes, volumeOutlines)
  // 章节卡先建一次索引，避免每生成一个导航节点都再次扫描全部块纲。
  const planCardByChapter = new Map()
  for (const bo of Object.values(blockOutlines || {})) {
    const list = Array.isArray(bo?.章节列表) ? bo.章节列表 : []
    for (const card of list) {
      const chapterNum = parseChapterNumFromLabel(card?.章节号)
      if (chapterNum && !planCardByChapter.has(chapterNum)) {
        planCardByChapter.set(chapterNum, card)
      }
    }
  }
  const indexedHasPlot = (chapterNum) => Boolean(
    String(planCardByChapter.get(Number(chapterNum))?.本章剧情 || '').trim(),
  )
  const indexedPlanLabel = (chapterNum) => {
    const card = planCardByChapter.get(Number(chapterNum))
    return String(card?.章节名称 || card?.本章标题 || '').trim()
  }

  const volumes = volKeys.map((volKey) => {
    const rawVo = volumeOutlines[volKey]
    const vo = normalizeVolumeOutlineVo(rawVo) || {}
    const volBasic = outlineVolumes?.[volKey] || {}
    const rangeLabel = String(vo.对应章节 || volBasic.对应章节 || '').trim()
    const volRange = parseCorrespondingChapterRangeToEnds(rangeLabel)
    const blocks = []

    const blockList = Array.isArray(vo.卷剧情块) ? vo.卷剧情块 : []
    blockList.forEach((block, blockIndex) => {
      if (!block || typeof block !== 'object') return
      const blockRange = String(block.对应章节 || '').trim()
      const parsed = parseCorrespondingChapterRangeToEnds(blockRange)

      const chapterNodes = []
      if (parsed) {
        for (let n = parsed.start; n <= parsed.end; n += 1) {
          if (isPlanScope) {
            chapterNodes.push({
              chapterNum: n,
              hasPlot: indexedHasPlot(n),
              isWritten: writtenSet.has(n),
              planLabel: indexedPlanLabel(n),
            })
          } else if (indexedHasPlot(n) || writtenSet.has(n)) {
            chapterNodes.push({
              chapterNum: n,
              hasPlot: indexedHasPlot(n),
              isWritten: writtenSet.has(n),
              planLabel: indexedPlanLabel(n),
            })
          }
        }
      }

      const hasBlockPlan = blockHasPlanContent(block)
      const showBlock = isPlanScope
        ? hasBlockPlan || parsed != null
        : chapterNodes.length > 0

      if (!showBlock) return

      blocks.push({
        volKey,
        blockIndex,
        label: blockNavLabel(block, blockIndex),
        rangeLabel: blockRange,
        start: parsed?.start ?? 0,
        end: parsed?.end ?? 0,
        blockStory: String(block.块故事 || '').trim(),
        hasBlockPlan,
        hasChapterPlans: chapterNodes.some((c) => c.hasPlot),
        chapters: chapterNodes,
      })
    })

    return {
      volKey,
      label: String(vo.卷名 || volBasic.卷名 || volKey).trim() || volKey,
      rangeLabel,
      start: volRange?.start ?? 0,
      end: volRange?.end ?? 0,
      blocks,
      empty: blocks.length === 0,
    }
  })

  return { volumes }
}

/** 计算最新章节所在的卷/块（用于初次加载默认展开） */
export function findLatestLocation(navTree, latestChapter) {
  const n = Number(latestChapter) || 0
  if (!n) {
    const firstVol = navTree.volumes[0]
    if (!firstVol) return { volKey: '', blockIndex: null }
    const firstBlock = firstVol.blocks[0]
    return { volKey: firstVol.volKey, blockIndex: firstBlock ? firstBlock.blockIndex : null }
  }
  for (const vol of navTree.volumes) {
    for (const block of vol.blocks) {
      if (block.start <= n && n <= block.end) {
        return { volKey: vol.volKey, blockIndex: block.blockIndex }
      }
    }
  }
  // fallback：最后一卷的最后一个块
  const lastVol = navTree.volumes[navTree.volumes.length - 1]
  if (!lastVol) return { volKey: '', blockIndex: null }
  const lastBlock = lastVol.blocks[lastVol.blocks.length - 1]
  return { volKey: lastVol.volKey, blockIndex: lastBlock ? lastBlock.blockIndex : null }
}

export function resolvePlotPlanTargetForChapter(chapterNum, volumeOutlines, outlineVolumes, preferredVolKey = null) {
  const n = Number(chapterNum)
  const volKeys = Object.keys(volumeOutlines || {})
  const fallback = { volKey: String(preferredVolKey || volKeys[0] || '').trim(), blockIndex: 0 }
  if (!n || n < 1) return fallback

  const findBlockInVol = (volKey, vo) => {
    const blocks = Array.isArray(vo?.卷剧情块) ? vo.卷剧情块 : []
    for (let i = 0; i < blocks.length; i++) {
      const { start, end } = parseOutlineChapterRange(
        { 段落: blocks[i]?.对应章节 },
        blocks[i]?.对应章节,
      )
      if (start > 0 && start <= n && n <= end) return i
    }
    return -1
  }

  if (preferredVolKey && volumeOutlines[preferredVolKey]) {
    const vo = normalizeVolumeOutlineVo(volumeOutlines[preferredVolKey]) || volumeOutlines[preferredVolKey]
    const bi = findBlockInVol(preferredVolKey, vo)
    if (bi >= 0) return { volKey: preferredVolKey, blockIndex: bi }
  }

  for (const volKey of volKeys) {
    const vo = normalizeVolumeOutlineVo(volumeOutlines[volKey]) || volumeOutlines[volKey]
    const bi = findBlockInVol(volKey, vo)
    if (bi >= 0) return { volKey, blockIndex: bi }
  }

  const outlineVols = outlineVolumes || {}
  for (const [volKey, volData] of Object.entries(outlineVols)) {
    const range = parseCorrespondingChapterRangeToEnds(volData?.对应章节)
    if (range && range.start <= n && n <= range.end) {
      return { volKey, blockIndex: 0 }
    }
  }

  return fallback
}

/** 选中消失时回退到最近可见章 */
export function resolveFallbackSelection(navTree, { volKey, blockIndex, chapterNum }) {
  const vol = navTree.volumes.find((v) => v.volKey === volKey)
  if (vol) {
    const block = vol.blocks.find((b) => b.blockIndex === blockIndex)
    if (block) {
      const still = block.chapters.find((c) => c.chapterNum === chapterNum)
      if (still) {
        return { volKey, blockIndex, chapterNum }
      }
      const last = block.chapters[block.chapters.length - 1]
      if (last) return { volKey, blockIndex, chapterNum: last.chapterNum }
    }
    const firstBlock = vol.blocks[0]
    if (firstBlock?.chapters?.length) {
      return {
        volKey,
        blockIndex: firstBlock.blockIndex,
        chapterNum: firstBlock.chapters[0].chapterNum,
      }
    }
    return { volKey, blockIndex: 0, chapterNum: null }
  }

  for (const v of navTree.volumes) {
    for (const b of v.blocks) {
      if (b.chapters.length) {
        return {
          volKey: v.volKey,
          blockIndex: b.blockIndex,
          chapterNum: b.chapters[0].chapterNum,
        }
      }
    }
  }

  const firstVol = navTree.volumes[0]
  return {
    volKey: firstVol?.volKey || '',
    blockIndex: 0,
    chapterNum: null,
  }
}
