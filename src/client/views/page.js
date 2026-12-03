import { watchBoard } from '../board-refresh.js'
import { ALL_GROUPS, cardGroupId } from '../../shared/groups.js'
import { createBoardIcon } from './board-icon.js'
import { createFreeCanvas } from './free-canvas.js'
import { createNodeDeletionView } from './node-deletion.js'
import { createVersionManager } from './version-manager.js'

export function createBoardViews({ React, controller, tr, format, notes, Drawer, useArrangement, stylesheet, SplitResizer, versionActions }) {
  const h = React.createElement
  const Icon = createBoardIcon(React)
  const FreeCanvas = createFreeCanvas({ React, tr, controller })
  const NodeDeletion = createNodeDeletionView({ React, controller, tr })
  const VersionManager = createVersionManager({ React, tr, ...versionActions })
  const {
    changeView, getSnapshot, set, useStore, load,
    focusComposer, findCard, openCard, openCanvas, closeDrawer, elements,
  } = controller
  const { groupLabel, relTime } = format
  const { NoteCard, Composer, GroupPicker } = notes

  // The editor, composer and toast subscribe independently. Typing in any of
  // them should not invalidate the board's card collection.
  const boardFields = ['cards', 'threads', 'view', 'phase', 'error', 'boardStatus',
    'query', 'openCardId', 'canvasTarget', 'revealedCardId', 'outlineTarget', 'operations', 'archiveOperations', 'archiveChecks', 'deletions', 'noteErrors', 'groups', 'groupFilter']
  let boardSnapshot
  function selectBoard(state) {
    if (!boardSnapshot || boardFields.some(key => state[key] !== boardSnapshot[key])) {
      boardSnapshot = Object.fromEntries(boardFields.map(key => [key, state[key]]))
    }
    return boardSnapshot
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
    const canvasToolsId = React.useId()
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
    const archiveLabel = tr(inArchive ? 'backToBoard' : 'archiveBox')
    const split = s.view === 'split'
    const canvas = s.view === 'canvas'
    const listed = React.useMemo(
      () => s.cards.filter(card => card.status === s.boardStatus), [s.cards, s.boardStatus])
    const query = s.query.trim().toLowerCase()
    const localeKey = tr('title')
    const searchText = React.useMemo(() => new WeakMap(), [localeKey, s.groups])
    const filtered = React.useMemo(() => s.groupFilter === ALL_GROUPS ? listed :
      listed.filter(card => cardGroupId(card, s.groups) === s.groupFilter), [listed, s.groups, s.groupFilter])
    function matchesQuery(card) {
      if (!query) return true
      if (!searchText.has(card)) {
        const fields = [card.title, card.body, groupLabel(cardGroupId(card, s.groups), s.groups)]
        for (const block of card.blocks ?? []) fields.push(block.type, block.source?.provider, block.source?.label, block.source?.externalId)
        searchText.set(card, fields.join('\n').toLowerCase())
      }
      return searchText.get(card).includes(query)
    }
    const matches = React.useMemo(() => query ? filtered.filter(matchesQuery) : filtered, [filtered, query, searchText])
    const arrangement = useArrangement(listed, matches, s.view)
    const visible = arrangement.orderedCards
    const revealed = canvas && s.revealedCardId && !visible.some(card => card.id === s.revealedCardId)
      ? listed.find(card => card.id === s.revealedCardId) : null
    const canvasCards = React.useMemo(() => revealed ? [...visible, revealed] : visible, [visible, revealed])
    const revealCard = React.useCallback(cardId => set({ revealedCardId: cardId }), [])
    const selected = visible.find((card) => card.id === s.openCardId) || visible[0]
    const selectedId = selected?.id ?? null
    React.useEffect(() => {
      if (!split || selectedId === getSnapshot().openCardId) return
      if (selectedId === null) closeDrawer()
      else openCard(selectedId)
    }, [split, selectedId, s.openCardId])

    function openNode(node, addChild = false, canvasView = null) {
      openCard(node.cardId, { ...node, addChild }, canvasView)
    }

    function renderDrawer(card, inline) {
      if (!card) return null
      const target = s.outlineTarget
      return h(Drawer, { key: card.id, card, inline, onOpenCanvas: openCanvas,
        initialTarget: target?.cardId === card.id ? target : null,
        onTargetRead: () => { if (getSnapshot().outlineTarget === target) set({ outlineTarget: null }) } })
    }

    function renderNote(card, options) {
      const groupId = cardGroupId(card, s.groups)
      return h(NoteCard, {
        groupId, groupName: groupLabel(groupId, s.groups),
        key: card.id, card, compact: split, canvas, current: split && card.id === selectedId,
        threads: controller.getNodesFor(card.id), error: s.noteErrors[card.id],
        busy: controller.isCardBusy(card.id),
        // Keep the focused grip mounted while its keyboard move is being saved.
        canMove: controller.mayWriteCard(card.id, 'moveCard') || controller.cardOperation(card.id)?.verb === 'moveCard',
        timeLabel: relTime(card.updatedAt), localeKey, ...options,
      })
    }

    let body
    if (s.phase === 'error' && s.cards.length === 0) {
      body = null // The alert below already describes the failure and offers a retry.
    } else if ((s.phase === 'loading' || s.phase === 'idle') && s.cards.length === 0) {
      body = h('div', { className: 'cb-empty' }, tr('loading'))
    } else if (canvas && listed.length > 0) {
      body = h(React.Fragment, null,
        revealed && h('div', { className: 'cb-canvas-filter' },
          h('span', { role: 'status' }, tr('canvasRevealedCard').replace('{title}', () => revealed.title)),
          h('button', { type: 'button', className: 'cb-link', onClick: () => set({ revealedCardId: null, canvasTarget: null }) },
            tr('canvasBackToFilter'))),
        !canvasCards.length && h('div', { className: 'cb-canvas-filter' },
          h('span', { role: 'status' }, tr(query ? 'noMatch' : 'groupEmpty')),
          h('button', { type: 'button', className: 'cb-link', onClick: () => {
            controller.filterGroup(ALL_GROUPS)
            set({ query: '' })
          } }, tr('canvasClearFilter'))),
        h(FreeCanvas, { key: s.boardStatus, toolsId:canvasToolsId, cards: s.cards, visible: canvasCards, renderNote, scope: s.boardStatus,
          target: s.canvasTarget, onRevealCard: revealCard, onOpenNode: openNode }))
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
    } else if (split) {
      body = h('div', { className: 'cb-split' },
        renderDrawer(selected, true),
        h(SplitResizer, { label: tr('resizePanes'), controls: 'cb-main-detail' }),
        h('nav', { className: 'cb-rail', 'aria-label': tr('cards'), ...arrangement.listProps },
          visible.map(card => renderNote(card))))
    } else {
      body = h('div', { className: 'cb-grid', ...arrangement.listProps }, visible.map(card => renderNote(card)))
    }

    return h('div', { className: 'cb-root', ref: panelRef, tabIndex: -1, onKeyDown: handlePanelKey },
      h('style', null, stylesheet),
      h('div', { className: 'cb-topbar' },
        h('div', { className: 'cb-views', role: 'group', 'aria-label': tr('layout') },
          ['grid', 'split', 'canvas'].map(view => h('button', {
            key: view, type: 'button', className: 'cb-view-btn', 'aria-pressed': s.view === view,
            onClick: () => changeView(view),
          }, h(Icon, { name: view, size: 15 }), tr(view + 'View')))),
        h('div', { className: 'cb-tools' },
          h(VersionManager),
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
          h('h1', { className: 'cb-title' }, tr(inArchive ? 'archiveBox' : 'title')),
          listed.length > 0 && h('span', { className: 'cb-count' },
            query || s.groupFilter !== ALL_GROUPS ? tr('matchedCount').replace('{n}', String(matches.length)).replace('{total}', String(listed.length)) : listed.length),
          canvas && listed.length > 0 && h('button', { type:'button', className:'cb-tool-btn cb-canvas-tools-toggle',
            'data-canvas-tools-toggle':'', popovertarget:canvasToolsId, title:tr('canvasTools'), 'aria-label':tr('canvasTools') },
          h(Icon, { name:'settings', size:16 }), tr('canvasTools'))),
        h(GroupPicker, { mode:'filter', value:s.groupFilter, onChange:controller.filterGroup }),
        h('label', { className: 'cb-search-box' }, h(Icon, { name: 'search' }), h('input', {
          ref: searchRef,
          className: 'cb-search',
          type: 'search',
          value: s.query,
          placeholder: tr('search'),
          'aria-label': tr('search'),
          'aria-keyshortcuts': '/',
          onChange: (event) => set({ query: event.target.value }),
        }), h('kbd', { className: 'cb-shortcut', 'aria-hidden': true }, '/')),
      ),
      h('div', {
        id: 'cb-board-content', role: 'region', 'aria-label': tr(inArchive ? 'archiveBox' : s.view + 'View'),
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
      h('div', { className: inArchive ? 'cb-toast-host' : split ? 'cb-dock cb-dock-split' : 'cb-dock' },
        h(Toast),
        !inArchive && h(Composer),
      ),
      !split && s.openCardId !== null ? renderDrawer(findCard(s.openCardId), false) : null,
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
