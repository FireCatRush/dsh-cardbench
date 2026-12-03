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
    const editing = controls.editing
    const foldLabel = tr(expanded ? 'treeCollapse' : 'treeExpand').replace('{title}', () => row.title)
    const focusLabel = tr('canvasFocusBranch').replace('{title}', () => row.title)
    return h('div', {
      className: 'cb-frame' + (boardRoot ? ' cb-frame-card' : ''), 'data-canvas-node': key,
      'data-selected': controls.selected === key || undefined,
      style: { height: frame.height, top: frame.top, insetInline: frame.inset },
    },
    note && h('div', { className: 'cb-frame-note', style: { height: frame.head - 44 } }, note),
    h('div', { className: 'cb-frame-head' + (frame.doubleRow ? ' cb-frame-double' : '') },
      button(tr('canvasSelectNode').replace('{title}', () => row.title), '◎', {
        className: 'cb-frame-select', 'aria-pressed': controls.selected === key, 'data-canvas-select': key,
        onClick: () => controls.select(row),
      }),
      row.hasChildren && button(foldLabel, boardRoot ? (expanded ? '▾  ' : '▸  ') + tr('treeNodes') : expanded ? '▾' : '▸', {
        className: 'cb-frame-fold', 'aria-expanded': expanded, 'data-canvas-fold': key, onClick: () => controls.fold(row),
      }),
      !boardRoot && button(row.title, row.title, { className: 'cb-frame-title', 'data-canvas-open': key,
        onClick: () => controls.open(endpoint) }),
      hiddenLinks && button(tr('canvasHiddenLinks').replace('{n}', String(hiddenLinks.length)), '↗ ' + hiddenLinks.length, {
        className: 'cb-frame-proxy', 'data-canvas-proxy': key, 'aria-haspopup': 'dialog',
        onClick: () => controls.proxy(key, hiddenLinks),
      }),
      row.hasChildren && controls.branchKey !== key && button(focusLabel, '⛶', {
        className: 'cb-frame-focus', 'data-canvas-focus': key, onClick: () => controls.focus(row),
      })),
    button(tr(editing.source && editing.directed ? 'netEndPort' : editing.directed ? 'netStartPort' : 'netChooseEndpoint') + ' · ' + row.title, '',
      { className: 'cb-frame-port', style: { top: boardRoot ? frame.head - 44 : 0 }, 'data-port': key, 'aria-pressed': editing.source === key,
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
      h('defs', null, h('marker', { id: marker, viewBox: '0 0 8 8', refX: 8, refY: 4, markerWidth: 7, markerHeight: 7,
        markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' }, h('path', { d: 'M0,0 L8,4 L0,8 Z' }))),
      paths.map(({ wire, d, title }) => h('path', { key:wire.key, d, 'data-canvas-wire': wire.key,
        'data-emphasis': wire.links.some(link => [link.a, link.b, link.start, link.end].some(row => row.key === selected)) || undefined,
        'data-from': wire.start.key, 'data-to': wire.end.key, 'data-link-count': wire.links.length,
        'data-proxy': wire.proxy || undefined, markerStart: wire.arrowStart ? 'url(#' + marker + ')' : undefined,
        markerEnd: wire.arrowEnd ? 'url(#' + marker + ')' : undefined }, h('title', null, title)))))
  }

  return { Frame, WireLayer }
}
