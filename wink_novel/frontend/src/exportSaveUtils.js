function parseExportFilename(contentDisposition, fallback = 'export.txt') {
  const header = String(contentDisposition || '')
  if (!header) return fallback
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header)
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1])
    } catch {
      // fall through
    }
  }
  const plain = /filename="([^"]+)"/i.exec(header)
  if (plain?.[1]) return plain[1]
  return fallback
}

export function resolveExportFilename(response, fallback = 'export.txt') {
  const header = response?.headers?.['content-disposition']
    || response?.headers?.['Content-Disposition']
  return parseExportFilename(header, fallback)
}

function buildSavePickerTypes(filename, mimeType) {
  const ext = String(filename || '').split('.').pop()?.toLowerCase() || ''
  const accept = {}
  if (mimeType) accept[mimeType] = ext ? [`.${ext}`] : []
  return [{
    description: ext ? `${ext.toUpperCase()} 文件` : '导出文件',
    accept,
  }]
}

export async function saveExportBlob(blob, filename, mimeType) {
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: buildSavePickerTypes(filename, mimeType),
      })
      const writable = await handle.createWritable()
      await writable.write(blob)
      await writable.close()
      return { method: 'picker' }
    } catch (err) {
      if (err?.name === 'AbortError') return { method: 'cancelled' }
    }
  }

  const url = URL.createObjectURL(blob)
  try {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    anchor.rel = 'noopener'
    anchor.style.display = 'none'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    return { method: 'download' }
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
