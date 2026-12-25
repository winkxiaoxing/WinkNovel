import assert from 'node:assert/strict'
import test from 'node:test'

import { normalizeWorkflowTemplateStats } from './workflowTemplateStats.js'

test('normalizes the current keyed template stats response', () => {
  assert.deepEqual(
    normalizeWorkflowTemplateStats({
      fantasy: { install_count: 12, rating_avg: 4.8 },
    }),
    {
      fantasy: {
        template_id: 'fantasy',
        install_count: 12,
        rating_avg: 4.8,
      },
    },
  )
})

test('keeps compatibility with legacy template stats arrays', () => {
  assert.deepEqual(
    normalizeWorkflowTemplateStats([
      { template_id: 'mystery', install_count: 7 },
      null,
    ]),
    {
      mystery: {
        template_id: 'mystery',
        install_count: 7,
      },
    },
  )
})

test('returns an empty map for malformed template stats', () => {
  assert.deepEqual(normalizeWorkflowTemplateStats(null), {})
  assert.deepEqual(normalizeWorkflowTemplateStats('invalid'), {})
  assert.deepEqual(normalizeWorkflowTemplateStats({ broken: [] }), {})
})
