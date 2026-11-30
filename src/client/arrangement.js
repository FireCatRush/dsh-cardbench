import { BoardOrder } from './board-order.js'
import { startCardDrag } from './card-drag.js'

/** Build the per-panel arrangement store and the handles shared by both layouts. */
export function createBoardArrangement({ React, storageKey }) {
  let storage
  try { storage = window.localStorage } catch { /* Embedded or private session. */ }
  const store = new BoardOrder(storage, storageKey, window)
  function useArrangement(listedCards, visibleCards, layout) {
    React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
    const orderedCards = store.arrange(visibleCards)
    const ids = orderedCards.map(card => card.id)
    const gesture = React.useRef(null)
    React.useEffect(() => () => gesture.current?.(), [layout, ids.join('|')])
    function handleProps(id) {
      return {
        onPointerDown(event) {
          if (!event.isPrimary || event.button !== 0) return
          gesture.current?.()
          gesture.current = startCardDrag(event, target => store.move(listedCards, ids, id, target))
        },
        onKeyDown(event) {
          const at = ids.indexOf(id)
          const positions = { ArrowLeft: at - 1, ArrowUp: at - 1, ArrowRight: at + 1, ArrowDown: at + 1, Home: 0, End: ids.length - 1 }
          if (!Object.hasOwn(positions, event.key)) return
          event.preventDefault()
          event.stopPropagation()
          store.move(listedCards, ids, id, ids[positions[event.key]])
        },
      }
    }
    return { orderedCards, cardProps: id => ({ 'data-cb-card': id }), handleProps }
  }
  function DragHandle({ label, ...events }) {
    const h = React.createElement
    return h('button', {
      type: 'button', className: 'cb-drag-handle', 'aria-label': label, title: label,
      'aria-keyshortcuts': 'ArrowUp ArrowDown ArrowLeft ArrowRight Home End', ...events,
    }, h('svg', { width: 14, height: 18, viewBox: '0 0 14 18', fill: 'currentColor', 'aria-hidden': 'true' },
      [4, 9, 14].flatMap(y => [4, 10].map(x => h('circle', { key: x + '-' + y, cx: x, cy: y, r: 1.4 })))))
  }
  return { useArrangement, DragHandle }
}
