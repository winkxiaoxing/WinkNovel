import assert from 'node:assert/strict'
import test from 'node:test'

import {
  decodeJsonStringFragment,
  extractBodyFromWriterRaw,
  extractChapterTitleFromWriterRaw,
  fallbackChapterTitleFromBody,
  pickGeneratedChapterContent,
  shouldApplyGeneratedChapterRefresh,
} from './novelDetailWriterStream.js'

test('extracts body from complete writer JSON', () => {
  assert.equal(
    extractBodyFromWriterRaw('```json\n{"章节名称":"启程","正文":"第一行\\n第二行"}\n```'),
    '第一行\n第二行',
  )
})

test('extracts usable body from an unfinished JSON stream', () => {
  assert.equal(
    extractBodyFromWriterRaw('{"正文":"雨落长街，主角说：\\"走吧\\"。\\n钟声响起'),
    '雨落长街，主角说："走吧"。\n钟声响起',
  )
})

test('keeps direct markdown fallback behavior', () => {
  const body = '暮色压过群山，长风从城门穿过，所有人都听见远处的钟声，随后看见一盏孤灯沿着河岸缓缓靠近。'
  assert.equal(extractBodyFromWriterRaw(body), body)
  assert.equal(extractBodyFromWriterRaw(`# 第三章\n${body}`), body)
})

test('extracts streamed title escapes and fallback title', () => {
  assert.equal(decodeJsonStringFragment('风\\u96e8\\n夜'), '风雨\n夜')
  assert.equal(
    extractChapterTitleFromWriterRaw('{"章节名称":"风\\u96e8夜","正文":"...'),
    '风雨夜',
  )
  assert.equal(fallbackChapterTitleFromBody('  星 河 彼 岸 很 远  '), '星河彼岸很')
})

test('prefers persisted final chapter over streamed draft after generation', () => {
  assert.equal(
    pickGeneratedChapterContent('工作流编辑后的终稿', '写作节点的流式初稿'),
    '工作流编辑后的终稿',
  )
  assert.equal(
    pickGeneratedChapterContent('', '服务端读取失败时的流式正文'),
    '服务端读取失败时的流式正文',
  )
})

test('applies generated chapter refresh only to the still-current request and chapter', () => {
  const base = {
    chapterNumber: 35,
    requestedViewChapter: 35,
    currentViewChapter: 35,
    requestId: 4,
    latestRequestId: 4,
  }
  assert.equal(shouldApplyGeneratedChapterRefresh(base), true)
  assert.equal(shouldApplyGeneratedChapterRefresh({
    ...base,
    currentViewChapter: 34,
  }), false)
  assert.equal(shouldApplyGeneratedChapterRefresh({
    ...base,
    latestRequestId: 5,
  }), false)
})
