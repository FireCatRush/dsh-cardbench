import { MAX_MESSAGE, MAX_THREAD_TITLE } from '../../shared/protocol.js'
import { pendingThreadAction } from '../../shared/thread-status.js'
import { newRequestId } from '../request-id.js'
import { forkBlockReason } from '../format.js'
import { createDiscussionRecovery } from './discussion-recovery.js'
import { createThreadRecovery } from './thread-recovery.js'
import { createTurnHistoryView } from './turn-history.js'

/** Normalize older forks, orphaned records and cycles into one navigable tree. */
export function buildIdeaTree(card, threads) {
  const root = { id: card.id, title: card.title, parent: null, children: [], thread: null }
  const nodes = new Map([[root.id, root]])
  const sessions = new Map()
  for (const thread of threads) {
    if (thread.cardId !== card.id) continue
    if (thread.id === root.id) {
      root.thread = thread
    } else {
      nodes.set(thread.id, { id: thread.id, title: thread.title, parent: null, children: [], thread })
    }
    if (thread.sessionId) sessions.set(thread.sessionId, thread.id)
  }
  for (const node of nodes.values()) {
    if (node === root) continue
    const parent = nodes.get(node.thread.parentThreadId) || nodes.get(sessions.get(node.thread.parentSessionId))
    node.parent = parent && parent !== node ? parent : root
  }
  // Break one edge per cycle before deriving children or breadcrumb paths.
  const resolved = new Set([root])
  for (const node of nodes.values()) {
    const path = new Set()
    let cursor = node
    while (!resolved.has(cursor)) {
      if (path.has(cursor)) {
        cursor.parent = root
        break
      }
      path.add(cursor)
      cursor = cursor.parent
    }
    for (const visited of path) resolved.add(visited)
  }
  for (const node of nodes.values()) node.parent?.children.push(node)
  for (const node of nodes.values()) {
    node.children.sort((a, b) => a.thread.createdAt.localeCompare(b.thread.createdAt) || a.id.localeCompare(b.id))
  }
  return { root, nodes }
}

function visibleNodes(root, collapsed) {
  const rows = []
  const stack = [{ node: root, level: 1 }]
  while (stack.length) {
    const row = stack.pop()
    rows.push(row)
    if (!collapsed.has(row.node.id)) {
      for (let index = row.node.children.length - 1; index >= 0; index--) {
        stack.push({ node: row.node.children[index], level: row.level + 1 })
      }
    }
  }
  return rows
}

function selectionKey(cardId) { return 'dsh-cardbench.tree.selection.v1.' + cardId }

export function createIdeaTreeView({ React, tr, controller, CardBody }) {
  const Recovery = createDiscussionRecovery({ React, tr, controller })
  const ThreadRecovery = createThreadRecovery({ React, tr })
  const h = React.createElement
  const { useState, useMemo, useRef } = React
  const TurnHistory = createTurnHistoryView({ React, tr, controller })

  // The draft belongs to this form. Typing needn't reconcile the tree's navigation rows.
  function NodeForm({ chat, sourceTitle, sourceBlocked, busy, onSave, onCancel }) {
    const [text, setText] = useState('')
    function submit(event) {
      event.preventDefault()
      const value = text.trim()
      if (value && !busy && !sourceBlocked) void onSave(value)
    }
    return h('form', { className: 'cb-tree-form', onSubmit: submit },
      chat && h('p', { className: 'cb-tree-context', role: 'status' }, sourceBlocked ? tr(sourceBlocked) : sourceTitle
        ? tr('treeChatFrom').replace('{title}', () => sourceTitle) : tr('treeChatNew')),
      h('label', null, tr(chat ? 'treeFirstMessage' : 'treeChildTitle'),
        h(chat ? 'textarea' : 'input', { autoFocus: true, value: text, disabled: busy,
          maxLength: chat ? MAX_MESSAGE : MAX_THREAD_TITLE,
          onChange: event => setText(event.target.value), onKeyDown: event => {
            if (event.nativeEvent?.isComposing) return
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              onCancel()
            } else if (chat && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              submit(event)
            }
          } })),
      h('div', { className: 'cb-tree-actions' },
        h('button', { type: 'submit', className: 'cb-btn cb-btn-primary', disabled: busy || Boolean(sourceBlocked) || !text.trim() },
          tr(chat ? 'treeSend' : 'treeSaveChild')),
        h('button', { type: 'button', className: 'cb-btn', disabled: busy, onClick: onCancel }, tr('cancel'))))
  }

  function Tree({ card, threads, initialTarget, onTargetRead }) {
    const { drawerError, archivedSessionIds, busy: writing } = controller.useStore()
    const { root, nodes } = useMemo(() => buildIdeaTree(card, threads), [card, threads])
    const [selectedId, setSelected] = useState(() => {
      if (initialTarget && nodes.has(initialTarget.nodeId)) return initialTarget.nodeId
      try { return window.sessionStorage.getItem(selectionKey(card.id)) || card.id } catch { return card.id }
    })
    const [collapsed, setCollapsed] = useState(() => new Set())
    const [form, setForm] = useState(initialTarget?.addChild ? 'child' : null)
    const [error, setError] = useState('')
    const [operation, setOperation] = useState(null)
    const busy = operation !== null
    const lock = useRef(false)
    const attempt = useRef(null)
    const navigation = useRef(null)
    const keyboardTarget = useRef(null)
    const formTrigger = useRef(null)
    const mounted = useRef(false)
    React.useEffect(() => {
      mounted.current = true
      if (initialTarget) {
        try { window.sessionStorage.setItem(selectionKey(card.id), selectedId) } catch { /* Optional navigation memory. */ }
        onTargetRead?.()
      }
      return () => { mounted.current = false }
    }, [])
    const selected = nodes.get(selectedId) || root
    const currentNodeId = useRef(selected.id)
    currentNodeId.current = selected.id
    const trail = []
    for (let cursor = selected; cursor; cursor = cursor.parent) trail.push(cursor)
    trail.reverse()
    const rows = useMemo(() => visibleNodes(root, collapsed), [root, collapsed])
    React.useEffect(() => {
      if (keyboardTarget.current !== selected.id) return
      const item = navigation.current?.querySelector('[data-node-id="' + CSS.escape(selected.id) + '"]')
      if (item) {
        keyboardTarget.current = null
        item.focus()
      }
    }, [selected, rows])
    const cardLocked = card.status !== 'active' || Boolean(card.pendingAction)
    const archived = Boolean(selected.thread?.archivedAt)
    const pending = pendingThreadAction(selected.thread)
    const readOnly = cardLocked || archived || Boolean(pending)
    const hasSession = Boolean(selected.thread?.sessionId)
    const sessionArchived = archivedSessionIds?.has(selected.thread?.sessionId)
    const inputIsChat = form === 'chat'
    let source = inputIsChat ? selected.parent : null
    while (source && !source.thread?.sessionId) source = source.parent

    function clearError() {
      setError('')
      if (controller.getSnapshot().drawerError) controller.set({ drawerError: null })
    }

    function select(node, focus = false) {
      if (lock.current) return
      keyboardTarget.current = focus ? node.id : null
      setSelected(node.id)
      try { window.sessionStorage.setItem(selectionKey(card.id), node.id) } catch { /* In-memory selection still works. */ }
      setCollapsed(previous => {
        if (previous.size === 0) return previous
        const next = new Set(previous)
        for (let cursor = node.parent; cursor; cursor = cursor.parent) next.delete(cursor.id)
        return next.size === previous.size ? previous : next
      })
      setForm(null)
      attempt.current = null
      clearError()
    }

    function toggle(node) {
      if (lock.current) return
      if (!collapsed.has(node.id) && selected !== node && trail.includes(node)) select(node)
      setCollapsed(previous => {
        const next = new Set(previous)
        if (next.has(node.id)) next.delete(node.id)
        else next.add(node.id)
        return next
      })
    }

    function onTreeKey(event, index) {
      const { node } = rows[index]
      let target
      switch (event.key) {
        case 'ArrowUp': target = rows[Math.max(0, index - 1)].node; break
        case 'ArrowDown': target = rows[Math.min(rows.length - 1, index + 1)].node; break
        case 'Home': target = root; break
        case 'End': target = rows[rows.length - 1].node; break
        case 'ArrowLeft':
          if (node.children.length && !collapsed.has(node.id)) toggle(node)
          else target = node.parent
          break
        case 'ArrowRight':
          if (node.children.length && collapsed.has(node.id)) toggle(node)
          else target = node.children[0]
          break
        default: return
      }
      event.preventDefault()
      event.stopPropagation()
      if (target && target !== selected) select(target, true)
    }

    function editForm(next, trigger) {
      if (form === next || lock.current) return
      if (trigger) formTrigger.current = trigger
      else formTrigger.current?.focus()
      setForm(next)
      attempt.current = null
      clearError()
    }

    async function run(action, name = 'edit') {
      if (lock.current) return
      lock.current = true
      setOperation(name)
      clearError()
      try { return await action() }
      catch (failure) { if (mounted.current) setError(failure?.message || tr('errGeneric')) }
      finally {
        lock.current = false
        if (mounted.current) setOperation(null)
      }
    }

    async function submit(value) {
      if (readOnly || lock.current) return
      if (form === 'child') {
        // Retain the ID across retries, including a response lost after commit.
        const created = await run(() => {
          if (attempt.current?.title !== value) {
            const id = newRequestId()
            attempt.current = { title: value, id }
          }
          return controller.createIdeaNode(card.id, selected.id, value, attempt.current.id)
        })
        if (created && mounted.current) select({ id: created.id, parent: selected }, true)
      } else if (form === 'chat' && !hasSession) {
        const sourceSession = source?.thread?.sessionId
        if (sourceSession && controller.isSessionArchived(sourceSession)) return
        await run(() => controller.chatWithNode(card.id, selected.id, value,
          () => mounted.current && currentNodeId.current === selected.id))
      }
    }

    function renderRow({ node, level }, index) {
      const active = node === selected
      const branch = node.children.length > 0
      const expanded = branch && !collapsed.has(node.id)
      const action = pendingThreadAction(node.thread)
      const archiveLabel = action ? tr(action === 'archive' ? 'nodeArchivePending' : 'nodeRestorePending') : node.thread?.archivedAt ? tr('treeArchived') :
        archivedSessionIds?.has(node.thread?.sessionId) ? tr('nativeSessionArchived') : undefined
      return h('div', { key: node.id, role: 'none', className: 'cb-tree-row', 'data-selected': active || undefined,
        style: { '--cb-tree-indent': Math.min(level - 1, 8) } },
        branch
          ? h('button', { type: 'button', className: 'cb-tree-toggle', tabIndex: -1, disabled: busy,
            onClick: () => toggle(node), 'aria-label': tr(expanded ? 'treeCollapse' : 'treeExpand').replace('{title}', node.title) },
            h('span', { className: 'cb-tree-chevron', 'data-expanded': expanded || undefined, 'aria-hidden': true }))
          : h('span', { className: 'cb-tree-leaf', 'aria-hidden': true }),
        h('button', { type: 'button', role: 'treeitem', className: 'cb-tree-select', 'data-node-id': node.id,
          'aria-label': node.title, 'aria-description': archiveLabel, title: node.title, 'aria-level': level, 'aria-expanded': branch ? expanded : undefined,
          'aria-selected': active, tabIndex: active ? 0 : -1,
          onClick: () => { if (!active) select(node) }, onKeyDown: event => onTreeKey(event, index) },
          h('span', { className: 'cb-tree-row-title' }, node.title),
          archiveLabel ? h('span', { className: 'cb-tree-tag' }, archiveLabel) :
            node.thread?.sessionId ? h('span', { className: 'cb-tree-session-icon', title: tr('treeHasChat'), 'aria-hidden': true }) : null))
    }

    const showForm = !readOnly && (form === 'child' || (inputIsChat && !hasSession && !card.pendingDiscussion))
    const chatLabel = hasSession ? 'treeResumeChat' : 'treeStartChat'
    const sessionAction = sessionArchived ? 'restoreNativeSession' : chatLabel
    return h('div', { className: 'cb-idea-tree' },
      h('section', { className: 'cb-tree-map' },
        h('h2', { className: 'cb-tree-heading' }, tr('treeNodes')),
        h('div', { className: 'cb-tree-rows', role: 'tree', 'aria-label': tr('treeView'), ref: navigation }, rows.map(renderRow))),
      h('section', { className: 'cb-tree-detail', 'aria-label': selected.title },
        h('nav', { className: 'cb-tree-path', 'aria-label': tr('treePath') },
          trail.map((node, index) => h(React.Fragment, { key: node.id },
            index > 0 && h('span', { 'aria-hidden': true }, '›'),
            node === selected ? h('span', { 'aria-current': 'page' }, node.title) :
              h('button', { type: 'button', disabled: busy, onClick: () => select(node) }, node.title)))),
        h('div', { className: 'cb-tree-meta' },
          tr(selected === root ? 'treeRoot' : selected.thread?.kind === 'discussion' ? 'treeDiscussion' : 'treeChild'),
          !pending && (archived || card.status === 'archived' || sessionArchived) && h('span', { className: 'cb-tree-tag', role: 'status' },
            tr(archived || card.status === 'archived' ? 'treeArchived' : 'nativeSessionArchived')),
          card.pendingAction ? h('span', null, tr('syncPending')) : null),
        h('h2', { className: 'cb-tree-node-title' }, selected.title),
        card.pendingDiscussion && h(Recovery, { key: card.pendingDiscussion.operationId, card }),
        selected === root && (card.body || card.blocks?.length) ? h('div', { className: 'cb-tree-content' }, h(CardBody, { body: card.body, blocks: card.blocks })) : null,
        !cardLocked && pending && h(ThreadRecovery, { action: pending, busy: busy || writing,
          onArchive: () => run(() => controller.archiveThread(selected.thread)),
          onRestore: () => run(() => controller.restoreThread(selected.thread)) }),
        h('div', { className: 'cb-tree-actions' },
          !readOnly && h('button', { type: 'button', className: 'cb-btn cb-btn-primary', disabled: busy || Boolean(card.pendingDiscussion && !hasSession),
            'aria-busy': operation === 'restore' || undefined, onClick: event => {
            if (sessionArchived) void run(() => controller.restoreNativeSession(selected.thread), 'restore')
            else if (hasSession) { clearError(); controller.openSession(selected.thread.sessionId) }
            else editForm('chat', event.currentTarget)
          } }, tr(operation === 'restore' ? 'restoringNativeSession' : sessionAction)),
          !readOnly && h('button', { type: 'button', className: 'cb-btn', disabled: busy, onClick: event => editForm('child', event.currentTarget) }, tr('treeAddChild')),
          !cardLocked && !pending && selected.thread && h('button', { type: 'button', className: 'cb-link', disabled: busy,
            onClick: () => run(() => archived ? controller.restoreThread(selected.thread) : controller.archiveThread(selected.thread)) },
            tr(archived ? 'treeRestoreNode' : hasSession ? 'archiveNodeSession' : 'treeArchiveNode'))),
        showForm && h(NodeForm, { key: selected.id + ':' + form, chat: inputIsChat, sourceTitle: source?.title,
          sourceBlocked: forkBlockReason(source?.thread, archivedSessionIds?.has(source?.thread?.sessionId)),
          busy, onSave: submit, onCancel: () => editForm(null) }),
        (error || drawerError) && h('p', { className: 'cb-drawer-error', role: 'alert' }, error || drawerError),
        h(TurnHistory, {
          key: selected.id + ':' + (selected.thread?.sessionId ?? ''),
          cardId: card.id, nodeId: selected.id, hasSession,
        })))
  }

  return function IdeaTree(props) {
    return h(Tree, { ...props, key: props.card.id })
  }
}
