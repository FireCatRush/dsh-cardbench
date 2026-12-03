import { cardGroupId } from '../../shared/groups.js'
import { buildNetwork, endpointKey, layoutNetwork, nodePath, portPoint, wireRoute } from '../network-model.js'
import { watchNetworkPointers } from '../network-gestures.js'
import { paintCamera, zoomAt } from '../canvas-camera.js'
import styles from '../network.css'
import { createCardOperationStatus } from './operation-status.js'

const positionKey = 'dsh-cardbench.network.positions.v1'
const foldKey = 'dsh-cardbench.network.folded.v1'
function read(key) {
  try {
    const value = JSON.parse(window.localStorage.getItem(key))
    if (Array.isArray(value)) return value
  } catch { /* Local preferences are optional. */ }
  return []
}
function readPositions() {
  return new Map(read(positionKey).filter(entry => Array.isArray(entry) && typeof entry[0] === 'string' &&
    Number.isFinite(entry[1]?.x) && Number.isFinite(entry[1]?.y)))
}
function save(key, values) {
  try { window.localStorage.setItem(key, JSON.stringify([...values])) } catch { /* The current view remains usable. */ }
}
const edgeName = link => nodePath(link.a) + (link.directed ? ' → ' : ' — ') + nodePath(link.b)
const routeWire = (wire, scene, index) => wireRoute(portPoint(wire.start, scene), portPoint(wire.end, scene),
  scene, index, wire.arrowStart, wire.arrowEnd)

export function createNetworkView({ React, controller, tr, format }) {
  const h = React.createElement
  const { useState, useMemo, useRef, useLayoutEffect, useEffect } = React
  const CardOperationStatus = createCardOperationStatus({ React, controller, tr })
  const action = (text, fn, props) => h('button', { type: 'button', className: 'cb-btn', onClick: fn, ...props }, text)
  const describe = (a, b, label) => tr(label)
    .replace(/\{(from|to)\}/g, (_, role) => nodePath(role === 'from' ? a : b))
  const direction = (a, b, directed = true) => describe(a, b, directed ? 'netDirection' : 'netUndirectedPair')

  return function Network({ initialTarget, onOpen }) {
    const cards = controller.useStore(s => s.cards)
    const threads = controller.useStore(s => s.threads)
    const edges = controller.useStore(s => s.edges)
    const supportsEdgeTypes = controller.useStore(s => s.supportsEdgeTypes)
    const groups = controller.useStore(s => s.groups)
    const operations = controller.useStore(s => s.operations)
    const archiveOperations = controller.useStore(s => s.archiveOperations)
    const deletions = controller.useStore(s => s.deletions)
    const [folded, setFolded] = useState(() => new Set(read(foldKey)))
    const [positions, setPositions] = useState(readPositions)
    const [motion, setMotion] = useState(null)
    const [width, setWidth] = useState(800)
    const [picked, setPicked] = useState(() => initialTarget ? endpointKey(initialTarget) : null)
    const [pending, setPending] = useState(null)
    const [directed, setDirected] = useState(initialTarget?.networkView?.directed ?? true)
    const [cursor, setCursor] = useState(null)
    const [selectedEdge, setSelectedEdge] = useState(null)
    const [choices, setChoices] = useState(null)
    const [showList, setShowList] = useState(initialTarget?.networkView?.showList ?? false)
    const [notice, setNotice] = useState('')
    const [undo, setUndo] = useState(null)
    const [restoreControl, setRestoreControl] = useState(null)
    const markerId = 'cb-net-arrow-' + React.useId()
    const markerEnd = 'url(#' + markerId + ')'
    const map = useRef(null), menu = useRef(null), handlers = useRef(null)
    const world = useRef(null), zoomLabel = useRef(null), camera = useRef({ x: 0, y: 0, scale: 1 })
    const movingGrip = useRef(null)
    const linksButton = useRef(null), undoButton = useRef(null), lastKeyboardAction = useRef(null)
    const live = useRef(false), focusAfter = useRef(initialTarget ? { key: picked, block: 'center', networkView: initialTarget.networkView } : null)
    const graph = useMemo(() => buildNetwork(cards, threads, edges, folded, controller.getBoardTree), [cards, threads, edges, folded])
    const layout = useMemo(() => layoutNetwork(graph.boxes, width, positions), [graph.boxes, width, positions])
    const scene = useMemo(() => {
      if (!motion || !layout.boxes.has(motion.id)) return layout
      const boxes = new Map(layout.boxes)
      boxes.set(motion.id, { ...boxes.get(motion.id), ...motion.point })
      return { ...layout, boxes }
    }, [layout, motion])
    const stationary = useMemo(() => Array.from(graph.wires.values(), (wire, index) =>
      ({ wire, route: routeWire(wire, layout, index) })), [graph.wires, layout])
    const routes = useMemo(() => {
      if (!motion) return stationary
      const moved = scene.boxes.get(motion.id)
      if (!moved) return stationary
      return stationary.map((item, index) => {
        const { wire, route } = item, bounds = route?.bounds
        // A stationary route remains usable until the dragged box enters it.
        // Drop recomputes the final layout, including newly available shortcuts.
        if (wire.start.endpoint.cardId !== motion.id && wire.end.endpoint.cardId !== motion.id && bounds &&
          (bounds.right < moved.x || bounds.left > moved.x + moved.width ||
           bounds.bottom < moved.y || bounds.top > moved.y + moved.height)) return item
        return { wire, route: routeWire(wire, scene, index) }
      })
    }, [stationary, scene, motion])
    const selected = graph.nodes.get(picked)
    const source = graph.nodes.get(pending)
    const unavailable = row => !supportsEdgeTypes || !row?.writable || !controller.mayWriteCard(row.endpoint.cardId, 'addEdge')
    const linkBusy = link => unavailable(link.a) || unavailable(link.b)
    const activeLink = graph.links.find(link => link.edge.id === selectedEdge)
    const undoCurrent = undo && edges.find(edge => edge.id === undo.id)
    const canUndo = undoCurrent?.deleted && undoCurrent.rev === undo?.rev && !graph.links.some(link =>
      link.directed !== (undo.directed === true) &&
      (link.a.key === endpointKey(undo.a) && link.b.key === endpointKey(undo.b) ||
       link.a.key === endpointKey(undo.b) && link.b.key === endpointKey(undo.a)))
    const height = [...scene.boxes.values()].reduce((max, box) => Math.max(max, box.y + box.height + 30), 265)

    useLayoutEffect(() => {
      live.current = true
      const canvas = map.current
      const measure = () => setWidth(Math.round(canvas.clientWidth))
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(canvas)
      const stop = watchNetworkPointers(canvas, handlers, camera)
      return () => { live.current = false; observer.disconnect(); stop() }
    }, [])
    useLayoutEffect(() => {
      const request = focusAfter.current
      // Narrow panels stack the cards after the map's first width measurement.
      if (!request || !width || width !== map.current.clientWidth) return
      const row = graph.nodes.get(request.key)
      if (row && row.representative !== row.key) {
        const next = new Set(folded)
        for (let ancestor = row.parent; ancestor; ancestor = ancestor.parent) next.delete(ancestor.key)
        setFolded(next)
        save(foldKey, next)
        return
      }
      if (!row && initialTarget) {
        const root = endpointKey({ cardId: initialTarget.cardId, nodeId: initialTarget.cardId })
        if (root !== request.key && graph.nodes.has(root)) {
          focusAfter.current = { key: root, block: 'center' }
          setPicked(root)
          return
        }
      }
      focusAfter.current = null
      const target = map.current.querySelector('[data-select="' + CSS.escape(request.key) + '"]')
      if (request.networkView) {
        target?.focus({ preventScroll: true })
        displayCamera(request.networkView.camera)
        map.current.closest('.cb-scroll').scrollTop = request.networkView.scrollTop
        return
      }
      if (target) reveal(target)
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: request.block, inline: 'nearest' })
    }, [picked, folded, width])
    useLayoutEffect(() => {
      const control = movingGrip.current
      movingGrip.current = null
      if (control?.isConnected && control.ownerDocument.activeElement === control) {
        reveal(control)
        control.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
    }, [positions])
    useEffect(() => {
      if (!choices) return
      const dialog = menu.current
      if (!dialog) return
      dialog.querySelector('.cb-network-keep')?.focus({ preventScroll: true })
      const outside = e => { if (!dialog.contains(e.target)) setChoices(null) }
      const key = e => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        setChoices(null)
        if (choices.origin?.isConnected) choices.origin.focus({ preventScroll: true })
      }
      document.addEventListener('pointerdown', outside, true)
      document.addEventListener('keydown', key)
      return () => {
        document.removeEventListener('pointerdown', outside, true)
        document.removeEventListener('keydown', key)
      }
    }, [choices])
    useEffect(() => {
      if (pending && unavailable(source)) { setPending(null); setCursor(null); setNotice(tr('networkWriteBlocked')) }
    }, [pending, source, operations, archiveOperations, deletions, supportsEdgeTypes])
    useEffect(() => {
      if (undo && undoCurrent && !canUndo && !controller.isCardBusy(undo.a.cardId) && !controller.isCardBusy(undo.b.cardId)) {
        setUndo(null)
        setNotice(tr('netUndoExpired'))
      }
    }, [operations, undo, undoCurrent, canUndo])
    useLayoutEffect(() => {
      const request = restoreControl
      if (!request) return
      const doc = map.current.ownerDocument
      if (doc.activeElement !== doc.body && doc.activeElement !== request.origin) return
      const next = request.undo && undoButton.current || (request.origin.isConnected && request.origin) || linksButton.current
      next?.focus()
    }, [restoreControl])

    function cancel() {
      setPending(null); setCursor(null); setMotion(null); setNotice(''); setChoices(null)
    }
    async function write(verb, a, b, expectedRev, event, isDirected) {
      if (unavailable(a) || unavailable(b)) { setNotice(tr('networkWriteBlocked')); return }
      const keyboardOrigin = event?.detail === 0 ? event.currentTarget : null
      lastKeyboardAction.current = keyboardOrigin
      let focusUndo = false
      cancel()
      setSelectedEdge(null)
      try {
        const receipt = await controller.changeEdge(verb, a.endpoint, b.endpoint, expectedRev, isDirected)
        if (!live.current || !receipt) return
        if (!receipt.changed) {
          setNotice(tr(verb === 'removeEdge' ? 'netAlreadyRemoved' : 'netExists'))
          return
        }
        setNotice(tr(verb === 'removeEdge' ? 'netRemoved' : 'netAdded') + ' · ' + direction(a, b, isDirected))
        setUndo(verb === 'removeEdge' ? receipt.edge : null)
        focusUndo = verb === 'removeEdge'
      } catch (error) {
        if (live.current) setNotice(error?.message || tr('errGeneric'))
      } finally {
        if (live.current && keyboardOrigin && keyboardOrigin === lastKeyboardAction.current) {
          setRestoreControl({ origin: keyboardOrigin, undo: focusUndo })
        }
      }
    }
    function connect(from, to) {
      const a = graph.nodes.get(from), b = graph.nodes.get(to)
      cancel()
      if (unavailable(a) || unavailable(b)) { setNotice(tr('networkWriteBlocked')); return }
      if (from === to) { setNotice(tr('netChooseDifferent')); return }
      const pair = graph.links.filter(link => link.a === a && link.b === b || link.a === b && link.b === a)
      if (pair.some(link => link.directed !== directed)) {
        setNotice(tr(directed ? 'netTypeConflictDirected' : 'netTypeConflictUndirected'))
        return
      }
      const existing = pair.find(link => !directed || link.a === a)
      if (existing) { setSelectedEdge(existing.edge.id); setNotice(tr('netExists')); return }
      void write('addEdge', a, b, undefined, undefined, directed)
    }
    function start(key) {
      if (unavailable(graph.nodes.get(key))) { setNotice(tr('networkWriteBlocked')); return }
      if (source) { connect(source.key, key); return }
      setPending(key); setCursor(null); setChoices(null); setNotice(''); setSelectedEdge(null)
    }
    function focus(row) {
      cancel()
      const next = new Set(folded)
      for (let parent = row.parent; parent; parent = parent.parent) next.delete(parent.key)
      focusAfter.current = { key: row.key, block: 'nearest' }
      setPicked(row.key); setSelectedEdge(null)
      setFolded(next); save(foldKey, next)
    }
    function toggle(row) {
      cancel()
      const next = new Set(folded)
      if (next.has(row.key)) next.delete(row.key)
      else next.add(row.key)
      setFolded(next); save(foldKey, next)
    }
    function displayCamera(next) {
      camera.current = next
      paintCamera(world.current, zoomLabel.current, next)
    }
    function openSelected(addChild) {
      onOpen(selected.endpoint, addChild, {
        camera: { ...camera.current }, scrollTop: map.current.closest('.cb-scroll').scrollTop, showList, directed,
      })
    }
    function zoom(factor, point) {
      if (!point) {
        const canvas = map.current, box = canvas.getBoundingClientRect(), clip = canvas.closest('.cb-scroll').getBoundingClientRect()
        point = { x: canvas.clientWidth / 2,
          y: (Math.max(box.top, clip.top) + Math.min(box.bottom, clip.bottom)) / 2 - box.top - canvas.clientTop }
      }
      displayCamera(zoomAt(camera.current, point, factor, .25))
    }
    function reveal(control) {
      const bounds = map.current.getBoundingClientRect(), box = control.getBoundingClientRect()
      const dx = box.left < bounds.left ? bounds.left - box.left + 4 : Math.min(0, bounds.right - box.right - 4)
      const dy = box.top < bounds.top ? bounds.top - box.top + 4 : Math.min(0, bounds.bottom - box.bottom - 4)
      if (dx || dy) displayCamera({ ...camera.current, x: camera.current.x + dx, y: camera.current.y + dy })
    }
    function move(id, dx, dy, origin, commit) {
      if (!origin) return
      const point = { x: Math.max(layout.gutter, Math.min(layout.maxX, Math.round(origin.x + dx))),
        y: Math.max(12, Math.round(origin.y + dy)) }
      if (!commit) { setMotion({ id, point }); return }
      const key = (layout.narrow ? 'n/' : 'w/') + id
      setMotion(null)
      setPositions(previous => new Map(previous).set(key, point))
      save(positionKey, readPositions().set(key, point))
    }
    function remove(link, event) {
      return write('removeEdge', link.a, link.b, undefined, event, link.directed)
    }
    function chooseConnection(matches, e) {
      const section = map.current.parentElement.getBoundingClientRect()
      const viewport = map.current.closest('.cb-scroll').getBoundingClientRect()
      const maxHeight = Math.max(96, Math.min(236, viewport.height - 12))
      const anchor = e.target.getBoundingClientRect()
      setChoices({ ids: matches.map(link => link.edge.id), origin: e.target.closest('button'), maxHeight,
        x: Math.max(4, Math.min((e.clientX || anchor.left) - section.left, section.width - 324)),
        y: Math.max(viewport.top - section.top + 4, Math.min((e.clientY || anchor.bottom) - section.top, viewport.bottom - section.top - maxHeight - 4)) })
    }
    function context(e) {
      const key = e.target.closest('[data-network-row]')?.dataset.networkRow
      const row = graph.nodes.get(key)
      let matches = row?.connections || []
      if (!row && e.target.closest('[data-wire]')) {
        const ids = new Set(document.elementsFromPoint(e.clientX, e.clientY).map(el => el.dataset?.wire))
        matches = [...ids].flatMap(id => graph.wires.get(id)?.links || [])
      }
      if (matches.length === 1) void remove(matches[0])
      else if (matches.length > 1) chooseConnection(matches, e)
    }
    handlers.current = {
      displayCamera, zoom,
      pending: () => source?.key, origin: id => layout.boxes.get(id), cancel, connect, move, context,
      preview(key, point) {
        if (key && unavailable(graph.nodes.get(key))) return
        if (key) { setPending(key); setNotice(''); setSelectedEdge(null) }
        setCursor(point)
      },
    }
    function pathFor({ wire, route }) {
      const { start: a, end: b, links } = wire
      if (!route) return null
      const { d } = route
      const emphasized = activeLink ? links.includes(activeLink) : a.key === picked || b.key === picked
      const muted = !emphasized && Boolean(activeLink || picked) || undefined
      return h('g', { key: wire.key, 'data-from': a.key, 'data-to': b.key, 'data-link-count': links.length },
        h('path', { d, className: 'cb-wire', 'data-emphasis': emphasized || undefined,
          'data-muted': muted,
          'data-proxy': wire.proxy || undefined, markerStart: wire.arrowStart ? markerEnd : undefined,
          markerEnd: wire.arrowEnd ? markerEnd : undefined }),
        h('path', { d, className: 'cb-wire-hit', 'data-wire': wire.key, 'data-edge': links[0].edge.id, onClick: e => {
          if (handlers.current.pending()) { cancel(); return }
          if (links.length > 1) { chooseConnection(links, e); return }
          setSelectedEdge(links[0].edge.id); setPicked(null); setNotice('')
        } }))
    }
    function renderCard({ card, rows }) {
      const box = scene.boxes.get(card.id)
      const groupId = cardGroupId(card, groups)
      const group = format.groupLabel(groupId, groups)
      return h('article', { key: card.id, className: 'cb-network-card', 'aria-label': rows[0].title,
        'data-card-id': card.id, 'data-left': box.left || undefined, style: { left: box.x, top: box.y, width: box.width,
          '--cb-net-kind': format.kindColor(groupId) } },
        rows.map(row => {
          const root = row.index === 0
          const linkedTarget = source && row.connections.some(link => link.directed === directed &&
            (link.a === source && link.b === row || !directed && link.b === source && link.a === row))
          const hidden = row.hiddenIn || row.hiddenOut || row.hiddenInside || row.hiddenUndirected
          const counts = hidden ? [[row.hiddenIn, 'netHiddenIn'], [row.hiddenOut, 'netHiddenOut'], [row.hiddenInside, 'netHiddenInside'],
            [row.hiddenUndirected, 'netHiddenUndirected']]
            .filter(([n]) => n).map(([n, label]) => tr(label).replace('{n}', String(n))) : []
          const readOnly = unavailable(row)
          const groupTag = root && h('small', { className: 'cb-net-group', title: readOnly ? tr('networkWriteBlocked') : group },
            readOnly ? tr('networkReadOnly') : group)
          const toggleText = tr(folded.has(row.key) ? 'treeExpand' : 'treeCollapse').replace('{title}', () => row.title)
          const choose = () => source ? connect(source.key, row.key) : focus(row)
          return h('div', { key: row.key, className: 'cb-net-row', 'data-network-row': row.key,
            'data-selected': row.key === picked || undefined, style: { '--cb-depth': Math.min(5, row.depth) } },
            row.hasChildren ? action(folded.has(row.key) ? '▸' : '▾', () => toggle(row), { className: 'cb-net-fold',
              'data-fold': row.key, 'aria-expanded': !folded.has(row.key), 'aria-label': toggleText, title: toggleText,
              'aria-description': hidden ? counts.join(' · ') : undefined }) :
              h('span', { className: 'cb-net-branch', 'aria-hidden': true }, root ? '' : '└'),
            action(row.title, choose, { className: 'cb-net-title', 'data-select': row.key, 'data-grip': root ? card.id : undefined,
              title: root ? tr('netMoveTitle') : nodePath(row), onKeyDown: root ? e => {
                const delta = { ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] }[e.key]
                if (delta) {
                  e.preventDefault()
                  movingGrip.current = e.currentTarget
                  const step = e.shiftKey ? 32 : 8
                  move(card.id, step * delta[0], step * delta[1], box, true)
                }
              } : undefined }),
            hidden ? h('span', { className: 'cb-net-meta' }, groupTag,
              h('small', { className: 'cb-net-count', title: counts.join(' · ') }, counts.map(label => h('span', { key: label }, label)))) : groupTag,
            action(null, () => start(row.key), { className: 'cb-net-port', 'data-port': row.key, disabled: !row.writable,
              'aria-disabled': readOnly || undefined, title: readOnly ? tr('networkWriteBlocked') : undefined,
              'aria-label': tr(!directed ? (!source ? 'netChooseEndpoint' : source === row ? 'netEndpoint' : 'netOtherEndpoint') :
                !source ? 'netStartPort' : source === row ? 'netSourcePort' : 'netEndPort') + ' · ' + nodePath(row) +
                (linkedTarget ? ' · ' + tr('netExists') : ''),
              'aria-pressed': row.key === pending, 'data-existing': linkedTarget || undefined,
              'data-wired': row.connections.length > 0 || undefined }))
        }))
    }
    const wireElements = useMemo(() => routes.map(pathFor), [routes, picked, activeLink])
    const preview = source && cursor ? portPoint(graph.nodes.get(source.representative), scene) : null
    const undoA = undo && graph.nodes.get(endpointKey(undo.a)), undoB = undo && graph.nodes.get(endpointKey(undo.b))
    const chooseLinks = choices && graph.links.filter(link => choices.ids.includes(link.edge.id))
    return h('section', { className: 'cb-network', 'aria-label': tr('treeNetwork') },
      h('style', null, styles),
      h('div', { className: 'cb-network-tools' },
        h('p', null, tr(supportsEdgeTypes ? (directed ? 'netHint' : 'netUndirectedHint') : 'netUpdateHost')),
        h('label', { className: 'cb-net-mode' }, tr('netMode'), h('select', { value: directed ? 'directed' : 'undirected', disabled: !supportsEdgeTypes,
          onChange: e => { cancel(); setDirected(e.target.value === 'directed') } },
        h('option', { value: 'directed' }, tr('netDirected')), h('option', { value: 'undirected' }, tr('netUndirected')))),
        h('div', { className: 'cb-network-zoom' },
          action('−', () => zoom(1 / 1.25), { 'aria-label': tr('canvasZoomOut') }),
          action('100%', () => displayCamera({ x: 0, y: 0, scale: 1 }), { ref: zoomLabel, title: tr('canvasResetZoom'), 'aria-label': tr('canvasResetZoom') }),
          action('+', () => zoom(1.25), { 'aria-label': tr('canvasZoomIn') })),
        action(tr('netLinks') + ' · ' + graph.pairs.size, () => setShowList(!showList), { ref: linksButton, 'aria-expanded': showList })),
      showList && h('div', { className: 'cb-network-links' },
        !graph.links.length && h('p', null, tr('netEmpty')),
        Array.from(graph.pairs.values(), ({ key, a, b, links }) => {
          const single = links.length === 1, oneWay = single && links[0].directed
          const name = single ? direction(a, b, oneWay) : describe(a, b, 'netBothPair')
          return h('div', { key, className: 'cb-network-link', 'data-pair': key, role: 'group', 'aria-label': name },
            action(nodePath(a), () => focus(a), { className: 'cb-link', 'aria-label': tr(oneWay ? 'netSourcePort' : 'netEndpoint') + ' · ' + nodePath(a) }),
            h('span', { 'aria-hidden': true }, single ? (oneWay ? '→' : '—') : '↔'),
            action(nodePath(b), () => focus(b), { className: 'cb-link', 'aria-label': tr(oneWay ? 'netTarget' : 'netEndpoint') + ' · ' + nodePath(b) }),
            action(tr('netRemove'), e => single ? remove(links[0], e) : chooseConnection(links, e), {
              disabled: links.every(linkBusy), 'aria-label': tr('netRemove') + ' · ' + name }))
        })),
      h('div', { ref: map, className: 'cb-network-map', style: { height },
        onFocusCapture: e => { if (e.target.matches(':focus-visible')) reveal(e.target) } },
        h('div', { ref: world, className: 'cb-network-world' },
        h('svg', { className: 'cb-network-wires', 'aria-hidden': true },
          h('defs', null, h('marker', { id: markerId, viewBox: '0 0 10 10', refX: 10, refY: 5,
            markerWidth: 10, markerHeight: 10, markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' },
          h('path', { d: 'M0 0 L10 5 L0 10 L2 5 Z', className: 'cb-wire-arrow' }))),
          wireElements, preview && h('path', { className: 'cb-wire cb-wire-preview', markerEnd: directed ? markerEnd : undefined,
            d: 'M ' + preview.x + ' ' + preview.y + ' L ' + cursor.x + ' ' + cursor.y })),
        graph.boxes.map(renderCard))),
      h('div', { className: 'cb-network-actions' },
        h('p', { role: 'status' }, notice || (source ? tr(directed ? 'netLinking' : 'netUndirectedLinking').replace('{title}', () => nodePath(source)) :
          activeLink ? direction(activeLink.a, activeLink.b, activeLink.directed) : selected ? nodePath(selected) : '')),
        source ? action(tr('cancel'), cancel) : activeLink ? action(tr('netRemove'), e => remove(activeLink, e), { disabled: linkBusy(activeLink) }) :
          selected && h(React.Fragment, null, action(tr('netOpen'), () => openSelected(false)),
            selected.writable && action(tr('treeAddChild'), () => openSelected(true), { disabled: unavailable(selected) })),
        undoA?.writable && undoB?.writable && canUndo && action(tr('undo'), e => write('addEdge', undoA, undoB, undo.rev, e, undo.directed === true),
          { ref: undoButton, disabled: unavailable(undoA) || unavailable(undoB), title: direction(undoA, undoB, undo.directed === true) })),
      selected && h(CardOperationStatus, { card: cards.find(card => card.id === selected.endpoint.cardId) }),
      chooseLinks?.length > 0 && h('section', { ref: menu, role: 'dialog', 'aria-label': tr('netChooseLink'), className: 'cb-network-menu',
        style: { left: choices.x, top: choices.y, maxHeight: choices.maxHeight } },
        h('strong', null, tr('netChooseLink')), chooseLinks.map(link => action(edgeName(link), e => remove(link, e),
          { key: link.edge.id, disabled: linkBusy(link), 'aria-label': direction(link.a, link.b, link.directed) })),
        action(tr('cancel'), () => { setChoices(null); choices.origin?.focus() }, { className: 'cb-btn cb-network-keep' })))
  }
}
