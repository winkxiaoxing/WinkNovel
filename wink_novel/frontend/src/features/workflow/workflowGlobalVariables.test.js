import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_PAST_PLOT_SUMMARIES_WINDOW,
  DEFAULT_GLOBAL_VARIABLE_KEYS,
  MAX_PAST_PLOT_SUMMARIES_WINDOW,
  MAX_RECENT_CHAPTERS_WINDOW,
  VISIBLE_GLOBAL_VARIABLE_KEYS,
  clampPastPlotSummariesWindow,
  clampRecentChaptersWindow,
  normalizeGlobalVariableKeys,
} from './workflowGlobalVariables.js'

test('global variable panel exposes eight core fields plus plot summaries', () => {
  assert.equal(DEFAULT_GLOBAL_VARIABLE_KEYS.length, 9)
  assert.deepEqual(VISIBLE_GLOBAL_VARIABLE_KEYS, [
    'full_outline',
    'volume_outline',
    'block_outline',
    'chapter_plan',
    'past_plot_summaries',
    'recent_chapters',
    'active_entities',
    'cooldown_entities',
    'resolved_entities',
  ])
})

test('recent chapter window never exceeds the start-node limit', () => {
  assert.equal(MAX_RECENT_CHAPTERS_WINDOW, 3)
  assert.equal(clampRecentChaptersWindow(8), 3)
  assert.equal(clampRecentChaptersWindow(3, 2), 2)
  assert.equal(clampRecentChaptersWindow(1, 2), 1)
})

test('plot summary window has its own start-node limit', () => {
  assert.equal(DEFAULT_PAST_PLOT_SUMMARIES_WINDOW, 5)
  assert.equal(MAX_PAST_PLOT_SUMMARIES_WINDOW, 20)
  assert.equal(clampPastPlotSummariesWindow(99), 20)
  assert.equal(clampPastPlotSummariesWindow(8, 4), 4)
  assert.equal(clampPastPlotSummariesWindow(undefined, 3), 3)
})

test('selected globals are normalized to the panel and payload order', () => {
  assert.deepEqual(
    normalizeGlobalVariableKeys([
      'recent_chapters',
      'active_entities',
      'full_outline',
      'past_plot_summaries',
      'world_state',
    ]),
    [
      'full_outline',
      'past_plot_summaries',
      'recent_chapters',
      'active_entities',
    ],
  )
})
