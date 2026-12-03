import { nodePath } from '../network-model.js'
import { createBoardIcon } from './board-icon.js'
import { canvasWirePath } from '../canvas-frames.js'

export function createFrameViews({ React, tr }) {
  const h = React.createElement
  const Icon = createBoardIcon(React)
  const button = (label, text, props) => h('button', { type: 'button', title: label, 'aria-label': label, ...props }, text)

  function ArrowMarker({ id }) {
    return h('marker', { id, viewBox: '0 0 14 12', refX: 14, refY: 6, markerWidth: 14, markerHeight: 12,
      markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' },
    h('polygon', { points: '0,0 14,6 0,12', fill: 'var(--cb-accent)' }))
  }

  function Frame({ frame, model, connections, controls, renderNote }) {
    const { row, children, boardRoot } = frame
    const { key, endpoint } = row
    const expanded = !model.folded.has(key)
    const selected = controls.selected === key
    const hiddenLinks = connections.hidden.get(key)
    const editing = controls.editing
    const select = {
      'aria-label': tr('canvasSelectNode').replace('{title}', () => row.title),
      'aria-pressed': selected, 'data-canvas-select': key, onClick: () => controls.select(row),
    }
    const open = selected && button(tr('netOpen') + ' · ' + row.title, h(Icon, { name: 'open', size: 16 }), {
      className: 'cb-frame-open', 'data-canvas-open': key, onClick: () => controls.open(endpoint),
    })
    const fold = row.hasChildren && button(tr(expanded ? 'treeCollapse' : 'treeExpand').replace('{title}', () => row.title),
      h(React.Fragment, null, h(Icon, { name: expanded ? 'chevronDown' : 'chevronRight', size: 15 }),
        boardRoot && tr('treeNodes')), {
        className: 'cb-frame-fold', 'aria-expanded': expanded, 'data-canvas-fold': key, onClick: () => controls.fold(row),
      })
    const proxy = hiddenLinks && button(tr('canvasHiddenLinks').replace('{n}', String(hiddenLinks.length)), '↗ ' + hiddenLinks.length, {
      className: 'cb-frame-proxy', 'data-canvas-proxy': key, 'aria-haspopup': 'dialog',
      onClick: e => controls.proxy(hiddenLinks, e.currentTarget),
    })
    return h('div', {
      className: 'cb-frame' + (boardRoot ? ' cb-frame-card' : ''), 'data-canvas-node': key,
      'data-selected': selected || undefined,
      style: { height: frame.height, top: frame.top, insetInline: frame.inset },
    },
    boardRoot
      ? h('div', { className: 'cb-frame-note', style: { height: frame.head } }, renderNote({
        titleButton: select, headerAction: open, footerAction: h(React.Fragment, null, fold, proxy),
      }))
      : h('div', { className: 'cb-frame-head' }, fold,
        h('button', { type: 'button', className: 'cb-frame-title', title: row.title, ...select }, row.title), proxy, open),
    button(tr(editing.source && editing.directed ? 'netEndPort' : editing.directed ? 'netStartPort' : 'netChooseEndpoint') + ' · ' + row.title, '',
      { className: 'cb-frame-port', style: { top: (frame.head - 44) / 2 }, 'data-port': key, 'aria-pressed': editing.source === key,
        'aria-disabled': editing.unavailable(row) || undefined, onClick: () => editing.start(row) }),
    children.map(child => h(Frame, { key: child.row.key, frame: child, model, connections, controls })))
  }

  function WireLayer({ wires, model, places, dragPaint, choose, selected }) {
    const marker = 'cb-frame-arrow-' + React.useId()
    const svg = React.useRef(null), hitLayer = React.useRef(null)
    const paths = React.useMemo(() => wires.map((wire, index) => ({
      wire, d: canvasWirePath(wire, model.byKey, places, index),
      title: wire.links.map(link => nodePath(link.a) + (link.directed ? ' → ' : ' — ') + nodePath(link.b)).join('\n'),
    })), [wires, model, places])
    React.useLayoutEffect(() => {
      const byCard = new Map()
      const elements = svg.current.querySelectorAll('[data-canvas-wire]')
      const hits = hitLayer.current.querySelectorAll('[data-wire]')
      paths.forEach(({ wire, d }, index) => {
        const entry = { element: elements[index], hit:hits[index], wire, d, index }
        for (const id of new Set([wire.start.endpoint.cardId, wire.end.endpoint.cardId])) {
          if (!byCard.has(id)) byCard.set(id, [])
          byCard.get(id).push(entry)
        }
      })
      dragPaint.current = (id, preview) => {
        const connected = byCard.get(id)
        if (!connected) return
        const next = preview && new Map(places).set(id, { ...places.get(id), ...preview })
        for (const { element, hit, wire, d, index } of connected) {
          const path = next ? canvasWirePath(wire, model.byKey, next, index) : d
          element.setAttribute('d', path)
          hit.setAttribute('d', path)
        }
      }
      return () => { dragPaint.current = null }
    }, [paths])
    return h(React.Fragment, null,
      h('svg', { className:'cb-frame-wires cb-frame-hits', ref:hitLayer, 'aria-hidden':true },
        paths.map(({ wire, d, title }) => h('path', { key:wire.key, d, className:'cb-frame-wire-hit', 'data-wire':wire.key,
          onClick:() => choose(wire.links) }, h('title', null, title)))),
      h('svg', { className: 'cb-frame-wires', ref: svg, 'aria-hidden': true },
      h('defs', null, h(ArrowMarker, { id: marker })),
      paths.map(({ wire, d, title }) => h('path', { key:wire.key, d, 'data-canvas-wire': wire.key,
        'data-emphasis': wire.links.some(link => [link.a, link.b, link.start, link.end].some(row => row.key === selected)) || undefined,
        'data-from': wire.start.key, 'data-to': wire.end.key, 'data-link-count': wire.links.length,
        'data-proxy': wire.proxy || undefined, markerStart: wire.arrowStart ? 'url(#' + marker + ')' : undefined,
        markerEnd: wire.arrowEnd ? 'url(#' + marker + ')' : undefined }, h('title', null, title)))))
  }

  return { Frame, WireLayer, ArrowMarker }
}
