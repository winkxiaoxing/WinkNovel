import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FEATURED_WRITING_TIP,
  WRITING_TIP_CATEGORIES,
  WRITING_TIPS,
  countWritingTipTitleChars,
  getDefaultFeaturedWritingTipId,
  getWritingTipById,
  splitWritingTipTitle,
} from './data/writingTips.js'

test('writing tips load the full WENAN catalog', () => {
  assert.equal(WRITING_TIPS.length, 130)
  assert.ok(WRITING_TIP_CATEGORIES.includes('全部'))
  assert.ok(WRITING_TIP_CATEGORIES.includes('美文'))
  assert.ok(WRITING_TIP_CATEGORIES.length >= 8)
})

test('writing tip titles stay within the 10 to 15 character display target', () => {
  WRITING_TIPS.forEach((tip) => {
    if (tip.format === 'lyric') return
    const length = countWritingTipTitleChars(tip.title)
    assert.ok(length >= 10 && length <= 15, `${tip.title} has ${length} characters`)
  })
})

test('writing tips include useful list content and valid categories', () => {
  const ids = new Set()
  WRITING_TIPS.forEach((tip) => {
    assert.ok(!ids.has(tip.id), `duplicate id: ${tip.id}`)
    ids.add(tip.id)
    assert.ok(WRITING_TIP_CATEGORIES.includes(tip.category), tip.category)
    if (tip.format === 'lyric') {
      assert.ok((tip.paragraphs || []).length >= 3, `${tip.id} paragraphs`)
      assert.ok((tip.homeIntro || tip.summary).length >= 24, tip.id)
    } else {
      assert.ok((tip.homeIntro || tip.summary).length >= 40, tip.id)
    }
    assert.ok(tip.points.length >= 4 && tip.points.length <= 6, `${tip.id} points=${tip.points.length}`)
    tip.points.forEach((point) => {
      assert.ok(point.title.length > 0)
      assert.ok(point.detail.length >= 28, `${tip.id}:${point.title}`)
    })
  })
  const defaultId = getDefaultFeaturedWritingTipId()
  assert.equal(FEATURED_WRITING_TIP, getWritingTipById(defaultId))
  assert.ok(FEATURED_WRITING_TIP.heroPoints.length >= 3)
  const [line1, line2] = splitWritingTipTitle(FEATURED_WRITING_TIP)
  assert.ok(line1.length > 0)
  assert.ok(line2.length > 0)

  const counts = WRITING_TIPS.reduce((acc, tip) => {
    acc[tip.points.length] = (acc[tip.points.length] || 0) + 1
    return acc
  }, {})
  assert.ok(Object.keys(counts).length >= 3, 'point counts should vary across tips')
})
