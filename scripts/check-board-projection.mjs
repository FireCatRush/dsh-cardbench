import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { createBoardController } from '../src/client/controller.js'
import { reconcileRead } from '../src/client/board-read.js'
import { activeChildren } from '../src/client/board-tree.js'
import { buildNetwork } from '../src/client/network-model.js'
import { buildCanvasFrames, canvasConnections } from '../src/client/canvas-frames.js'

const ui = createBoardController(null, key => key, {})
const a = { id: 'a', title: 'Sample', status: 'active', rev: 2 }
const b = { ...a, id: 'b', title: 'Autumn' }
const base = { cardId: 'a', kind: 'idea', title: 'Node', rev: 1 }
const branch = { ...base, id: 'branch', parentThreadId: 'a' }
const deep = { ...base, id: 'deep', parentThreadId: 'branch' }
const archived = { ...base, id: 'archived', archivedAt: '2026-12-01' }
const pending = { ...archived, id: 'restoring', pendingAction: 'restore' }
const other = { ...base, id: 'other', cardId: 'b', parentThreadId: 'b' }
const rows = [branch, deep, archived, pending, other]
ui.set({ cards: [a, b], threads: rows })
const tree = ui.getBoardTree(a)
assert.deepEqual(activeChildren(tree.root).map(n => n.id), ['branch', 'restoring'])
const edge = { id: 'cross', a: { cardId: 'a', nodeId: 'deep' }, b: { cardId: 'b', nodeId: 'b' }, directed: true }
for (const folded of [new Set(), new Set(['a/a']), new Set(['a/branch'])]) {
  const net = buildNetwork([a, b], rows, [edge], folded, ui.getBoardTree)
  assert.equal(net.nodes.get('a/deep').node, tree.nodes.get('deep'))
  const wire = [...net.wires.values()][0]
  assert.equal(wire.end.key, 'b/b')
  assert.equal(wire.start.key, [...folded][0] || 'a/deep')
  assert.equal(wire.arrowEnd, true)
  assert.equal(wire.links[0].edge, edge)
}
// A full JSON read after moving a card, and a subsequent edit on the other card.
assert.equal(reconcileRead(structuredClone(rows), rows, rows), rows)
const next = structuredClone(rows)
next.at(-1).title = 'Edited elsewhere'
next.at(-1).rev++
const merged = reconcileRead(next, rows, rows)
ui.set({ threads: merged })
assert.equal(ui.getBoardTree(a), tree)
assert.equal(ui.getBoardTree(b).nodes.get('other').title, 'Edited elsewhere')
assert.notEqual(reconcileRead([{ ...branch, title: 'Restored backup' }], [branch], [branch])[0], branch)
ui.set({ threads: merged.filter(row => row !== branch) })
assert.notEqual(ui.getBoardTree(a), tree)
assert.equal(ui.getBoardTree(a).nodes.get('deep').parent.id, a.id)
const committed = { ...branch, title: 'Saved', rev: 2 }
assert.deepEqual(reconcileRead([branch, deep], [branch, deep], [committed]), [committed])
// Sorting places the archived ancestor after the live sibling. A traversal
// stack based only on depth would put its child inside that sibling's frame.
const oldParent = { ...archived, id: 'z-archived' }
const orphanedBranch = { ...deep, id: 'under-archived', parentThreadId: oldParent.id }
const hierarchy = [branch, deep, oldParent, orphanedBranch, other]
ui.set({ threads: hierarchy })
const draw = (folds = new Map(), focus) =>
  buildCanvasFrames([a,b], hierarchy, [edge], ui.getBoardTree, folds, focus)
const canvas = draw()
assert.equal(canvas.graph.nodes.get('a/under-archived').parent.key, 'a/z-archived')
assert.equal(canvas.graph.nodes.get('a/under-archived').visibleAncestor.key, 'a/a')
assert(canvas.frames.get('a').children.includes(canvas.byKey.get('a/under-archived')))
assert.equal(draw(new Map(), { cardId: 'a', nodeId: 'branch' }).byKey.has('a/under-archived'), false)
const foldedCanvas = draw(new Map([['a/branch', true]]))
const projected = canvasConnections(foldedCanvas, new Set(['a', 'b']))
assert.equal(projected.hidden.get('a/branch')[0].a.key, 'a/deep')
assert.equal(projected.wires[0].arrowEnd, true)
assert.equal(canvasConnections(foldedCanvas, new Set(['a'])).wires.length, 0)

// Edges between endpoints on the same card have the same two stored directions
// as cross-card edges. A fold may put *both* ends on one representative.
const inside = {id:'inside', a:{cardId:'a',nodeId:'branch'}, b:{cardId:'a',nodeId:'deep'}, directed:true, rev:1}
const reverse = {id:'reverse', a:inside.b, b:inside.a, directed:true, rev:3}
const beside = {id:'beside', a:edge.b, b:{cardId:'a',nodeId:'under-archived'}, directed:false, rev:1}
const edges = [inside, reverse, beside, edge, {...inside, id:'old', deleted:true}]
const visibleIds = new Set(['a','b'])
const relations = folds => buildCanvasFrames([a,b], hierarchy, edges, ui.getBoardTree, folds)
const model = relations(new Map())
const project = (key, all = false) => canvasConnections(model, visibleIds, key, all)
assert.deepEqual(project(null).wires, [])
const storedIds = wires => wires.flatMap(wire => wire.links.map(link => link.edge.id)).sort()
assert.deepEqual(storedIds(project('a/deep').wires), ['cross','inside','reverse'])
assert.deepEqual(storedIds(project(null,true).wires), ['beside','cross','inside','reverse'])
const onCard = project('a/branch').wires
assert.equal(onCard.length, 1)
assert(onCard[0].arrowStart && onCard[0].arrowEnd)
const plain = project('a/under-archived').wires
assert.equal(plain.length, 1)
assert(!plain[0].arrowStart && !plain[0].arrowEnd)
const inGroup = canvasConnections(model, new Set(['a']), null, true)
assert.deepEqual(storedIds(inGroup.wires), ['inside','reverse'])
assert.equal(model.graph.links.length, 4, 'Filtering the canvas must preserve every actual endpoint for list navigation')
const foldedRelations = canvasConnections(relations(new Map([['a/branch',true]])), visibleIds, 'a/branch', false)
assert.deepEqual(storedIds(foldedRelations.wires), ['cross'])
assert.deepEqual(foldedRelations.hidden.get('a/branch').map(link => link.edge.id).sort(), ['cross','inside','reverse'])
ui.disposeOperations()
console.log('OK: normalized trees, selected and all relations, filtered cards and folded directions retain real endpoint identities')

if (process.argv.includes('--bench')) {
  const cards = Array.from({ length: 100 }, (_, i) => ({ ...a, id: 'c' + i }))
  const threads = cards.flatMap(card => Array.from({ length: 50 }, (_, j) => ({
    ...base, id: card.id + 'n' + j, cardId: card.id,
    parentThreadId: j % 5 ? card.id + 'n' + (j - 1) : card.id,
  })))
  const edges = cards.map((card, i) => ({
    id: 'e' + i, a: { cardId: card.id, nodeId: card.id + 'n4' },
    b: { cardId: cards[(i + 1) % cards.length].id, nodeId: cards[(i + 1) % cards.length].id }, directed: true,
  }))
  const model = createBoardController(null, key => key, {})
  model.set({ cards, threads, edges })
  const folded = new Set(cards.map(card => card.id + '/' + card.id + 'n0'))
  const input = structuredClone(threads)
  function timed(run) {
    for (let i = 0; i < 5; i++) run()
    const samples = Array.from({ length: 40 }, () => {
      const start = performance.now()
      run()
      return performance.now() - start
    }).sort((x, y) => x - y)
    return { medianMs: +samples[19].toFixed(2), p95Ms: +samples[37].toFixed(2) }
  }
  console.log(JSON.stringify({ node: process.version, samples: 40, cards: cards.length, threads: threads.length, edges: edges.length,
    fullReadReuse: timed(() => reconcileRead(input, threads, threads)),
    projectWithoutCache: timed(() => buildNetwork(cards, threads, edges, folded)),
    projectWithCache: timed(() => buildNetwork(cards, threads, edges, folded, model.getBoardTree)),
  }))
  model.disposeOperations()
}
