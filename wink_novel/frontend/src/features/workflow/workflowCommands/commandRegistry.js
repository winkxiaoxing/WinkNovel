/** 画布命令注册表 — 供 Runtime 与 MCP listTools 共用 */

export const CANVAS_COMMANDS = {
  copy: { category: 'clipboard', mutates: false, label: '复制选中节点' },
  paste: { category: 'clipboard', mutates: true, label: '粘贴节点' },
  duplicate: { category: 'clipboard', mutates: true, label: '原位复制节点' },
  'delete-selection': { category: 'graph.edit', mutates: true, label: '删除选区' },
  'clear-selection': { category: 'selection', mutates: false, label: '取消选择' },
  'edge-style': { category: 'edge.style', mutates: true, label: '设置连线样式', payload: 'lineStyle' },
  'edge-animate': { category: 'edge.style', mutates: true, label: '设置连线动画', payload: 'boolean' },
  'edge-color': { category: 'edge.style', mutates: true, label: '设置连线颜色', payload: 'strokeColor' },
  'bring-front': { category: 'graph.layout', mutates: true, label: '置于顶层' },
  'send-back': { category: 'graph.layout', mutates: true, label: '置于底层' },
  align: { category: 'graph.layout', mutates: true, label: '对齐节点', payload: 'alignMode' },
  distribute: { category: 'graph.layout', mutates: true, label: '分布节点', payload: 'distributeMode' },
  'arrange-compact': { category: 'graph.layout', mutates: true, label: '紧凑排列' },
  'auto-layout': { category: 'graph.layout', mutates: true, label: '全部自动布局', payload: 'layoutPreset' },
  'auto-layout-selection': { category: 'graph.layout', mutates: true, label: '选区自动布局', payload: 'layoutPreset' },
  'fit-view': { category: 'view', mutates: false, label: '适应画布' },
  'focus-selection': { category: 'view', mutates: false, label: '聚焦选区' },
  'focus-node': { category: 'view', mutates: false, label: '聚焦节点' },
  'zoom-in': { category: 'view', mutates: false, label: '放大' },
  'zoom-out': { category: 'view', mutates: false, label: '缩小' },
  'zoom-reset': { category: 'view', mutates: false, label: '重置缩放' },
  'select-connected': { category: 'selection', mutates: false, label: '选中相连节点', payload: 'direction' },
  'select-linked-edges': { category: 'selection', mutates: false, label: '选中相关连线' },
  'select-all': { category: 'selection', mutates: false, label: '全选节点' },
  'select-all-edges': { category: 'selection', mutates: false, label: '全选连线' },
  'select-edge-endpoint': { category: 'selection', mutates: false, label: '选中连线端点', payload: 'which' },
  'open-inspector': { category: 'query', mutates: false, label: '打开配置面板' },
  'show-shortcuts': { category: 'query', mutates: false, label: '显示快捷键' },
  undo: { category: 'history', mutates: true, label: '撤销' },
  redo: { category: 'history', mutates: true, label: '重做' },
  'patch-node-data': { category: 'node.config', mutates: true, label: '修改节点配置' },
  'patch-selected-edges': { category: 'edge.style', mutates: true, label: '批量修改连线' },
  connect: { category: 'graph.edit', mutates: true, label: '创建连线' },
  'add-node': { category: 'graph.edit', mutates: true, label: '添加节点' },
  'insert-subgraph': { category: 'graph.edit', mutates: true, label: '插入子图' },
  'move-nodes': { category: 'graph.layout', mutates: true, label: '移动节点' },
}

/** 生成 MCP 友好的 tool 列表（预留） */
export function listCanvasTools() {
  return Object.entries(CANVAS_COMMANDS).map(([id, meta]) => ({
    name: id.replace(/-/g, '_'),
    description: meta.label,
    inputSchema: {
      type: 'object',
      properties: meta.payload
        ? { payload: { type: meta.payload === 'boolean' ? 'boolean' : 'string' } }
        : {},
    },
  }))
}
