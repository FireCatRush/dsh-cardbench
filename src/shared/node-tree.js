/** Board tiles can project the root without loading, sorting or traversing its descendants. */
export function cardRoot(card, thread = null) {
  return { id: card.id, cardId: card.id, kind: 'root', title: card.title, card, thread,
    parent: null, children: [], depth: 0 }
}

/** A card provides the root's identity and content; its optional thread only binds a discussion. */
export function buildNodeTree(card, threads) {
  const root = cardRoot(card)
  const nodes = new Map([[root.id, root]])
  const bySession = new Map()
  for (const thread of threads) {
    if (thread.cardId !== card.id) continue
    let node
    if (thread.id === root.id) {
      node = root
      root.thread = thread
      if (thread.kind !== 'root' || thread.parentThreadId !== undefined) root.parentIssue = 'invalidRoot'
    } else {
      node = { id: thread.id, cardId: card.id, kind: thread.kind, title: thread.title, card: null,
        thread, parent: null, children: [], depth: 0 }
      nodes.set(node.id, node)
    }
    if (thread.sessionId) {
      // A legacy parentSessionId can identify a parent only when the binding is unique.
      bySession.set(thread.sessionId, bySession.has(thread.sessionId) ? null : node)
    }
  }
  for (const node of nodes.values()) {
    if (node === root) continue
    const { parentThreadId, parentSessionId } = node.thread
    const explicit = nodes.get(parentThreadId)
    const legacy = bySession.get(parentSessionId)
    if (parentThreadId !== undefined && !explicit) node.parentIssue = 'missing'
    else if (!explicit && legacy === null) node.parentIssue = 'ambiguousSession'
    node.parent = explicit || legacy || root
  }

  // Break a cycle at its smallest stable ID, independent of record enumeration order.
  // Keep the issue on that node so writes can reject the broken path while reads stay navigable.
  const resolved = new Set([root])
  for (const node of nodes.values()) {
    if (resolved.has(node)) continue
    const visiting = new Set()
    let cursor = node
    while (!resolved.has(cursor)) {
      if (visiting.has(cursor)) {
        let first = cursor
        for (let member = cursor.parent; member !== cursor; member = member.parent) {
          if (member.id < first.id) first = member
        }
        first.parent = root
        first.parentIssue = 'cycle'
        break
      }
      visiting.add(cursor)
      cursor = cursor.parent
    }
    for (const visited of visiting) resolved.add(visited)
  }
  for (const node of nodes.values()) node.parent?.children.push(node)
  for (const node of nodes.values()) {
    node.children.sort((a, b) => (a.thread.createdAt || '').localeCompare(b.thread.createdAt || '') || a.id.localeCompare(b.id))
  }
  for (const node of walkSubtree(root)) if (node.parent) node.depth = node.parent.depth + 1
  return { root, nodes }
}

/** Ordered from the card down to the selected node. Titles can change without changing a path. */
export function nodePath(node) {
  const path = []
  for (let ancestor = node; ancestor; ancestor = ancestor.parent) path.push(ancestor)
  return path.reverse()
}

/** Preorder includes the starting node and preserves sibling order without recursive calls. */
export function* walkSubtree(node, collapsed) {
  const stack = [node]
  while (stack.length) {
    const current = stack.pop()
    yield current
    if (!collapsed?.has(current.id)) {
      for (let i = current.children.length - 1; i >= 0; i--) stack.push(current.children[i])
    }
  }
}
