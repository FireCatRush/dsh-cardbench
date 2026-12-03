import { nodePath } from '../network-model.js'
import { canvasWirePath } from '../canvas-frames.js'

export function createFrameViews({ React, tr }) {
  const h = React.createElement
  const button = (label, text, props) => h('button', { type: 'button', title: label, 'aria-label': label, ...props }, text)

  function Frame({ frame, model, connections, controls, note }) {
    const { row, children, boardRoot } = frame
    const { key, endpoint } = row
    const expanded = !model.folded.has(key)
    const hiddenLinks = connections?.hidden.get(key)
    const foldLabel = tr(expanded ? 'treeCollapse' : 'treeExpand').replace('{title}', () => row.title)
    const focusLabel = tr('canvasFocusBranch').replace('{title}', () => row.title)
    return h('div', {
      className: 'cb-frame' + (boardRoot ? ' cb-frame-card' : ''), 'data-canvas-node': key,
      style: { height: frame.height, top: frame.top, insetInline: frame.inset },
    },
    note && h('div', { className: 'cb-frame-note', style: { height: row.hasChildren ? frame.head - 44 : frame.head } }, note),
    (!boardRoot || row.hasChildren) && h('div', { className: 'cb-frame-head' },
      row.hasChildren && button(foldLabel, boardRoot ? (expanded ? '▾  ' : '▸  ') + tr('treeNodes') : expanded ? '▾' : '▸', {
        className: 'cb-frame-fold', 'aria-expanded': expanded, 'data-canvas-fold': key, onClick: () => controls.fold(row),
      }),
      !boardRoot && button(row.title, row.title, { className: 'cb-frame-title', 'data-canvas-open': key,
        onClick: () => controls.open(endpoint) }),
      hiddenLinks && button(tr('canvasHiddenLinks').replace('{n}', String(hiddenLinks.length)), '↗ ' + hiddenLinks.length, {
        className: 'cb-frame-proxy', 'data-canvas-proxy': key, 'aria-haspopup': 'dialog',
        onClick: () => controls.proxy(key),
      }),
      row.hasChildren && controls.branchKey !== key && button(focusLabel, '⛶', {
        className: 'cb-frame-focus', 'data-canvas-focus': key, onClick: () => controls.focus(row),
      })),
    children.map(child => h(Frame, { key: child.row.key, frame: child, model, connections, controls })))
  }

  function WireLayer({ wires, model, places, dragPaint }) {
    const marker = 'cb-frame-arrow-' + React.useId()
    const svg = React.useRef(null)
    const paths = React.useMemo(() => wires.map((wire, index) => ({
      wire, d: canvasWirePath(wire, model.byKey, places, index),
      title: wire.links.map(link => nodePath(link.a) + (link.directed ? ' → ' : ' — ') + nodePath(link.b)).join('\n'),
    })), [wires, model, places])
    React.useLayoutEffect(() => {
      const byCard = new Map()
      const elements = svg.current.querySelectorAll('[data-canvas-wire]')
      paths.forEach(({ wire, d }, index) => {
        const entry = { element: elements[index], wire, d, index }
        for (const id of [wire.start.endpoint.cardId, wire.end.endpoint.cardId]) {
          if (!byCard.has(id)) byCard.set(id, [])
          byCard.get(id).push(entry)
        }
      })
      dragPaint.current = (id, preview) => {
        const connected = byCard.get(id)
        if (!connected) return
        const next = preview && new Map(places).set(id, { ...places.get(id), ...preview })
        for (const { element, wire, d, index } of connected) {
          element.setAttribute('d', next ? canvasWirePath(wire, model.byKey, next, index) : d)
        }
      }
      return () => { dragPaint.current = null }
    }, [paths])
    return h('svg', { className: 'cb-frame-wires', ref: svg, 'aria-hidden': true },
      h('defs', null, h('marker', { id: marker, viewBox: '0 0 8 8', refX: 8, refY: 4, markerWidth: 7, markerHeight: 7,
        markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' }, h('path', { d: 'M0,0 L8,4 L0,8 Z' }))),
      paths.map(({ wire, d, title }) => h('path', { key: wire.key, d, 'data-canvas-wire': wire.key,
        'data-from': wire.start.key, 'data-to': wire.end.key, 'data-link-count': wire.links.length,
        'data-proxy': wire.proxy || undefined, markerStart: wire.arrowStart ? 'url(#' + marker + ')' : undefined,
        markerEnd: wire.arrowEnd ? 'url(#' + marker + ')' : undefined }, h('title', null, title))))
  }

  function ProxyList({ links, locate, dismiss }) {
    const panel = React.useRef(null)
    React.useLayoutEffect(() => { panel.current.querySelector('button')?.focus({ preventScroll: true }) }, [])
    return h('section', { className: 'cb-canvas-proxies', ref: panel, role: 'dialog', 'aria-label': tr('canvasCrossLinks'),
      'data-native-wheel': '', onKeyDown: e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss() }
      } }, h('header', null, h('strong', null, tr('canvasHiddenLinks').replace('{n}', String(links.length))),
        button(tr('close'), '✕', { className: 'cb-icon-btn', onClick: dismiss })),
      links.map(({ a, b, edge, directed }) => h('div', { className: 'cb-canvas-pair', key: edge.id },
        button(nodePath(a), nodePath(a), { 'data-canvas-locate': a.key, onClick: () => locate(a) }),
        h('span', { 'aria-hidden': true }, directed ? '→' : '—'),
        button(nodePath(b), nodePath(b), { 'data-canvas-locate': b.key, onClick: () => locate(b) }))))
  }
  return { Frame, WireLayer, ProxyList }
}
