import { useResizableSplit } from './useResizableSplit'

export default function ResizableSplitLayout({
  storageKey,
  left,
  right,
  className = 'outline-split-layout',
  disabled = false,
  defaultLeftFr = 1,
  defaultRightFr = 1.2,
}) {
  const { layoutRef, gridStyle, onResizeStart } = useResizableSplit({
    storageKey,
    defaultLeftFr,
    defaultRightFr,
    disabled,
  })

  return (
    <div
      ref={layoutRef}
      className={className}
      style={disabled ? undefined : gridStyle}
    >
      <div className="outline-split-col outline-split-col--left">{left}</div>
      {!disabled && (
        <div
          className="outline-split-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整左右区域宽度"
          onMouseDown={onResizeStart}
        />
      )}
      <div className="outline-split-col outline-split-col--right">{right}</div>
    </div>
  )
}
