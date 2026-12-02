/** Older builds could stop after recording native ownership but before archiving the node. */
export function pendingThreadAction(thread) {
  return thread?.pendingAction ?? (!thread?.archivedAt && thread?.nativeArchivedAt ? 'archive' : null)
}
