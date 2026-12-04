import { pendingThreadAction } from '../shared/thread-status.js'

export function isArchivedNode(node) {
  return Boolean(node.thread?.archivedAt) && !pendingThreadAction(node.thread)
}

/** Previews count immediate children; a hidden ancestor never changes a node's parent. */
export function activeChildren(node) {
  return node.children.filter(child => !isArchivedNode(child))
}
