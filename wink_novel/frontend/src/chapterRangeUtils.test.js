import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  extractChapterWindowLabel,
  normalizeChapterRangeLabel,
  parseChapterRange,
} from './chapterRangeUtils.js'

describe('chapter range parsing', () => {
  it('keeps supported chapter range formats', () => {
    assert.deepEqual(parseChapterRange('第1章-第10章'), [1, 10])
    assert.deepEqual(parseChapterRange('第1章—第10章'), [1, 10])
    assert.deepEqual(parseChapterRange('第1-10章'), [1, 10])
    assert.deepEqual(parseChapterRange('第1到10章'), [1, 10])
    assert.deepEqual(parseChapterRange('1-10章'), [1, 10])
    assert.deepEqual(parseChapterRange('1-10'), [1, 10])
    assert.deepEqual(parseChapterRange('对应章节：第10至20章'), [10, 20])
    assert.deepEqual(parseChapterRange('第一章至第十章'), [1, 10])
    assert.equal(normalizeChapterRangeLabel('61-120'), '第61-120章')
  })

  it('does not combine volume, block, year, or word-count numbers', () => {
    assert.deepEqual(parseChapterRange('规划卷2第23章'), [23, 23])
    assert.deepEqual(parseChapterRange('第1块第8章'), [8, 8])
    assert.deepEqual(parseChapterRange('第20章，目标3000字'), [20, 20])
    assert.equal(parseChapterRange('故事发生在2024-2025年'), null)
    assert.equal(parseChapterRange('目标3000-5000字'), null)
    assert.equal(parseChapterRange('第1卷到第3卷'), null)
    assert.equal(parseChapterRange('第1块到第3块'), null)
  })

  it('uses a real chapter mention instead of unrelated preceding numbers', () => {
    assert.equal(extractChapterWindowLabel('卷2第23章，目标3000字'), '第23章')
    assert.equal(extractChapterWindowLabel('2024-2025年完成规划', 7), '第7章')
  })
})
