import assert from 'node:assert/strict'
import test from 'node:test'

import { hasExecutableWorkflowNode } from './workflowExecutablePolicy.js'

test('boundary-only draft has no executable node', () => {
  assert.equal(hasExecutableWorkflowNode([
    { id: 'start', type: 'start' },
    { id: 'end', type: 'end' },
  ]), false)
})

test('agent and nested agent snippets are executable', () => {
  assert.equal(hasExecutableWorkflowNode([{ id: 'agent', type: 'transform_agent' }]), true)
  assert.equal(hasExecutableWorkflowNode([{
    id: 'snippet',
    type: 'snippet',
    snippet: { nodes: [{ id: 'editor', type: 'editor_agent' }] },
  }]), true)
})
