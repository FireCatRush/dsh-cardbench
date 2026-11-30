import { watchBoard } from '../board-refresh.js'

export function createBoardViews({ React, controller, tr, format, notes, Drawer, IdeaTree, useArrangement, stylesheet, SplitResizer }) {
  const h = React.createElement
  const {
    changeView, getSnapshot, set, useStore, load,
    focusComposer, findCard, openCard, closeDrawer, elements,
  } = controller
  const { kindLabel } = format
  const { NoteCard, Composer } = notes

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
      }, tr(id === 'board' ? 'boardTab' : 'ideaTreeTab'))))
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
          disabled: s.busy || s.discussBusy,
          onClick: () => {
            const action = toast.action
            set({ toast: null })
            void action?.()
          },
        }, toast.actionLabel)
        : null)
  }

  function WhiteboardPage() {
    const s = useStore()
    const searchRef = React.useRef(null)

    React.useEffect(() => {
      const stop = globalThis.document ? watchBoard(load) : undefined
      if (!globalThis.document && getSnapshot().phase === 'idle') void load()
      return () => { stop?.(); controller.leavePage() }
    }, [])

    React.useEffect(() => {
      function onKeyDown(event) {
        if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
        if (getSnapshot().section !== 'board') return
        const target = event.target
        const typing = target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable)
        const dialogOpen = getSnapshot().view === 'grid' && getSnapshot().openCardId !== null
        if (event.key === 'Escape') {
          if (dialogOpen) {
            event.preventDefault()
            closeDrawer()
          } else if (typing && typeof target.blur === 'function') {
            target.blur()
          }
          return
        }
        if (typing || dialogOpen) return
        if ((event.key === 'n' || event.key === 'N') && getSnapshot().boardStatus === 'active') {
          event.preventDefault()
          focusComposer()
        } else if (event.key === '/') {
          event.preventDefault()
          try {
            searchRef.current?.focus()
          } catch {
            /* best-effort */
          }
        }
      }
      window.addEventListener('keydown', onKeyDown)
      return () => window.removeEventListener('keydown', onKeyDown)
    }, [])

    const inArchive = s.boardStatus === 'archived'
    const tree = s.section === 'tree'
    const split = !tree && s.view === 'split'
    const listed = s.cards.filter((card) => card.status === s.boardStatus)
    const query = s.query.trim().toLowerCase()
    const matches = query.length === 0
      ? listed
      : listed.filter((card) => {
        const fields = [card.title, card.body, card.kind, kindLabel(card.kind)]
        for (const block of card.blocks ?? []) fields.push(block.type, block.source?.provider, block.source?.label, block.source?.externalId)
        return fields.join('\n').toLowerCase().includes(query)
      })
    const arrangement = useArrangement(listed, matches, tree ? 'tree' : s.view)
    const visible = arrangement.orderedCards
    const selected = visible.find((card) => card.id === s.openCardId) || visible[0]
    const selectedId = selected?.id ?? null
    const root = listed.find((card) => card.id === s.treeCardId) ?? listed[0]
    React.useEffect(() => {
      if (tree && root && root.id !== s.treeCardId) controller.openIdeaTree(root.id)
    }, [tree, root?.id, s.treeCardId])
    React.useEffect(() => {
      if (!split || selectedId === getSnapshot().openCardId) return
      if (selectedId === null) closeDrawer()
      else openCard(selectedId)
    }, [split, selectedId, s.openCardId])

    let body
    if (s.phase === 'error' && s.cards.length === 0) {
      body = h('div', { className: 'cb-empty' }, tr('loadFailed'))
    } else if ((s.phase === 'loading' || s.phase === 'idle') && s.cards.length === 0) {
      body = h('div', { className: 'cb-empty' }, tr('loading'))
    } else if (tree) {
      body = root
        ? h(IdeaTree, { key: root.id, card: root, threads: controller.getNodesFor(root.id) })
        : h('div', { className: 'cb-empty' }, tr(inArchive ? 'archiveEmpty' : 'treeEmpty'))
    } else if (visible.length === 0) {
      body = h('div', { className: 'cb-empty' }, query.length > 0 ? tr('noMatch') : tr(inArchive ? 'archiveEmpty' : 'empty'))
    } else if (split) {
      body = h('div', { className: 'cb-split' },
        h(Drawer, { key: selected.id, card: selected, inline: true }),
        h(SplitResizer, { label: tr('resizePanes'), controls: 'cb-main-detail' }),
        h('nav', { className: 'cb-rail', 'aria-label': tr('cards'), 'data-cb-arrangement': '' },
          visible.map((card) => h(NoteCard, {
            key: card.id, card, arrangement, compact: true, current: card.id === selected.id,
          }))))
    } else {
      body = h('div', { className: 'cb-grid', 'data-cb-arrangement': '' },
        visible.map((card) => h(NoteCard, { key: card.id, card, arrangement })))
    }

    return h('div', { className: 'cb-root' },
      h('style', null, stylesheet),
      h(SectionTabs, { section: s.section, onChange: (section) => {
        if (section === s.section) return
        if (section === 'tree') controller.openIdeaTree(s.openCardId)
        else controller.showBoard()
      } }),
      h('header', { className: 'cb-head' },
        tree && root ? h('label', { className: 'cb-root-picker' },
          tr('treeCardPicker'),
          h('select', { value: root.id, onChange: (event) => controller.openIdeaTree(event.target.value) },
            listed.map((card) => h('option', { key: card.id, value: card.id }, card.title))))
        : h('div', { className: 'cb-heading' },
          h('h1', { className: 'cb-title' }, tr(inArchive ? 'archiveBox' : 'title')),
          h('span', { className: 'cb-count' }, listed.length === 0
            ? tr('countZero')
            : tr('count').replace('{n}', String(listed.length)))),
        h('button', { type: 'button', className: 'cb-link', disabled: s.phase === 'loading', onClick: () => void load() }, tr('refreshBoard')),
        h('button', {
          type: 'button',
          className: 'cb-link cb-archive-link',
          onClick: () => {
            controller.changeBoardStatus(inArchive ? 'active' : 'archived')
            if (elements.board) elements.board.scrollTop = 0
          },
        }, tr(inArchive ? (tree ? 'backToActiveCards' : 'backToBoard') : 'archiveBox')),
        !tree && h('label', { className: 'cb-search-box' }, h('input', {
          ref: searchRef,
          className: 'cb-search',
          type: 'search',
          value: s.query,
          placeholder: tr('search'),
          'aria-label': tr('search'),
          'aria-keyshortcuts': '/',
          onChange: (event) => set({ query: event.target.value }),
        })),
        !tree && h('div', { className: 'cb-views', role: 'group', 'aria-label': tr('layout') },
          ['grid', 'split'].map((view) => h('button', {
            key: view,
            type: 'button',
            className: 'cb-view-btn',
            'aria-pressed': s.view === view,
            onClick: () => changeView(view),
          },
          h('span', { className: `cb-layout-icon cb-layout-${view}`, 'aria-hidden': 'true' }),
          tr(view === 'grid' ? 'gridView' : 'splitView')))),
      ),
      h('div', {
        id: 'cb-tab-panel', role: 'tabpanel', 'aria-labelledby': 'cb-tab-' + s.section,
        className: split ? 'cb-scroll cb-scroll-split' : 'cb-scroll',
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
      h('div', { className: inArchive || tree ? 'cb-toast-host' : 'cb-dock' },
        h(Toast),
        !inArchive && !tree && h(Composer),
      ),
      !tree && !split && s.openCardId !== null ? h(Drawer, { card: findCard(s.openCardId) }) : null,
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
