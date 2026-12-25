import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isBatchChapterPlanRequest } from './workbenchPlanRouting.js'

describe('workbench chapter planning route detection', () => {
  it('keeps single-chapter planning on the single chapter action', () => {
    assert.equal(isBatchChapterPlanRequest('规划第5章'), false)
    assert.equal(isBatchChapterPlanRequest('请完善第 12 章剧情规划并写回系统'), false)
    assert.equal(isBatchChapterPlanRequest('接下来1章'), false)
    assert.equal(isBatchChapterPlanRequest('后1章'), false)
  })

  it('recognizes explicit ranges, lists, and multi-chapter requests', () => {
    assert.equal(isBatchChapterPlanRequest('规划第5-8章'), true)
    assert.equal(isBatchChapterPlanRequest('规划第5章至第8章'), true)
    assert.equal(isBatchChapterPlanRequest('规划第5章和第8章'), true)
    assert.equal(isBatchChapterPlanRequest('规划第5、6章'), true)
    assert.equal(isBatchChapterPlanRequest('批量规划后面的章节'), true)
    assert.equal(isBatchChapterPlanRequest('接下来3章'), true)
    assert.equal(isBatchChapterPlanRequest('后两章'), true)
    assert.equal(isBatchChapterPlanRequest('先看后1章，再规划接下来3章'), true)
  })

  it('does not treat other numbered structures as chapter batches', () => {
    assert.equal(isBatchChapterPlanRequest('规划卷2第23章'), false)
    assert.equal(isBatchChapterPlanRequest('第1块第8章'), false)
    assert.equal(isBatchChapterPlanRequest('第20章，目标3000字'), false)
    assert.equal(isBatchChapterPlanRequest('2024-2025年完成第5章'), false)
  })
})
