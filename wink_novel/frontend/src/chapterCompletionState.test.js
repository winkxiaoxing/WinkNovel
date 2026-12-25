import assert from 'node:assert/strict'
import test from 'node:test'

import { shouldShowChapterFinalizePrompt } from './chapterCompletionState.js'

test('shows finalize prompt for workflow-written body awaiting state update', () => {
  assert.equal(shouldShowChapterFinalizePrompt({
    hasSelection: true,
    needsFinalize: true,
    isBlankChapter: false,
    isReadyToGenerate: false,
    hasContent: true,
  }), true)
})

test('keeps existing blank and ready-to-generate prompt behavior', () => {
  assert.equal(shouldShowChapterFinalizePrompt({
    hasSelection: true,
    needsFinalize: true,
    isBlankChapter: true,
    isReadyToGenerate: false,
    hasContent: false,
  }), true)
  assert.equal(shouldShowChapterFinalizePrompt({
    hasSelection: true,
    needsFinalize: true,
    isBlankChapter: false,
    isReadyToGenerate: true,
    hasContent: false,
  }), true)
})

test('hides finalize prompt after state update or without a selected chapter', () => {
  assert.equal(shouldShowChapterFinalizePrompt({
    hasSelection: true,
    needsFinalize: false,
    isBlankChapter: false,
    isReadyToGenerate: false,
    hasContent: true,
  }), false)
  assert.equal(shouldShowChapterFinalizePrompt({
    hasSelection: false,
    needsFinalize: true,
    isBlankChapter: false,
    isReadyToGenerate: false,
    hasContent: true,
  }), false)
})
