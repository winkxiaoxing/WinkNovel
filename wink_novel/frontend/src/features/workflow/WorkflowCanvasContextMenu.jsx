import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { EDGE_LINE_STYLES } from './canvasActions'

const LAYOUT_OPTIONS = [
  { id: 'tree', label: '树形布局' },
  { id: 'linear', label: '线性布局' },
  { id: 'compact', label: '紧凑布局' },
]

function MenuHeader({ icon, title, subtitle }) {
  return (
    <div className="wf-canvas-menu-head">
      {icon && <span className="wf-canvas-menu-head-icon" aria-hidden>{icon}</span>}
      <div className="wf-canvas-menu-head-text">
        <strong>{title}</strong>
        {subtitle && <span>{subtitle}</span>}
      </div>
    </div>
  )
}

function MenuItem({ icon, label, shortcut, disabled, danger, active, onClick }) {
  return (
    <button
      type="button"
      className={[
        'wf-canvas-menu-item',
        danger ? 'is-danger' : '',
        active ? 'is-active' : '',
        disabled ? 'is-disabled' : '',
      ].filter(Boolean).join(' ')}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="wf-canvas-menu-item-main">
        {icon && <span className="wf-canvas-menu-item-icon" aria-hidden>{icon}</span>}
        <span>{label}</span>
      </span>
      {shortcut && <kbd>{shortcut}</kbd>}
    </button>
  )
}

function MenuSep() {
  return <div className="wf-canvas-menu-sep" role="separator" />
}

function MenuGroup({ label, children }) {
  return (
    <div className="wf-canvas-menu-group">
      {label && <div className="wf-canvas-menu-label">{label}</div>}
      {children}
    </div>
  )
}

function EdgeStyleGroup({ edgeLineStyle, edgeLineStyleMixed, onStyle }) {
  return (
    <MenuGroup label="线条样式">
      {EDGE_LINE_STYLES.map((s) => (
        <MenuItem
          key={s.id}
          icon={s.id === 'bezier' ? '⌒' : s.id === 'straight' ? '─' : s.id === 'step' ? '┐' : '∿'}
          label={s.label}
          active={!edgeLineStyleMixed && edgeLineStyle === s.id}
          onClick={() => onStyle(s.id)}
        />
      ))}
      {edgeLineStyleMixed && (
        <div className="wf-canvas-menu-hint">当前选中连线样式不一致，选择后将统一应用</div>
      )}
    </MenuGroup>
  )
}

function EdgeAnimateGroup({ edgeAnimated, edgeAnimateMixed, fire }) {
  return (
    <MenuGroup label="连线动画">
      <MenuItem
        icon="▶"
        label={edgeAnimateMixed ? '统一开启流动动画' : '开启流动动画'}
        active={!edgeAnimateMixed && edgeAnimated}
        onClick={() => fire('edge-animate', true)}
      />
      <MenuItem
        icon="⏸"
        label={edgeAnimateMixed ? '统一关闭流动动画' : '关闭流动动画'}
        active={!edgeAnimateMixed && !edgeAnimated}
        onClick={() => fire('edge-animate', false)}
      />
    </MenuGroup>
  )
}

function ClipboardGroup({ hasNodeSelection, canPaste, fire, showPaste = true }) {
  return (
    <MenuGroup label="剪贴板">
      <MenuItem icon="⎘" label="复制" shortcut="Ctrl+C" disabled={!hasNodeSelection} onClick={() => fire('copy')} />
      <MenuItem icon="⧉" label="原位复制" shortcut="Ctrl+D" disabled={!hasNodeSelection} onClick={() => fire('duplicate')} />
      {showPaste && (
        <MenuItem icon="📋" label="粘贴" shortcut="Ctrl+V" disabled={!canPaste} onClick={() => fire('paste')} />
      )}
      <MenuItem
        icon="✕"
        label="删除"
        shortcut="Del"
        danger
        disabled={!hasNodeSelection}
        onClick={() => fire('delete-selection')}
      />
    </MenuGroup>
  )
}

function AlignGroup({ canAlign, canDistribute, fire }) {
  if (!canAlign) return null
  return (
    <>
      <MenuGroup label="对齐">
        <MenuItem icon="⊣" label="左对齐" onClick={() => fire('align', 'left')} />
        <MenuItem icon="⊜" label="水平居中" onClick={() => fire('align', 'center-h')} />
        <MenuItem icon="⊢" label="右对齐" onClick={() => fire('align', 'right')} />
        <MenuItem icon="⊤" label="顶对齐" onClick={() => fire('align', 'top')} />
        <MenuItem icon="⊞" label="垂直居中" onClick={() => fire('align', 'center-v')} />
        <MenuItem icon="⊥" label="底对齐" onClick={() => fire('align', 'bottom')} />
      </MenuGroup>
      <MenuGroup label="分布">
        <MenuItem icon="⇹" label="水平均分" disabled={!canDistribute} onClick={() => fire('distribute', 'distribute-h')} />
        <MenuItem icon="⇕" label="垂直均分" disabled={!canDistribute} onClick={() => fire('distribute', 'distribute-v')} />
        <MenuItem icon="⊡" label="水平紧凑排列" onClick={() => fire('arrange-compact')} />
      </MenuGroup>
    </>
  )
}

function LayoutGroup({ scope = 'selection', fire }) {
  const prefix = scope === 'all' ? 'auto-layout' : 'auto-layout-selection'
  return (
    <MenuGroup label="自动布局">
      {LAYOUT_OPTIONS.map((opt) => (
        <MenuItem
          key={opt.id}
          icon="⊞"
          label={scope === 'all' ? `全部 · ${opt.label}` : `选区 · ${opt.label}`}
          onClick={() => fire(prefix, opt.id)}
        />
      ))}
    </MenuGroup>
  )
}

function ViewGroup({ fire }) {
  return (
    <MenuGroup label="视图">
      <MenuItem icon="⊕" label="放大" shortcut="Ctrl++" onClick={() => fire('zoom-in')} />
      <MenuItem icon="⊖" label="缩小" shortcut="Ctrl+-" onClick={() => fire('zoom-out')} />
      <MenuItem icon="100" label="重置为 100%" onClick={() => fire('zoom-reset')} />
      <MenuItem icon="⊡" label="适应画布" onClick={() => fire('fit-view')} />
      <MenuItem icon="◎" label="聚焦当前选区" onClick={() => fire('focus-selection')} />
    </MenuGroup>
  )
}

function SelectionUtilityGroup({ hasNodeSelection, hasEdgeSelection, fire }) {
  return (
    <MenuGroup label="选择">
      <MenuItem icon="▢" label="全选节点" shortcut="Ctrl+A" onClick={() => fire('select-all')} />
      <MenuItem icon="⟶" label="全选连线" onClick={() => fire('select-all-edges')} />
      {hasNodeSelection && (
        <MenuItem icon="⟷" label="选中相关连线" onClick={() => fire('select-linked-edges')} />
      )}
      <MenuItem icon="○" label="取消选择" shortcut="Esc" onClick={() => fire('clear-selection')} />
      {(hasNodeSelection || hasEdgeSelection) && (
        <MenuItem icon="✕" label="删除选区" shortcut="Del" danger onClick={() => fire('delete-selection')} />
      )}
    </MenuGroup>
  )
}

function NodeSingleExtras({ fire }) {
  return (
    <>
      <MenuGroup label="节点">
        <MenuItem icon="⚙" label="打开配置面板" onClick={() => fire('open-inspector')} />
        <MenuItem icon="◎" label="聚焦此节点" onClick={() => fire('focus-node')} />
      </MenuGroup>
      <MenuGroup label="关联选择">
        <MenuItem icon="↓" label="选中下游节点" onClick={() => fire('select-connected', 'downstream')} />
        <MenuItem icon="↑" label="选中上游节点" onClick={() => fire('select-connected', 'upstream')} />
        <MenuItem icon="↕" label="选中全部相连节点" onClick={() => fire('select-connected', 'all')} />
        <MenuItem icon="⟷" label="选中相关连线" onClick={() => fire('select-linked-edges')} />
      </MenuGroup>
    </>
  )
}

function NodeBatchExtras({ fire }) {
  return (
    <MenuGroup label="选区">
      <MenuItem icon="⟷" label="选中相关连线" onClick={() => fire('select-linked-edges')} />
      <MenuItem icon="○" label="取消选择" shortcut="Esc" onClick={() => fire('clear-selection')} />
    </MenuGroup>
  )
}

function ZOrderGroup({ hasNodeSelection, fire }) {
  return (
    <MenuGroup label="层级">
      <MenuItem icon="↑" label="置于顶层" disabled={!hasNodeSelection} onClick={() => fire('bring-front')} />
      <MenuItem icon="↓" label="置于底层" disabled={!hasNodeSelection} onClick={() => fire('send-back')} />
    </MenuGroup>
  )
}

function EdgeEndpointGroup({ fire }) {
  return (
    <MenuGroup label="端点">
      <MenuItem icon="◉" label="选中源节点" onClick={() => fire('select-edge-endpoint', 'source')} />
      <MenuItem icon="◎" label="选中目标节点" onClick={() => fire('select-edge-endpoint', 'target')} />
      <MenuItem icon="⇄" label="选中两端节点" onClick={() => fire('select-edge-endpoint', 'both')} />
    </MenuGroup>
  )
}

export default function WorkflowCanvasContextMenu({
  open,
  x = 0,
  y = 0,
  kind = 'pane',
  title = '',
  subtitle = '',
  nodeCount = 0,
  edgeCount = 0,
  canPaste = false,
  edgeLineStyle = 'bezier',
  edgeLineStyleMixed = false,
  edgeAnimated = true,
  edgeAnimateMixed = false,
  onAction,
  onQuickInsert,
  onClose,
}) {
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    const onPointer = (e) => {
      if (e.button === 2) return
      if (ref.current?.contains(e.target)) return
      onClose?.()
    }
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.()
    }
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])

  useEffect(() => {
    if (!open || !ref.current) return undefined
    const el = ref.current
    const reposition = () => {
      const rect = el.getBoundingClientRect()
      const pad = 8
      let left = x
      let top = y
      if (left + rect.width > window.innerWidth - pad) {
        left = Math.max(pad, window.innerWidth - rect.width - pad)
      }
      if (top + rect.height > window.innerHeight - pad) {
        top = Math.max(pad, window.innerHeight - rect.height - pad)
      }
      el.style.left = `${left}px`
      el.style.top = `${top}px`
    }
    reposition()
    requestAnimationFrame(reposition)
    return undefined
  }, [open, x, y, kind, nodeCount, edgeCount, title, canPaste, edgeLineStyle])

  if (!open) return null

  const hasNodeSelection = nodeCount > 0
  const hasEdgeSelection = edgeCount > 0
  const canAlign = nodeCount >= 2
  const canDistribute = nodeCount >= 3
  const _multiNodes = nodeCount > 1
  const multiEdges = edgeCount > 1

  const fire = (action, payload) => {
    onAction?.(action, payload)
    onClose?.()
  }

  const headByKind = {
    node: { icon: '◆', title: title || '创作节点', subtitle: subtitle || 'Agent 组件' },
    nodes: { icon: '▢', title: title || `已选 ${nodeCount} 个节点`, subtitle: subtitle || '批量操作' },
    edge: { icon: '⟶', title: title || '连线', subtitle: subtitle || '数据流向' },
    edges: { icon: '⟶', title: title || `已选 ${edgeCount} 条连线`, subtitle: subtitle || '批量修改样式' },
    mixed: { icon: '◎', title: title || '混合选区', subtitle: subtitle || `${nodeCount} 节点 · ${edgeCount} 连线` },
    pane: { icon: '⊞', title: '画布', subtitle: '策略编排区域' },
    'pane-selection': {
      icon: '◎',
      title: '当前选区',
      subtitle: `${nodeCount ? `${nodeCount} 节点` : ''}${nodeCount && edgeCount ? ' · ' : ''}${edgeCount ? `${edgeCount} 连线` : ''}`,
    },
  }
  const head = headByKind[kind] || headByKind.pane

  return createPortal(
    <div
      ref={ref}
      className={`wf-canvas-menu wf-canvas-menu--${kind}`}
      style={{ left: x, top: y }}
      role="menu"
      onContextMenu={(e) => e.preventDefault()}
    >
      <MenuHeader {...head} />

      <div className="wf-canvas-menu-body">
        {kind === 'node' && (
          <>
            <NodeSingleExtras fire={fire} />
            <MenuSep />
            <ClipboardGroup hasNodeSelection={hasNodeSelection} canPaste={canPaste} fire={fire} showPaste={false} />
            <MenuSep />
            <ZOrderGroup hasNodeSelection={hasNodeSelection} fire={fire} />
            <MenuSep />
            <ViewGroup fire={fire} />
          </>
        )}

        {kind === 'nodes' && (
          <>
            <NodeBatchExtras fire={fire} />
            <MenuSep />
            <ClipboardGroup hasNodeSelection={hasNodeSelection} canPaste={canPaste} fire={fire} />
            <MenuSep />
            <ZOrderGroup hasNodeSelection={hasNodeSelection} fire={fire} />
            <AlignGroup canAlign={canAlign} canDistribute={canDistribute} fire={fire} />
            <MenuSep />
            <LayoutGroup scope="selection" fire={fire} />
            <MenuSep />
            <ViewGroup fire={fire} />
          </>
        )}

        {(kind === 'edge' || kind === 'edges') && (
          <>
            <EdgeEndpointGroup fire={fire} />
            <MenuSep />
            <MenuGroup label="连线操作">
              <MenuItem
                icon="✕"
                label={multiEdges ? `删除 ${edgeCount} 条连线` : '删除连线'}
                shortcut="Del"
                danger
                onClick={() => fire('delete-selection')}
              />
            </MenuGroup>
            <MenuSep />
            <EdgeStyleGroup
              edgeLineStyle={edgeLineStyle}
              edgeLineStyleMixed={edgeLineStyleMixed}
              onStyle={(id) => fire('edge-style', id)}
            />
            <MenuSep />
            <EdgeAnimateGroup edgeAnimated={edgeAnimated} edgeAnimateMixed={edgeAnimateMixed} fire={fire} />
            <MenuSep />
            <ViewGroup fire={fire} />
          </>
        )}

        {kind === 'mixed' && (
          <>
            <MenuGroup label="选区">
              <MenuItem icon="✕" label="删除选区" shortcut="Del" danger onClick={() => fire('delete-selection')} />
              <MenuItem icon="○" label="取消选择" shortcut="Esc" onClick={() => fire('clear-selection')} />
              <MenuItem icon="⟷" label="选中相关连线" onClick={() => fire('select-linked-edges')} />
            </MenuGroup>
            {hasNodeSelection && (
              <>
                <MenuSep />
                <ClipboardGroup hasNodeSelection={hasNodeSelection} canPaste={canPaste} fire={fire} />
                <ZOrderGroup hasNodeSelection={hasNodeSelection} fire={fire} />
                <AlignGroup canAlign={canAlign} canDistribute={canDistribute} fire={fire} />
                <LayoutGroup scope="selection" fire={fire} />
              </>
            )}
            {hasEdgeSelection && (
              <>
                <MenuSep />
                <EdgeStyleGroup
                  edgeLineStyle={edgeLineStyle}
                  edgeLineStyleMixed={edgeLineStyleMixed}
                  onStyle={(id) => fire('edge-style', id)}
                />
                <EdgeAnimateGroup edgeAnimated={edgeAnimated} edgeAnimateMixed={edgeAnimateMixed} fire={fire} />
              </>
            )}
            <MenuSep />
            <ViewGroup fire={fire} />
          </>
        )}

        {kind === 'pane-selection' && (
          <>
            <MenuGroup label="选区">
              <MenuItem icon="✕" label="删除选区" shortcut="Del" danger onClick={() => fire('delete-selection')} />
              <MenuItem icon="○" label="取消选择" shortcut="Esc" onClick={() => fire('clear-selection')} />
            </MenuGroup>
            {hasNodeSelection && (
              <>
                <MenuSep />
                <ClipboardGroup hasNodeSelection={hasNodeSelection} canPaste={canPaste} fire={fire} />
                <ZOrderGroup hasNodeSelection={hasNodeSelection} fire={fire} />
                <AlignGroup canAlign={canAlign} canDistribute={canDistribute} fire={fire} />
                <LayoutGroup scope="selection" fire={fire} />
              </>
            )}
            {hasEdgeSelection && (
              <>
                <MenuSep />
                <EdgeStyleGroup
                  edgeLineStyle={edgeLineStyle}
                  edgeLineStyleMixed={edgeLineStyleMixed}
                  onStyle={(id) => fire('edge-style', id)}
                />
                <EdgeAnimateGroup edgeAnimated={edgeAnimated} edgeAnimateMixed={edgeAnimateMixed} fire={fire} />
              </>
            )}
            <MenuSep />
            <ViewGroup fire={fire} />
          </>
        )}

        {kind === 'pane' && (
          <>
            <MenuGroup label="插入">
              <MenuItem icon="＋" label="快速插入组件…" shortcut="双击画布" onClick={() => onQuickInsert?.()} />
            </MenuGroup>
            <MenuSep />
            <MenuGroup label="剪贴板">
              <MenuItem icon="📋" label="粘贴" shortcut="Ctrl+V" disabled={!canPaste} onClick={() => fire('paste')} />
            </MenuGroup>
            <MenuSep />
            <ViewGroup fire={fire} />
            <LayoutGroup scope="all" fire={fire} />
            <MenuSep />
            <SelectionUtilityGroup
              hasNodeSelection={hasNodeSelection}
              hasEdgeSelection={hasEdgeSelection}
              fire={fire}
            />
            <MenuSep />
            <MenuGroup label="帮助">
              <MenuItem icon="?" label="快捷键一览" onClick={() => fire('show-shortcuts')} />
            </MenuGroup>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
