/** 流式 UI 更新：只改单条消息，避免整表 map */

export function patchListItemById(list, id, patch) {
  const idx = list.findIndex((item) => item?.id === id)
  if (idx < 0) return list
  const next = list.slice()
  next[idx] = { ...next[idx], ...patch, id }
  return next
}

export function upsertListItemById(list, id, item) {
  const idx = list.findIndex((m) => m?.id === id)
  if (idx < 0) return [...list, { ...item, id }]
  const next = list.slice()
  next[idx] = { ...next[idx], ...item, id }
  return next
}
