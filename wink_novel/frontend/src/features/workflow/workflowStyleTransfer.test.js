import assert from 'node:assert/strict'
import test from 'node:test'

import { OFFICIAL_TEMPLATE_IDS, getTemplateTier } from './officialCatalog.js'
import { NODE_TYPES, PRESET_IDS, listPaletteNodes } from './nodeRegistry.js'
import { getTemplateMeta } from './workflowTemplateMeta.js'
import { ensureWorkflowBoundaryNodes } from './workflowBoundaryNodes.js'

test('style transfer preset is registered as a creative official template', () => {
  assert.ok(OFFICIAL_TEMPLATE_IDS.includes('preset_style_transfer'))
  assert.ok(PRESET_IDS.includes('preset_style_transfer'))
  assert.equal(getTemplateTier('preset_style_transfer'), 'creative')
  assert.deepEqual(getTemplateMeta('preset_style_transfer').functions, ['write', 'refine'])
})

test('style sample input is bounded and not exposed as a bare palette node', () => {
  const styleInput = NODE_TYPES.style_samples
  assert.equal(styleInput.defaultConfig.max_chars, 30000)
  assert.equal(styleInput.defaultConfig.sample_text, '')
  assert.deepEqual(styleInput.outputs, ['samples'])
  assert.equal(listPaletteNodes().some((item) => item.id === 'style_samples'), false)
})

test('style sample is an independent source node without an input port', () => {
  assert.deepEqual(NODE_TYPES.style_samples.inputs, [])
})

test('legacy incoming edges into style sample sources are migrated away', () => {
  const workflow = ensureWorkflowBoundaryNodes({
    nodes: [
      { id: 'n_start', type: 'start' },
      { id: 'n_samples', type: 'style_samples' },
      { id: 'n_agent', type: 'transform_agent' },
      { id: 'n_end', type: 'end' },
    ],
    edges: [
      { id: 'bad', source: 'n_start', target: 'n_samples' },
      { id: 'good', source: 'n_samples', target: 'n_agent' },
    ],
  })
  assert.deepEqual(workflow.edges.map((edge) => edge.id), ['good'])
})

test('new adaptation and ensemble presets are registered', () => {
  for (const id of [
    'preset_screenplay_adaptation',
    'preset_audio_drama_adaptation',
    'preset_ensemble_conflict',
  ]) {
    assert.ok(OFFICIAL_TEMPLATE_IDS.includes(id))
    assert.ok(PRESET_IDS.includes(id))
    assert.equal(getTemplateTier(id), 'creative')
  }
  assert.deepEqual(NODE_TYPES.text_input.outputs, ['text'])
  assert.equal(NODE_TYPES.text_input.defaultConfig.max_chars, 50000)
})
