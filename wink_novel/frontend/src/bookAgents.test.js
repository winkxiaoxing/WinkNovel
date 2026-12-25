import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildNovelAgentModelsForSave,
  normalizeNovelAgentModels,
} from './bookAgents.js'

test('legacy book agent keys normalize to canonical keys', () => {
  const normalized = normalizeNovelAgentModels({
    writer: 'writer-model',
    block_outline: 'plan-model',
    quality_check: 'check-model',
    state_update: 'state-model',
    refine: 'refine-model',
  })

  assert.equal(normalized.WriterAgent, 'writer-model')
  assert.equal(normalized.BlockOutlineAgent, 'plan-model')
  assert.equal(normalized.LogicCheckAgent, 'check-model')
  assert.equal(normalized.StateUpdateAgent, 'state-model')
  assert.equal(normalized.RefineAgent, 'refine-model')
  assert.equal('writer' in normalized, false)
  assert.equal('quality_check' in normalized, false)
})

test('canonical book agent keys win and obsolete aliases are not saved', () => {
  const saved = buildNovelAgentModelsForSave({
    writer: 'legacy-writer',
    WriterAgent: 'canonical-writer',
    logic_check: 'legacy-check',
    LogicCheckAgent: 'canonical-check',
  })

  assert.equal(saved.WriterAgent, 'canonical-writer')
  assert.equal(saved.LogicCheckAgent, 'canonical-check')
  assert.equal('writer' in saved, false)
  assert.equal('logic_check' in saved, false)
})
