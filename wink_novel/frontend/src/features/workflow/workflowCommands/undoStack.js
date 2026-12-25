/** 命令级 Undo/Redo 栈 — 存储画布 nodes/edges 快照 */

function cloneSnapshot(snapshot) {
  return {
    nodes: JSON.parse(JSON.stringify(snapshot.nodes || [])),
    edges: JSON.parse(JSON.stringify(snapshot.edges || [])),
  }
}

export function createUndoStack(maxSize = 60) {
  let past = []
  let future = []

  return {
    push(snapshot) {
      past.push(cloneSnapshot(snapshot))
      if (past.length > maxSize) past.shift()
      future = []
    },
    undo(current) {
      if (!past.length) return null
      future.push(cloneSnapshot(current))
      return past.pop()
    },
    redo(current) {
      if (!future.length) return null
      past.push(cloneSnapshot(current))
      return future.pop()
    },
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    clear() {
      past = []
      future = []
    },
  }
}

export function captureFlowSnapshot(nodes, edges) {
  return cloneSnapshot({ nodes, edges })
}
