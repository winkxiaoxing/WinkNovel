import { forwardRef, useImperativeHandle, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'

/**
 * 通用虚拟列表：只渲染可见行，适合日志、实体、trace 等长列表。
 */
const VirtualList = forwardRef(function VirtualList({
  items = [],
  estimateSize = 28,
  overscan = 8,
  className = '',
  style = {},
  renderItem,
  emptyHint = null,
  header = null,
}, ref) {
  const parentRef = useRef(null)
  useImperativeHandle(ref, () => ({
    scrollToBottom() {
      const el = parentRef.current
      if (el) el.scrollTop = el.scrollHeight
    },
  }), [])
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => estimateSize,
    overscan,
  })

  if (!items.length) {
    return emptyHint ? <div className={className}>{emptyHint}</div> : null
  }

  return (
    <div ref={parentRef} className={className} style={{ overflow: 'auto', ...style }}>
      {header}
      <div style={{ height: virtualizer.getTotalSize(), width: '100%', position: 'relative' }}>
        {virtualizer.getVirtualItems().map((vRow) => (
          <div
            key={vRow.key}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${vRow.start}px)`,
            }}
          >
            {renderItem(items[vRow.index], vRow.index)}
          </div>
        ))}
      </div>
    </div>
  )
})

export default VirtualList
