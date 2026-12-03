import { watchBoard } from '../board-refresh.js'
import { ALL_GROUPS, cardGroupId } from '../../shared/groups.js'
import { createBoardIcon } from './board-icon.js'
import { createFreeCanvas } from './free-canvas.js'
import { createNetworkView } from './network.js'
import { createNodeDeletionView } from './node-deletion.js'

const outlineView = { mode: 'outline' }

export function createBoardViews({ React, controller, tr, format, notes, Drawer, IdeaTree, useArrangement, stylesheet, SplitResizer }) {
  const h = React.createElement
  const Icon = createBoardIcon(React)
  const FreeCanvas = createFreeCanvas({ React, tr, controller })
  const Network = createNetworkView({ React, controller, tr, format })
  const NodeDeletion = createNodeDeletionView({ React, controller, tr })
  const {
    changeView, getSnapshot, set, useStore, load,
    focusComposer, findCard, openCard, closeDrawer, elements,
  } = controller
  const { groupLabel, relTime } = format
  const { NoteCard, Composer, GroupPicker } = notes

  // The editor, composer and toast subscribe independently. Typing in any of
  // them should not invalidate the board's card collection.
  const boardFields = ['cards', 'threads', 'section', 'view', 'phase', 'error', 'boardStatus',
    'query', 'openCardId', 'treeCardId', 'operations', 'archiveOperations', 'archiveChecks', 'deletions', 'noteErrors', 'groups', 'groupFilter']
  let boardSnapshot
  function selectBoard(state) {
    if (!boardSnapshot || boardFields.some(key => state[key] !== boardSnapshot[key])) {
      boardSnapshot = Object.fromEntries(boardFields.map(key => [key, state[key]]))
    }
    return boardSnapshot
  }

  function SectionTabs({ section, onChange }) {
    const sections = ['board', 'tree']
    function onKeyDown(event) {
      let next
      if (event.key === 'Home') next = 'board'
      else if (event.key === 'End') next = 'tree'
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') next = section === 'board' ? 'tree' : 'board'
      else return
      event.preventDefault()
      event.currentTarget.querySelector('#cb-tab-' + next)?.focus()
      onChange(next)
    }
    return h('div', { className: 'cb-tabs', role: 'tablist', 'aria-label': tr('tabViews'), onKeyDown },
      sections.map((id) => h('button', {
        key: id, id: 'cb-tab-' + id, type: 'button', role: 'tab', className: 'cb-tab',
        'aria-selected': id === section, 'aria-controls': 'cb-tab-panel', tabIndex: id === section ? 0 : -1,
        onClick: () => onChange(id),
      }, h(Icon, { name: id }), tr(id === 'board' ? 'boardTab' : 'ideaTreeTab'))))
  }

  function EmptyState({ icon, message, action, onAction }) {
    return h('div', { className: 'cb-empty' },
      h('span', { className: 'cb-empty-mark' }, h(Icon, { name: icon, size: 32 })),
      h('p', null, message),
      action && h('button', { type: 'button', className: 'cb-btn', onClick: onAction }, action))
  }

  function Toast() {
    const s = useStore()
    const toast = s.toast
    if (!toast) return null
    return h('div', { className: 'cb-toast', role: 'status' },
      h('span', null, toast.message),
      toast.actionLabel
        ? h('button', {
          type: 'button',
          className: 'cb-toast-action',
          disabled: Boolean(toast.cardId && controller.isCardBusy(toast.cardId)),
          onClick: () => {
            const action = toast.action
            set({ toast: null })
            void action?.()
          },
        }, toast.actionLabel)
        : null)
  }

  function WhiteboardPage() {
    const s = useStore(selectBoard)
    const panelRef = React.useRef(null)
    const searchRef = React.useRef(null)
    const [nodeView, setNodeView] = React.useState(outlineView)
    React.useEffect(() => {
      if (s.section === 'board') setNodeView(outlineView)
    }, [s.section])
    const [, setMinute] = React.useState(() => Math.floor(Date.now() / 60000))

    React.useEffect(() => {
      // Keep relative timestamps fresh even on a 304. Use the existing visible
      // board poll so a hidden panel never needs a second timer.
      const stop = globalThis.document ? watchBoard(options => {
        setMinute(Math.floor(Date.now() / 60000))
        return load(options)
      }) : undefined
      if (!globalThis.document && getSnapshot().phase === 'idle') void load()
      return () => { stop?.(); controller.leavePage() }
    }, [])

    React.useEffect(() => {
      const panel = panelRef.current
      const doc = panel?.ownerDocument
      if (doc && doc.activeElement === doc.body) panel.focus({ preventScroll: true })
    }, [])

    function handlePanelKey(event) {
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
      if (s.section !== 'board') return
      const target = event.target
      if (!event.currentTarget.contains(target)) return
      const dialog = target.closest('dialog, [role="dialog"], [role="alertdialog"]')
      if (dialog && !dialog.classList.contains('cb-drawer')) return
      if (target.tagName === 'SELECT') return
      const typing = target.matches('input,textarea') || target.isContentEditable
      const drawerOpen = s.view !== 'split' && s.openCardId !== null
      if (event.key === 'Escape' && (drawerOpen || typing)) {
        if (drawerOpen) closeDrawer()
        else event.currentTarget.focus({ preventScroll: true })
      } else if (!typing && !drawerOpen && event.key.toLowerCase() === 'n' && s.boardStatus === 'active') {
        focusComposer()
      } else if (!typing && !drawerOpen && event.key === '/') {
        searchRef.current?.focus()
      } else return
      event.preventDefault()
      event.stopPropagation()
    }

    const inArchive = s.boardStatus === 'archived'
    const tree = s.section === 'tree'
    const graph = tree && !inArchive && nodeView.mode === 'network'
    const archiveLabel = inArchive ? tr(tree ? 'backToActiveCards' : 'backToBoard') : tr('archiveBox')
    const split = !tree && s.view === 'split'
    const canvas = !tree && s.view === 'canvas'
    const listed = React.useMemo(
      () => s.cards.filter(card => card.status === s.boardStatus), [s.cards, s.boardStatus])
    const query = s.query.trim().toLowerCase()
    const localeKey = tr('title')
    const searchText = React.useMemo(() => new WeakMap(), [localeKey, s.groups])
    const filtered = React.useMemo(() => tree || s.groupFilter === ALL_GROUPS ? listed :
      listed.filter(card => cardGroupId(card, s.groups) === s.groupFilter), [listed, tree, s.groups, s.groupFilter])
    const matches = React.useMemo(() => query ? filtered.filter(card => {
      if (!searchText.has(card)) {
        const fields = [card.title, card.body, groupLabel(cardGroupId(card, s.groups), s.groups)]
        for (const block of card.blocks ?? []) fields.push(block.type, block.source?.provider, block.source?.label, block.source?.externalId)
        searchText.set(card, fields.join('\n').toLowerCase())
      }
      return searchText.get(card).includes(query)
    }) : filtered, [filtered, query, searchText])
    const arrangement = useArrangement(listed, matches, tree ? 'tree' : s.view)
    const visible = arrangement.orderedCards
    const selected = visible.find((card) => card.id === s.openCardId) || visible[0]
    const selectedId = selected?.id ?? null
    const root = listed.find((card) => card.id === s.treeCardId) ?? listed[0]
    const networkRoot = root ?? s.cards.find(card => card.pendingAction)
    React.useEffect(() => {
      if (tree && root && root.id !== s.treeCardId) controller.openIdeaTree(root.id)
    }, [tree, root?.id, s.treeCardId])
    React.useEffect(() => {
      if (!split || selectedId === getSnapshot().openCardId) return
      if (selectedId === null) closeDrawer()
      else openCard(selectedId)
    }, [split, selectedId, s.openCardId])

    function openNetwork(cardId) {
      setNodeView({ mode: 'network', focusCardId: cardId })
      controller.openIdeaTree(cardId)
    }

    function renderNote(card) {
      const groupId = cardGroupId(card, s.groups)
      return h(NoteCard, {
        groupId, groupName: groupLabel(groupId, s.groups),
        key: card.id, card, compact: split, canvas, current: split && card.id === selectedId,
        threads: controller.getNodesFor(card.id), error: s.noteErrors[card.id],
        busy: controller.isCardBusy(card.id),
        // Keep the focused grip mounted while its keyboard move is being saved.
        canMove: controller.mayWriteCard(card.id, 'moveCard') || controller.cardOperation(card.id)?.verb === 'moveCard',
        timeLabel: relTime(card.updatedAt), localeKey,
      })
    }

    let body
    if (s.phase === 'error' && s.cards.length === 0) {
      body = null // The alert below already describes the failure and offers a retry.
    } else if ((s.phase === 'loading' || s.phase === 'idle') && s.cards.length === 0) {
      body = h('div', { className: 'cb-empty' }, tr('loading'))
    } else if (graph && networkRoot) {
      body = h(Network, { initialCardId: networkRoot.id, focusRoot: nodeView.focusCardId === networkRoot.id, onOpen(node, addChild) {
        const status = findCard(node.cardId)?.status
        if (status && status !== s.boardStatus) controller.changeBoardStatus(status)
        setNodeView({ mode: 'outline', target: { ...node, addChild } })
        controller.openIdeaTree(node.cardId)
      } })
    } else if (tree) {
      body = root
        ? h(IdeaTree, { key: root.id, card: root, threads: controller.getNodesFor(root.id),
          initialTarget: nodeView.target?.cardId === root.id ? nodeView.target : null, onTargetRead: () => setNodeView(outlineView) })
        : h(EmptyState, { icon: inArchive ? 'archive' : 'tree', message: tr(inArchive ? 'archiveEmpty' : 'treeEmpty') })
    } else if (visible.length === 0 && query) {
      body = h(EmptyState, {
        icon: 'search', message: tr('noMatch'), action: tr('clearSearch'),
        onAction: () => {
          set({ query: '' })
          searchRef.current?.focus()
        },
      })
    } else if (visible.length === 0 && s.groupFilter !== ALL_GROUPS) {
      body = h(EmptyState, { icon:'note', message:tr('groupEmpty'), action:tr('allGroups'),
        onAction:() => controller.filterGroup(ALL_GROUPS) })
    } else if (visible.length === 0) {
      body = inArchive
        ? h(EmptyState, { icon: 'archive', message: tr('archiveEmpty') })
        : h(EmptyState, { icon: 'note', message: tr('empty'), action: tr('writeFirstNote'), onAction: focusComposer })
    } else if (canvas) {
      body = h(FreeCanvas, {key: s.boardStatus, cards: s.cards, visible, renderNote, scope: s.boardStatus})
    } else if (split) {
      body = h('div', { className: 'cb-split' },
        h(Drawer, { key: selected.id, card: selected, inline: true, onOpenNetwork: openNetwork }),
        h(SplitResizer, { label: tr('resizePanes'), controls: 'cb-main-detail' }),
        h('nav', { className: 'cb-rail', 'aria-label': tr('cards'), ...arrangement.listProps },
          visible.map(renderNote)))
    } else {
      body = h('div', { className: 'cb-grid', ...arrangement.listProps }, visible.map(renderNote))
    }

    return h('div', { className: 'cb-root', ref: panelRef, tabIndex: -1, onKeyDown: handlePanelKey },
      h('style', null, stylesheet),
      h('div', { className: 'cb-topbar' },
        h(SectionTabs, { section: s.section, onChange: (section) => {
          if (section === s.section) return
          if (section === 'tree') controller.openIdeaTree(s.openCardId)
          else controller.showBoard()
        } }),
        h('div', { className: 'cb-tools' },
          h('button', { type: 'button', className: 'cb-tool-btn cb-refresh', disabled: s.phase === 'loading',
            title: tr('refreshBoard'), 'aria-label': tr('refreshBoard'), onClick: () => void load() },
          h(Icon, { name: 'refresh' })),
          h('button', {
            type: 'button', className: 'cb-tool-btn cb-archive-link',
            title: archiveLabel, 'aria-label': archiveLabel,
            onClick: () => {
              controller.changeBoardStatus(inArchive ? 'active' : 'archived')
              if (elements.board) elements.board.scrollTop = 0
            },
          }, h(Icon, { name: inArchive ? 'back' : 'archive' }),
          h('span', null, archiveLabel)))),
      h(NodeDeletion),
      h('header', { className: 'cb-head' },
        h('div', { className: 'cb-heading' },
          h('h1', { className: 'cb-title' }, tr(inArchive ? 'archiveBox' : graph ? 'treeNetwork' : tree ? 'treeView' : 'title')),
          !tree && listed.length > 0 && h('span', { className: 'cb-count' },
            query || s.groupFilter !== ALL_GROUPS ? tr('matchedCount').replace('{n}', String(matches.length)).replace('{total}', String(listed.length)) : listed.length)),
        tree && !inArchive && networkRoot && h('div', { className: 'cb-views', role: 'group', 'aria-label': tr('ideaTreeTab') },
          ['outline', 'network'].map(mode => h('button', { key: mode, type: 'button', className: 'cb-view-btn',
            'aria-pressed': mode === nodeView.mode, onClick: () => setNodeView({ mode }) }, tr(mode === 'outline' ? 'treeOutline' : 'treeNetwork')))),
        tree && !graph && root && h('label', { className: 'cb-root-picker' },
          tr('treeCardPicker'),
          h('select', { value: root.id, onChange: (event) => controller.openIdeaTree(event.target.value) },
            listed.map((card) => h('option', { key: card.id, value: card.id }, card.title)))),
        !tree && h(GroupPicker, { mode:'filter', value:s.groupFilter, onChange:controller.filterGroup }),
        !tree && h('label', { className: 'cb-search-box' }, h(Icon, { name: 'search' }), h('input', {
          ref: searchRef,
          className: 'cb-search',
          type: 'search',
          value: s.query,
          placeholder: tr('search'),
          'aria-label': tr('search'),
          'aria-keyshortcuts': '/',
          onChange: (event) => set({ query: event.target.value }),
        }), h('kbd', { className: 'cb-shortcut', 'aria-hidden': true }, '/')),
        !tree && h('div', { className: 'cb-views', role: 'group', 'aria-label': tr('layout') },
          ['grid', 'split', 'canvas'].map((view) => h('button', {
            key: view,
            type: 'button',
            className: 'cb-view-btn',
            'aria-pressed': s.view === view,
            onClick: () => changeView(view),
          },
          h(Icon, { name: view, size: 15 }),
          tr(view + 'View')))),
      ),
      h('div', {
        id: 'cb-tab-panel', role: 'tabpanel', 'aria-labelledby': 'cb-tab-' + s.section,
        className: split ? 'cb-scroll cb-scroll-split' : canvas ? 'cb-scroll cb-scroll-canvas' : 'cb-scroll',
        ref: (element) => {
          elements.board = element
        },
      },
      s.error
        ? h('div', { className: 'cb-error', role: 'alert' },
          h('span', null, s.error),
          h('button', {
            type: 'button',
            className: 'cb-btn',
            onClick: () => {
              set({ error: null })
              void load()
            },
          }, tr('retry')))
        : null,
      body),
      h('div', { className: inArchive || tree ? 'cb-toast-host' : split ? 'cb-dock cb-dock-split' : 'cb-dock' },
        h(Toast),
        !inArchive && !tree && h(Composer),
      ),
      !tree && !split && s.openCardId !== null ? h(Drawer, { card: findCard(s.openCardId), onOpenNetwork: openNetwork }) : null,
    )
  }

  function SidebarIcon({ size = 16, active }) {
    return h('svg', {
      width: size,
      height: size,
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': 'true',
    },
    h('rect', { x: 1.6, y: 1.6, width: 12.8, height: 12.8, rx: 2, stroke: 'currentColor', strokeWidth: active ? 1.8 : 1.2 }),
    h('rect', { x: 3.6, y: 3.6, width: 4.4, height: 4.2, rx: 0.8, fill: 'currentColor', opacity: 0.85 }),
    h('rect', { x: 8.4, y: 3.6, width: 3.6, height: 3.2, rx: 0.8, fill: 'currentColor', opacity: 0.55 }),
    h('rect', { x: 4.4, y: 8.9, width: 4.2, height: 2.8, rx: 0.8, fill: 'currentColor', opacity: 0.4 }))
  }
  return { WhiteboardPage, SidebarIcon }
}
