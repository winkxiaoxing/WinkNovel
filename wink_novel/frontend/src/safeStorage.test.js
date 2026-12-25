import assert from 'node:assert/strict'
import test from 'node:test'

import {
  repairCriticalLocalStorage,
  safeStorageReadJson,
} from './safeStorage.js'

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial))
  return {
    get length() { return data.size },
    key(index) { return [...data.keys()][index] ?? null },
    getItem(key) { return data.has(key) ? data.get(key) : null },
    setItem(key, value) { data.set(key, String(value)) },
    removeItem(key) { data.delete(key) },
  }
}

test('malformed JSON is removed so the same cache cannot crash repeatedly', () => {
  const storage = memoryStorage({ broken: '{"unfinished":' })
  const value = safeStorageReadJson('broken', { safe: true }, { storage })

  assert.deepEqual(value, { safe: true })
  assert.equal(storage.getItem('broken'), null)
})

test('startup repair only removes malformed known JSON caches', () => {
  const storage = memoryStorage({
    'winknovel:appNav:v1': '{"broken":',
    'winknovel:wfSession:v1': '{"nav":"workbench"}',
    'outlineDraft:contextSummary:studio:one': 'plain text is valid here',
  })

  const result = repairCriticalLocalStorage(storage)

  assert.equal(result.removed, 1)
  assert.equal(storage.getItem('winknovel:appNav:v1'), null)
  assert.equal(storage.getItem('winknovel:wfSession:v1'), '{"nav":"workbench"}')
  assert.equal(storage.getItem('outlineDraft:contextSummary:studio:one'), 'plain text is valid here')
})
