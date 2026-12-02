import { BoardOrder } from './board-order.js'
import { startCardDrag } from './card-drag.js'

/** Build the per-panel arrangement store and the handles shared by both layouts. */
export function createBoardArrangement({ React, storageKey }) {
  let storage
  try { storage = window.localStorage } catch { /* Embedded or private session. */ }
  const store = new BoardOrder(storage, storageKey, window)
  function useArrangement(listedCards, visibleCards, layout) {
    const revision = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
    const orderedCards = React.useMemo(() => store.arrange(visibleCards), [visibleCards, revision])
    const ids = React.useMemo(() => orderedCards.map(card => card.id), [orderedCards])
    const gesture = React.useRef(null)
    React.useEffect(() => () => gesture.current?.(), [layout, ids.join('|')])
    function findHandle(event) {
      const handle = event.target.closest('.cb-note-head > .cb-drag-handle')
      const card = handle?.parentElement.parentElement
      return card?.parentElement === event.currentTarget && card.hasAttribute('data-cb-card')
        ? { handle, id: card.dataset.cbCard } : null
    }
    const listProps = {
      'data-cb-arrangement': '',
      onPointerDown(event) {
        if (!event.isPrimary || event.button !== 0) return
        const grip = findHandle(event)
        if (!grip) return
        gesture.current?.()
        gesture.current = startCardDrag(event, grip.handle, target => store.move(listedCards, ids, grip.id, target))
      },
      onKeyDown(event) {
        const grip = findHandle(event)
        if (!grip) return
        const { id } = grip
        const at = ids.indexOf(id)
        const positions = { ArrowLeft: at - 1, ArrowUp: at - 1, ArrowRight: at + 1, ArrowDown: at + 1, Home: 0, End: ids.length - 1 }
        if (!Object.hasOwn(positions, event.key)) return
        event.preventDefault()
        event.stopPropagation()
        store.move(listedCards, ids, id, ids[positions[event.key]])
      },
    }
    return { orderedCards, listProps }
  }
  function DragHandle({ label, canvas }) {
    const h = React.createElement
    return h('button', {
      type: 'button', className: 'cb-drag-handle', 'aria-label': label, title: label,
      'aria-keyshortcuts': canvas ? 'ArrowUp ArrowDown ArrowLeft ArrowRight' : 'ArrowUp ArrowDown ArrowLeft ArrowRight Home End',
    }, h('svg', { width: 14, height: 18, viewBox: '0 0 14 18', fill: 'currentColor', 'aria-hidden': 'true' },
      [4, 9, 14].flatMap(y => [4, 10].map(x => h('circle', { key: x + '-' + y, cx: x, cy: y, r: 1.4 })))))
  }
  return { useArrangement, DragHandle }
}
