import test from 'node:test'
import assert from 'node:assert/strict'
import { isNonePaint, tipExportFolderName, tipsInNumberRange } from './components/writingTipExport.js'

test('isNonePaint treats SVG empty fills as none', () => {
  assert.equal(isNonePaint('none'), true)
  assert.equal(isNonePaint('None'), true)
  assert.equal(isNonePaint('transparent'), true)
  assert.equal(isNonePaint('rgba(0, 0, 0, 0)'), true)
  assert.equal(isNonePaint('rgba(0,0,0,0)'), true)
  assert.equal(isNonePaint(''), true)
  assert.equal(isNonePaint(null), true)
  assert.equal(isNonePaint('rgb(78, 149, 137)'), false)
  assert.equal(isNonePaint('#4e9589'), false)
})

test('tipsInNumberRange keeps an inclusive period span', () => {
  const tips = [
    { number: 1, id: 'a' },
    { number: 7, id: 'b' },
    { number: 8, id: 'c' },
    { number: 101, id: 'd' },
  ]
  assert.deepEqual(tipsInNumberRange(tips, 7, 8).map((tip) => tip.number), [7, 8])
  assert.equal(tipsInNumberRange(tips, 8, 7).length, 2)
  assert.equal(tipsInNumberRange(tips, 1, 100).length, 3)
  assert.equal(tipsInNumberRange(tips, 90, 130).length, 1)
})

test('tipExportFolderName is filesystem-safe and keeps the period number', () => {
  assert.equal(tipExportFolderName({ number: 7, title: '前十章怎么写', id: 'tip-007' }), '007-前十章怎么写')
  assert.equal(tipExportFolderName({ number: 1, title: 'a/b:c', id: 'tip-001' }), '001-abc')
})
