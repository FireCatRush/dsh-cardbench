import { endpointKey, nodePath } from '../network-model.js'

/** Edits use actual endpoints and revisions even when a visible path represents several links. */
export function createCanvasRelations({ React, tr, controller }) {
  const h = React.createElement
  const button = (text, click, props) => h('button', { type: 'button', className: 'cb-btn', onClick: click, ...props }, text)

  function useRelations(graph, edges, visibleIds) {
    const supports = controller.useStore(s => s.supportsEdgeTypes)
    controller.useStore(s => s.operations)
    controller.useStore(s => s.archiveOperations)
    controller.useStore(s => s.deletions)
    const [picked, select] = React.useState(null)
    const [all, setAll] = React.useState(true)
    const [directed, setDirected] = React.useState(true)
    const [source, setSource] = React.useState(null)
    const [choices, setChoices] = React.useState(null)
    const [list, setList] = React.useState(null)
    const [notice, setNotice] = React.useState('')
    const [undo, setUndo] = React.useState(null)
    const live = React.useRef(false)
    React.useEffect(() => { live.current = true; return () => { live.current = false } }, [])
    const unavailable = row => !supports || !row?.writable || !controller.mayWriteCard(row.endpoint.cardId, 'addEdge')
    const pending = graph?.nodes.get(source)
    const undoA = undo && graph?.nodes.get(endpointKey(undo.a)), undoB = undo && graph?.nodes.get(endpointKey(undo.b))
    const canUndo = undo && !unavailable(undoA) && !unavailable(undoB) &&
      edges.some(edge => edge.id === undo.id && edge.deleted && edge.rev === undo.rev) &&
      !graph.links.some(link => link.directed !== (undo.directed === true) &&
        (link.a === undoA && link.b === undoB || link.a === undoB && link.b === undoA))
    const undoNotice = canUndo && (tr('netRemoved') + ' · ' + undoA.title + (undo.directed ? ' → ' : ' — ') + undoB.title)
    // A position write briefly locks the card. It does not change the chosen endpoint.
    const blocked = Boolean(source && (!supports || !pending?.writable || !visibleIds.has(pending.endpoint.cardId)))
    React.useEffect(() => {
      if (blocked) { setSource(null); setChoices(null); setNotice(tr('networkWriteBlocked')) }
    }, [blocked])

    async function write(verb, a, b, revision, type) {
      setSource(null)
      if (unavailable(a) || unavailable(b)) { setNotice(tr('networkWriteBlocked')); return }
      try {
        const receipt = await controller.changeEdge(verb, a.endpoint, b.endpoint, revision, type)
        if (!live.current || !receipt) return
        const removed = verb === 'removeEdge'
        const result = tr(removed ? (receipt.changed ? 'netRemoved' : 'netAlreadyRemoved') : (receipt.changed ? 'netAdded' : 'netExists'))
        const message = result + ' · ' + a.title + (type ? ' → ' : ' — ') + b.title
        setNotice('')
        if (!removed || !receipt.changed) controller.showToast(message)
        if (receipt.changed) setUndo(removed ? receipt.edge : null)
      } catch (error) { if (live.current) setNotice(error?.message || tr('errGeneric')) }
    }
    function connect(from, to) {
      const a = graph?.nodes.get(from), b = graph?.nodes.get(to)
      setSource(null)
      select(from)
      if (unavailable(a) || unavailable(b) || !visibleIds.has(a.endpoint.cardId) || !visibleIds.has(b.endpoint.cardId)) {
        setNotice(tr('networkWriteBlocked')); return
      }
      if (a === b) { setNotice(''); return }
      void write('addEdge', a, b, undefined, directed)
    }
    function start(row) {
      if (source) { connect(source, row.key); return }
      if (unavailable(row)) { setNotice(tr('networkWriteBlocked')); return }
      select(row.key); setSource(row.key); setNotice(''); setList(null)
    }
    function finishPorts(from, ports) {
      const keys = ports.map(p => p.dataset.port)
      if (keys.length > 1) { setChoices({ from, keys }); return }
      if (keys.length === 1) { choosePort(from, keys[0]); return }
      setSource(null); setNotice(tr('netMissedPort'))
    }
    function choosePort(from, key) {
      setChoices(null)
      const row = graph?.nodes.get(key)
      if (unavailable(row) || !visibleIds.has(row.endpoint.cardId)) {
        setSource(null); setNotice(tr('networkWriteBlocked')); return
      }
      if (from) connect(from,key)
      else start(row)
    }
    function pick(key) { select(key); setSource(null); setNotice('') }
    function show(links) {
      setSource(null); setNotice('')
      setList(links ? links.map(link => link.edge.id) : 'all')
    }
    function restore(view) {
      setAll(view.all !== false); setDirected(view.directed !== false)
      setList(view.list ?? null); setSource(null); setNotice('')
    }
    return { picked, pick, all, setAll, directed, setDirected, source, pending, start, connect, supports, unavailable,
      choices, choosePort, finishPorts,
      cancel: () => { setSource(null); setChoices(null); setNotice('') }, list, show, close: () => setList(null), notice: notice || undoNotice, canUndo,
      remove: link => write('removeEdge', link.a, link.b, link.edge.rev, link.directed),
      undo: () => write('addEdge', undoA, undoB, undo.rev, undo.directed === true), restore }
  }

  function RelationList({ graph, editing, locate, dismiss }) {
    const ref = React.useRef(null)
    React.useLayoutEffect(() => { ref.current.querySelector('button')?.focus({ preventScroll: true }) }, [])
    const ids = editing.list === 'all' ? null : new Set(editing.list)
    const links = ids ? graph.links.filter(link => ids.has(link.edge.id)) : graph.links
    return h('section', { className: 'cb-canvas-proxies', ref, role: 'dialog', 'aria-label': tr('netLinks'),
      'data-native-wheel': '', onKeyDown(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss() }
      } }, h('header', null, h('strong', null, tr('netLinks') + ' · ' + links.length),
        button('×', dismiss, { className: 'cb-icon-btn', 'aria-label': tr('close') })),
      !links.length && h('p', null, tr('netEmpty')),
      links.map(link => {
        const { edge, a, b, directed } = link
        const from = nodePath(a), to = nodePath(b)
        const description = from + (directed ? ' → ' : ' — ') + to
        return h('div', { key: edge.id, className: 'cb-canvas-pair', 'data-edge': edge.id, role: 'group', 'aria-label': description },
          button(from, () => locate(a), { 'data-canvas-locate': a.key }),
          h('span', { 'aria-hidden': true }, directed ? '→' : '—'),
          button(to, () => locate(b), { 'data-canvas-locate': b.key }),
          button(tr('netRemove'), () => editing.remove(link), { 'data-canvas-remove': edge.id,
            'aria-label': tr('netRemove') + ' · ' + description, disabled: editing.unavailable(a) || editing.unavailable(b) }))
      }))
  }
  function PortChoices({ graph, editing }) {
    const dialog = React.useRef(null)
    React.useLayoutEffect(() => {
      const el = dialog.current
      el.showModal()
      return () => el.close()
    }, [])
    return h('dialog', { ref:dialog, className:'cb-port-choices', 'aria-label':tr('netChoosePort'),
      onCancel:e => { e.preventDefault(); editing.cancel() } },
      h('strong', null, tr('netChoosePort')),
      editing.choices.keys.map(key => {
        const row = graph.nodes.get(key)
        return row && button(nodePath(row), () => editing.choosePort(editing.choices.from, key),
          { key, 'data-port-choice':key, title:key, disabled:editing.unavailable(row) })
      }), button(tr('cancel'), editing.cancel))
  }
  return { useRelations, RelationList, PortChoices }
}
