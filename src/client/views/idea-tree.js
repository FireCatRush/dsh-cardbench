import { MAX_MESSAGE, MAX_THREAD_TITLE } from '../../shared/protocol.js'
import { pendingThreadAction } from '../../shared/thread-status.js'
import { buildNodeTree, nodePath, walkSubtree } from '../../shared/node-tree.js'
import { newRequestId } from '../request-id.js'
import { forkBlockReason } from '../format.js'
import { createThreadRecovery } from './thread-recovery.js'
import { createTurnHistoryView } from './turn-history.js'

export { buildNodeTree as buildIdeaTree }

function selectionKey(cardId) { return 'dsh-cardbench.tree.selection.v1.' + cardId }

export function createIdeaTreeView({ React, tr, controller }) {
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
            if (chat && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              submit(event)
            }
          } })),
      h('div', { className: 'cb-tree-actions' },
        h('button', { type: 'submit', className: 'cb-btn cb-btn-primary', disabled: busy || Boolean(sourceBlocked) || !text.trim() },
          tr(chat ? 'treeSend' : 'treeSaveChild')),
        h('button', { type: 'button', className: 'cb-btn', disabled: busy, onClick: onCancel }, tr('cancel'))))
  }

  function Tree({ card, threads, initialTarget, onTargetRead, selectedNode, active = true }) {
    const archivedSessionIds = controller.useStore(s => s.archivedSessionIds)
    controller.useStore(() => controller.cardOperation(card.id))
    controller.useStore(s => s.deletions?.some(plan => plan.cardId === card.id))
    const { root, nodes } = controller.getBoardTree(card, threads)
    const targetNode = initialTarget && nodes.get(initialTarget.nodeId)
    const [selectedId, setSelected] = useState(() => {
      if (initialTarget) return targetNode?.id ?? card.id
      try { return window.sessionStorage.getItem(selectionKey(card.id)) || card.id } catch { return card.id }
    })
    const [collapsed, setCollapsed] = useState(() => new Set())
    const [form, setForm] = useState(targetNode && initialTarget.addChild ? 'child' : null)
    const [error, setError] = useState(() => initialTarget && !targetNode ? tr('deleteTargetGone') : '')
    const [operation, setOperation] = useState(null)
    const busy = operation !== null || !controller.mayWriteCard(card.id, 'createNode')
    const lock = useRef(false)
    const attempt = useRef(null)
    const navigation = useRef(null)
    const keyboardTarget = useRef(initialTarget && !form ? selectedId : null)
    const formTrigger = useRef(null)
    const mounted = useRef(false)
    const visible = useRef(active)
    visible.current = active
    React.useEffect(() => {
      mounted.current = true
      if (initialTarget) {
        try { window.sessionStorage.setItem(selectionKey(card.id), selectedId) } catch { /* Optional navigation memory. */ }
        onTargetRead?.()
      }
      return () => { mounted.current = false }
    }, [])
    const selected = nodes.get(selectedId) || root
    React.useLayoutEffect(() => {
      if (selectedNode) selectedNode.current = selected.id
    }, [selected.id, selectedNode])
    const currentNodeId = useRef(selected.id)
    currentNodeId.current = selected.id
    const trail = nodePath(selected)
    const rows = useMemo(() => [...walkSubtree(root, collapsed)], [root, collapsed])
    React.useEffect(() => {
      if (!active || keyboardTarget.current !== selected.id) return
      const item = navigation.current?.querySelector('[data-node-id="' + CSS.escape(selected.id) + '"]')
      if (item) {
        keyboardTarget.current = null
        item.focus()
      }
    }, [active, selected, rows])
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
      if (visible.current && controller.getSnapshot().drawerError) controller.set({ drawerError: null })
    }

    function select(node, focus = false) {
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
      if (!collapsed.has(node.id) && selected !== node && trail.includes(node)) select(node)
      setCollapsed(previous => {
        const next = new Set(previous)
        if (next.has(node.id)) next.delete(node.id)
        else next.add(node.id)
        return next
      })
    }

    function onTreeKey(event, index) {
      const node = rows[index]
      let target
      switch (event.key) {
        case 'ArrowUp': target = rows[Math.max(0, index - 1)]; break
        case 'ArrowDown': target = rows[Math.min(rows.length - 1, index + 1)]; break
        case 'Home': target = root; break
        case 'End': target = rows[rows.length - 1]; break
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
      if (form === next || (next && busy)) return
      if (trigger) formTrigger.current = trigger
      else {
        const opener = formTrigger.current ?? navigation.current?.querySelector('[aria-selected="true"]')
        opener?.focus()
      }
      setForm(next)
      attempt.current = null
      clearError()
    }

    function handleOutlineKey(event) {
      if (event.nativeEvent?.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === 'Escape' && showForm) {
        event.preventDefault()
        event.stopPropagation()
        if (!busy) editForm(null)
      } else if (event.key.toLowerCase() === 'n' || event.key === '/') {
        // Keep the board's composer/search shortcuts outside the outline.
        event.stopPropagation()
      }
    }

    async function run(action, name = 'edit') {
      if (lock.current || controller.isCardBusy(card.id)) return
      lock.current = true
      setOperation({ name, nodeId: selected.id })
      clearError()
      try { return await action() }
      catch (failure) { if (mounted.current && currentNodeId.current === selected.id) setError(failure?.message || tr('errGeneric')) }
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
        if (created && mounted.current && currentNodeId.current === selected.id) select({ id: created.id, parent: selected }, visible.current)
      } else if (form === 'chat' && !hasSession) {
        const sourceSession = source?.thread?.sessionId
        if (sourceSession && controller.isSessionArchived(sourceSession)) return
        await run(() => controller.chatWithNode(card.id, selected.id, value,
          () => mounted.current && visible.current && currentNodeId.current === selected.id))
      }
    }

    function renderRow(node, index) {
      const active = node === selected
      const branch = node.children.length > 0
      const expanded = branch && !collapsed.has(node.id)
      const action = pendingThreadAction(node.thread)
      const archiveLabel = action ? tr(action === 'archive' ? 'nodeArchivePending' : 'nodeRestorePending') : node.thread?.archivedAt ? tr('treeArchived') :
        archivedSessionIds?.has(node.thread?.sessionId) ? tr('nativeSessionArchived') : undefined
      return h('div', { key: node.id, role: 'none', className: 'cb-tree-row', 'data-selected': active || undefined,
        style: { '--cb-tree-indent': Math.min(node.depth, 8) } },
        branch
          ? h('button', { type: 'button', className: 'cb-tree-toggle', tabIndex: -1,
            onClick: () => toggle(node), 'aria-label': tr(expanded ? 'treeCollapse' : 'treeExpand').replace('{title}', () => node.title) },
            h('span', { className: 'cb-tree-chevron', 'data-expanded': expanded || undefined, 'aria-hidden': true }))
          : h('span', { className: 'cb-tree-leaf', 'aria-hidden': true }),
        h('button', { type: 'button', role: 'treeitem', className: 'cb-tree-select', 'data-node-id': node.id,
          'aria-label': node.title, 'aria-description': archiveLabel, title: node.title, 'aria-level': node.depth + 1, 'aria-expanded': branch ? expanded : undefined,
          'aria-selected': active, tabIndex: active ? 0 : -1,
          onClick: () => { if (!active) select(node) }, onKeyDown: event => onTreeKey(event, index) },
          h('span', { className: 'cb-tree-row-title' }, node.title),
          archiveLabel ? h('span', { className: 'cb-tree-tag' }, archiveLabel) :
            node.thread?.sessionId ? h('span', { className: 'cb-tree-session-icon', title: tr('treeHasChat'), 'aria-hidden': true }) : null))
    }

    const showForm = !readOnly && (form === 'child' || (inputIsChat && !hasSession && !card.pendingDiscussion))
    const chatLabel = hasSession ? 'treeResumeChat' : 'treeStartChat'
    const sessionAction = sessionArchived ? 'restoreNativeSession' : chatLabel
    const opening = hasSession && !sessionArchived && !archived && !pending && card.status === 'active'
    const restoring = operation?.name === 'restore' && operation.nodeId === selected.id
    const nodeBusy = verb => operation !== null || !controller.mayWriteCard(card.id, verb, undefined, selected.id)
    return h('div', { className: 'cb-idea-tree', onKeyDown: handleOutlineKey },
      h('section', { className: 'cb-tree-map' },
        h('h3', { className: 'cb-tree-heading' }, tr('treeNodes')),
        h('div', { className: 'cb-tree-rows', role: 'tree', 'aria-label': tr('treeView'), ref: navigation }, rows.map(renderRow))),
      h('section', { className: 'cb-tree-detail', 'aria-label': selected.title },
        h('nav', { className: 'cb-tree-path', 'aria-label': tr('treePath') },
          trail.map((node, index) => h(React.Fragment, { key: node.id },
            index > 0 && h('span', { 'aria-hidden': true }, '›'),
            node === selected ? h('span', { 'aria-current': 'page' }, node.title) :
              h('button', { type: 'button', onClick: () => select(node) }, node.title)))),
        h('div', { className: 'cb-tree-meta' },
          tr(selected.kind === 'root' ? 'treeRoot' : selected.kind === 'discussion' ? 'treeDiscussion' : 'treeChild'),
          !pending && (archived || card.status === 'archived' || sessionArchived) && h('span', { className: 'cb-tree-tag', role: 'status' },
            tr(archived || card.status === 'archived' ? 'treeArchived' : 'nativeSessionArchived'))),
        h('h3', { className: 'cb-tree-node-title' }, selected.title),
        !cardLocked && pending && h(ThreadRecovery, { action: pending, busy: nodeBusy('archiveThread'),
          onArchive: () => run(() => controller.archiveThread(selected.thread)),
          onRestore: () => run(() => controller.restoreThread(selected.thread)) }),
        h('div', { className: 'cb-tree-actions' },
          (!readOnly || opening) && h('button', { type: 'button', className: 'cb-btn cb-btn-primary',
            disabled: !opening && (sessionArchived ? nodeBusy('restoreNativeSession') : busy || Boolean(card.pendingDiscussion)),
            'aria-busy': restoring || undefined, onClick: event => {
            if (sessionArchived) void run(() => controller.restoreNativeSession(selected.thread), 'restore')
            else if (hasSession) { clearError(); controller.openSession(selected.thread.sessionId) }
            else editForm('chat', event.currentTarget)
          } }, tr(restoring ? 'restoringNativeSession' : sessionAction)),
          !readOnly && h('button', { type: 'button', className: 'cb-btn', disabled: busy, onClick: event => editForm('child', event.currentTarget) }, tr('treeAddChild')),
          !cardLocked && !pending && selected.thread && h('button', { type: 'button', className: 'cb-link',
            disabled: nodeBusy(archived ? 'restoreThread' : 'archiveThread'),
            onClick: () => run(() => archived ? controller.restoreThread(selected.thread) : controller.archiveThread(selected.thread)) },
            tr(archived ? 'treeRestoreNode' : hasSession ? 'archiveNodeSession' : 'treeArchiveNode')),
          selected !== root && h('button', { type: 'button', className: 'cb-link cb-delete-trigger', disabled: !controller.mayWriteCard(card.id, 'deleteNode') || Boolean(pending),
            'aria-haspopup': 'dialog', onClick: () => controller.set({ deleteTarget: { cardId: card.id,
              nodeId: selected.id, title: selected.title, parentId: selected.parent?.id,
              path: trail.map(node => node.title).join(' › ') } }) }, tr('permanentDelete'))),
        showForm && h(NodeForm, { key: selected.id + ':' + form, chat: inputIsChat, sourceTitle: source?.title,
          sourceBlocked: forkBlockReason(source?.thread, archivedSessionIds?.has(source?.thread?.sessionId)),
          busy, onSave: submit, onCancel: () => editForm(null) }),
        error && h('p', { className: 'cb-drawer-error', role: 'alert' }, error),
        active && h(TurnHistory, {
          key: selected.id + ':' + (selected.thread?.sessionId ?? ''),
          cardId: card.id, nodeId: selected.id, hasSession,
        })))
  }

  return React.memo(function IdeaTree(props) {
    return h('div', { className: 'cb-outline' }, h(Tree, { ...props, key: props.card.id }))
  })
}
