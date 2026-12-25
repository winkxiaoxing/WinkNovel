import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildNovelStructureNav,
  chapterHasPlotPlan,
  isChapterNavVisible,
  parseCorrespondingChapterRangeToEnds,
} from './novelStructureNav.js'
import { parseChapterRange, normalizeChapterRangeLabel } from './chapterRangeUtils.js'

function expect(actual) {
  return {
    toBe(expected) { assert.equal(actual, expected) },
    toEqual(expected) { assert.deepEqual(actual, expected) },
    toHaveLength(expected) { assert.equal(actual?.length, expected) },
  }
}

describe('parseChapterRange', () => {
  it('parses standard and legacy chapter range formats', () => {
    expect(parseChapterRange('第1-100章')).toEqual([1, 100])
    expect(parseChapterRange('1-100章')).toEqual([1, 100])
    expect(parseChapterRange('第1章-第10章')).toEqual([1, 10])
    expect(parseChapterRange('第36章至第40章')).toEqual([36, 40])
    expect(parseChapterRange('第11章')).toEqual([11, 11])
  })

  it('normalizes labels to standard format', () => {
    expect(normalizeChapterRangeLabel('1-100章')).toBe('第1-100章')
    expect(normalizeChapterRangeLabel('第11章')).toBe('第11章')
  })
})

describe('parseCorrespondingChapterRangeToEnds', () => {
  it('matches parseChapterRange for nav tree', () => {
    const r = parseCorrespondingChapterRangeToEnds('第1章-第10章')
    expect(r).toEqual({ start: 1, end: 10 })
  })
})

describe('buildNovelStructureNav', () => {
  it('always shows volumes even when no planned blocks', () => {
    const tree = buildNovelStructureNav({
      outlineVolumes: { '卷1': { 对应章节: '第1-10章' } },
      volumeOutlines: {},
      blockOutlines: {},
      writtenChapters: [],
    })
    expect(tree.volumes).toHaveLength(1)
    expect(tree.volumes[0].empty).toBe(true)
  })

  it('hides unplanned blocks in chapter scope; shows block when chapter has plot', () => {
    const tree = buildNovelStructureNav({
      outlineVolumes: {},
      volumeOutlines: {
        卷1: {
          卷剧情块: [
            { 块标题: '块A', 对应章节: '第1-5章' },
            { 块标题: '块B', 对应章节: '第6-10章' },
          ],
        },
      },
      blockOutlines: {
        k1: {
          段落: '第1-5章',
          章节列表: [{ 章节号: '第1章', 本章剧情: '主角入门' }],
        },
      },
      writtenChapters: [],
      scope: 'chapter',
    })
    expect(tree.volumes[0].blocks).toHaveLength(1)
    expect(tree.volumes[0].blocks[0].chapters).toHaveLength(1)
  })

  it('plan scope shows all blocks and full chapter ranges', () => {
    const tree = buildNovelStructureNav({
      outlineVolumes: {},
      volumeOutlines: {
        卷1: {
          卷剧情块: [
            { 块标题: '块A', 对应章节: '第1-5章', 块故事: '开局' },
            { 块标题: '块B', 对应章节: '第6-10章' },
            { 块标题: '块C', 块故事: '仅有块纲' },
          ],
        },
      },
      blockOutlines: {
        k1: {
          段落: '第1-5章',
          章节列表: [{ 章节号: '第1章', 本章剧情: '主角入门' }],
        },
      },
      writtenChapters: [],
      scope: 'plan',
    })
    expect(tree.volumes[0].blocks).toHaveLength(3)
    expect(tree.volumes[0].blocks[0].chapters).toHaveLength(5)
    expect(tree.volumes[0].blocks[0].hasBlockPlan).toBe(true)
    expect(tree.volumes[0].blocks[1].hasBlockPlan).toBe(true)
    expect(tree.volumes[0].blocks[1].chapters).toHaveLength(5)
    expect(tree.volumes[0].blocks[2].hasBlockPlan).toBe(true)
    expect(tree.volumes[0].blocks[2].chapters).toHaveLength(0)
  })

  it('shows written chapter without plot plan', () => {
    expect(isChapterNavVisible({}, 3, new Set([3]))).toBe(true)
    expect(chapterHasPlotPlan({}, 3)).toBe(false)
  })

  it('shows full chapter range for legacy bare-number block labels', () => {
    const tree = buildNovelStructureNav({
      outlineVolumes: {},
      volumeOutlines: {
        卷1: {
          卷剧情块: [{ 块标题: '开局', 对应章节: '1-100章', 块故事: '主线' }],
        },
      },
      blockOutlines: {},
      writtenChapters: [1, 2, 3, 4, 5, 6],
      scope: 'plan',
    })
    expect(tree.volumes[0].blocks[0].chapters).toHaveLength(100)
    expect(tree.volumes[0].blocks[0].chapters[5].chapterNum).toBe(6)
  })

  it('uses outline volume name and block story as nav labels', () => {
    const tree = buildNovelStructureNav({
      outlineVolumes: { 卷1: { 卷名: '觉醒之始', 对应章节: '第1-10章' } },
      volumeOutlines: {
        卷1: {
          卷剧情块: [
            { 对应章节: '第1-5章', 块故事: '主角踏入异世界学院' },
          ],
        },
      },
      blockOutlines: {
        k1: {
          段落: '第1-5章',
          章节列表: [{ 章节号: '第1章', 本章剧情: '入学测试', 章节名称: '公式天赋' }],
        },
      },
      scope: 'plan',
    })
    expect(tree.volumes[0].label).toBe('觉醒之始')
    expect(tree.volumes[0].blocks[0].label).toBe('主角踏入异世界学院')
    expect(tree.volumes[0].blocks[0].chapters[0].planLabel).toBe('公式天赋')
  })
})
