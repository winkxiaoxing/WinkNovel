import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CONTINUE_IMPORT_MAX_FILE_BYTES,
  getContinueSourceChapterCount,
  getContinueSourceChapterRows,
  getInitialContinueWorkspaceMode,
  getUtf8ByteLength,
  shouldApplyContinueChapterLoad,
  validateContinueImportFiles,
} from './continueStudioUtils.js'

test('only the latest selected chapter request may update the editor', () => {
  assert.equal(shouldApplyContinueChapterLoad({
    requestId: 2,
    latestRequestId: 2,
    chapterNumber: 8,
    selectedChapter: 8,
  }), true)
  assert.equal(shouldApplyContinueChapterLoad({
    requestId: 1,
    latestRequestId: 2,
    chapterNumber: 7,
    selectedChapter: 8,
  }), false)
})

test('continue import file validation rejects unsupported and oversized files', () => {
  assert.match(
    validateContinueImportFiles([{ name: 'chapter.pdf', type: 'application/pdf', size: 20 }]),
    /不是 TXT/,
  )
  assert.match(
    validateContinueImportFiles([{
      name: 'chapter.txt',
      type: 'text/plain',
      size: CONTINUE_IMPORT_MAX_FILE_BYTES + 1,
    }]),
    /超过 20 MB/,
  )
  assert.equal(
    validateContinueImportFiles([{ name: 'chapter.txt', type: 'text/plain', size: 20 }]),
    '',
  )
  assert.equal(getUtf8ByteLength('中文'), 6)
})

test('source chapter count excludes blank and newly continued chapters', () => {
  const chapters = [
    { chapter_number: 1, imported: true, size: 100 },
    { chapter_number: 2, imported: true, size: 0 },
    { chapter_number: 3, imported: false, size: 200 },
  ]
  assert.deepEqual(
    getContinueSourceChapterRows(chapters).map((row) => row.chapter_number),
    [1, 2],
  )
  assert.equal(getContinueSourceChapterCount(chapters), 1)
  assert.deepEqual(
    getContinueSourceChapterRows([
      { chapter_number: 1, continue_source: true, size: 100 },
      { chapter_number: 2, continue_source: false, size: 100 },
    ]).map((row) => row.chapter_number),
    [1],
  )
})

test('only authoritative can_continue opens a book directly in creation mode', () => {
  assert.equal(getInitialContinueWorkspaceMode({ can_continue: true, status: 'ready' }), 'create')
  assert.equal(getInitialContinueWorkspaceMode({ status: 'ready' }), 'prep')
})
