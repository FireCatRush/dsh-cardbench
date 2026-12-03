import assert from 'node:assert/strict'
import { buildNodeTree, cardRoot, nodePath, walkSubtree } from '../src/shared/node-tree.js'
import { buildNetwork, nodePath as networkPath } from '../src/client/network-model.js'
import { canvasConnections } from '../src/client/canvas-frames.js'
import { wireRoute } from '../src/client/network-routing.js'
import { nodeLineage } from '../src/host/tree.js'

const card = { id: 'card', title: 'Renamed root', body: 'Content', groupId: 'research', status: 'active' }
const other = { id: 'other', title: 'Other', status: 'active' }
const created = '2026-12-01T12:00:00.000Z'
const row = (id, fields) => ({ id, cardId: card.id, kind: 'idea', title: id, createdAt: created, ...fields })
const binding = row(card.id, { kind: 'root', title: 'Older title', sessionId: 's0' })
const branch = row('branch', { kind: 'discussion', parentSessionId: 's0', sessionId: 's1' })
const leaf = row('leaf', { kind: 'discussion', parentSessionId: 's1', sessionId: 's2' })
const orphan = row('orphan', { parentThreadId: 'gone' })
const cycle1 = row('a', { parentThreadId: 'b' })
const cycle2 = row('b', { parentThreadId: 'a' })
const self = row('self', { parentThreadId: 'self' })
const foreign = row('foreign', { cardId: other.id, parentThreadId: other.id })
const foreignChild = row('bad-parent', { parentThreadId: foreign.id })
const kept = row('kept', { parentThreadId: 'archived' })
const archived = row('archived', { parentThreadId: card.id, archivedAt: created })
const records = [cycle2, self, leaf, foreign, branch, binding, kept, orphan, foreignChild, archived, cycle1]
const { root, nodes } = buildNodeTree(card, records)
const ids = sequence => [...sequence].map(node => node.id)
assert.equal(root.card, card)
assert.equal(root.thread, binding)
assert.equal(root.title, card.title)
assert.equal(cardRoot(card, binding).thread, root.thread)
assert.equal(root.children.some(node => node.id === root.id), false)
assert.equal(buildNodeTree(card, []).root.thread, null)
assert.equal(nodes.has(foreign.id), false)
assert.deepEqual(ids(nodePath(nodes.get(leaf.id))), [card.id, branch.id, leaf.id])
assert.equal(nodes.get(leaf.id).depth, 2)
assert.equal(nodes.get(orphan.id).parent, root)
assert.equal(nodes.get(orphan.id).parentIssue, 'missing')
assert.equal(nodes.get(cycle1.id).parentIssue, 'cycle')
assert.equal(nodes.get(self.id).parentIssue, 'cycle')
assert.equal(new Set(walkSubtree(root)).size, nodes.size)
assert.deepEqual(ids(walkSubtree(root)), ids(walkSubtree(buildNodeTree(card, [...records].reverse()).root)))
assert.deepEqual(ids(walkSubtree(nodes.get(branch.id), new Set([branch.id]))), [branch.id])

const table = new Map(records.map(record => [record.id,record]))
assert.deepEqual(ids(nodeLineage(table, card, leaf.id)), [leaf.id,branch.id,card.id])
assert.deepEqual(ids(nodeLineage(new Map(), card, card.id)), [card.id])
assert.throws(() => nodeLineage(table, card, orphan.id), {code:'not_found'})
assert.throws(() => nodeLineage(table, card, foreignChild.id), {code:'invalid_payload'})
assert.throws(() => nodeLineage(table, card, cycle2.id), {code:'invalid_payload'})
const shared = row('shared', {kind:'discussion',sessionId:branch.sessionId})
for (const source of [[binding,branch,shared,leaf], [shared,binding,leaf,branch]]) {
  const legacy = buildNodeTree(card, source).nodes.get(leaf.id)
  assert.equal(legacy.parent.id, card.id)
  assert.equal(legacy.parentIssue, 'ambiguousSession')
  assert.throws(() => nodeLineage(new Map(source.map(node => [node.id,node])), card, leaf.id), {code:'invalid_payload'})
}
const keyedReads = { get: id => table.get(id), entries() { throw Error('direct parent IDs need no table scan') } }
assert.deepEqual(ids(nodeLineage(keyedReads, card, kept.id)), [kept.id,archived.id,card.id])

const leafEnd = {cardId:card.id,nodeId:leaf.id}, otherRoot = {cardId:other.id,nodeId:other.id}
const edges = [
  { id:'cross', a:leafEnd, b:otherRoot, directed:true, rev:1 },
  { id:'back', a:otherRoot, b:leafEnd, directed:true, rev:3 },
  { id:'to-root', a:leafEnd, b:{cardId:card.id,nodeId:card.id}, directed:true, rev:1 },
]
function project(cards, threads, edges, folds) {
  const graph = buildNetwork(cards, edges, folds, card => buildNodeTree(card, threads))
  const visibleIds = new Set(cards.map(card => card.id))
  const byKey = new Map(graph.boxes.flatMap(box => box.rows.map(row => [row.key, row])))
  return { ...graph, ...canvasConnections({ graph, byKey }, visibleIds) }
}
const graph = project([card,other], records, edges, new Set([card.id + '/' + branch.id]))
assert.equal(graph.links.length, 3)
const outgoing = graph.links.find(link => link.edge.id === 'cross')
const incoming = graph.links.find(link => link.edge.id === 'back')
assert.equal(outgoing.a, incoming.b)
assert.equal(outgoing.b, incoming.a)
const leafRow = graph.nodes.get(card.id + '/' + leaf.id)
assert.equal(leafRow.representative, card.id + '/' + branch.id)
assert.equal(networkPath(leafRow), 'Renamed root › branch › leaf')
const keptRow = graph.nodes.get(card.id + '/' + kept.id)
assert.equal(networkPath(keptRow), 'Renamed root › archived › kept')
assert.equal(keptRow.depth, nodes.get(kept.id).depth)
assert.equal(graph.nodes.get(card.id + '/' + card.id).node.card, card)
const archivedRoot = { ...binding, sessionId:null, archivedAt:created }
const promotedGraph = project([card], [archivedRoot,archived,kept], [], new Set())
assert.equal(promotedGraph.nodes.get(card.id + '/' + card.id).writable, false)
assert.equal(promotedGraph.nodes.get(card.id + '/' + kept.id).writable, true)
assert.equal(promotedGraph.nodes.get(card.id + '/' + card.id).node.thread, archivedRoot)

// Folded menus and link lists use the same real endpoint names as the canvas.
const twinCards = [card, other].map(record => ({ ...record, title:'Topic' }))
const twinBranches = ['draft-a1234','draft-b1234'].map(id => row(id, {title:'Plan',parentThreadId:card.id}))
const twinLeaves = twinBranches.map(parent => row('leaf-' + parent.id, {title:'Result',parentThreadId:parent.id}))
const literal = row('literal', {title:'[#a1234] Plan',parentThreadId:card.id})
const twinRows = [...twinBranches, ...twinLeaves, literal, row('other-leaf', {title:'Result', cardId:other.id})]
const ends = twinLeaves.map(leaf => ({cardId:leaf.cardId,nodeId:leaf.id}))
const twinEdges = [{id:'forward',a:ends[0],b:ends[1],directed:true}, {id:'reverse',a:ends[1],b:ends[0],directed:true}]
const twinGraph = project(twinCards, twinRows, twinEdges, new Set(['card/card']))
const openTwins = project([...twinCards].reverse(), [...twinRows].reverse(), twinEdges, new Set())
const twinNode = id => twinGraph.nodes.get(card.id + '/' + id)
assert.notEqual(twinNode(card.id).title, twinGraph.nodes.get('other/other').title)
assert.equal(new Set([...twinBranches,literal].map(node => twinNode(node.id).title)).size, 3)
assert.equal(twinNode(literal.id).title, literal.title)
for (const [key,node] of twinGraph.nodes) assert.equal(networkPath(node), networkPath(openTwins.nodes.get(key)))
for (const [i,leaf] of twinLeaves.entries()) {
  assert.equal(twinNode(leaf.id).title, 'Result')
  assert.equal(networkPath(twinNode(leaf.id)), [twinNode(card.id).title,twinNode(twinBranches[i].id).title,'Result'].join(' › '))
}
const directions = twinGraph.hidden.get('card/card').map(link => networkPath(link.a) + ' → ' + networkPath(link.b))
assert.equal(new Set(directions).size, 2)

assert.equal(openTwins.pairs.size, 1)
const twoWay = [...openTwins.wires.values()][0]
assert.equal(openTwins.wires.length, 1)
assert.deepEqual([twoWay.arrowStart, twoWay.arrowEnd, twoWay.links.length], [true, true, 2])
assert.equal(twinGraph.pairs.size, 1)
assert.equal(twinGraph.wires.length, 0)
assert.equal(twinGraph.hidden.get('card/card').length, 2)
const outside = { cardId: other.id, nodeId: other.id }
const joined = project(twinCards, twinRows, [
  { id: 'out', a: ends[0], b: outside, directed: true },
  { id: 'plain', a: outside, b: ends[1], directed: false },
], new Set(['card/card']))
assert.equal(joined.pairs.size, 2)
const proxy = [...joined.wires.values()][0]
assert.equal(joined.wires.length, 1)
assert.deepEqual([proxy.links.length, proxy.arrowStart, proxy.arrowEnd, proxy.proxy], [2, false, true, true])
assert.deepEqual(joined.hidden.get('card/card').map(link => link.edge.id), ['out', 'plain'])
const plain = project(twinCards, twinRows, [{id:'plain', a:outside, b:ends[1], directed:false}], new Set())
const plainWire = [...plain.wires.values()][0]
assert.deepEqual([plainWire.arrowStart, plainWire.arrowEnd], [false, false])
const legacy = project(twinCards, twinRows, [{id:'old', a:outside, b:ends[1]}], new Set())
assert.deepEqual([...legacy.wires.values()].map(w => [w.arrowStart, w.arrowEnd]), [[false, false]])

// Inspect the SVG segments generated for exposed ports. Paths must still
// reach both boxes, even where a fixed-length lead or a single detour crosses one.
function checkRoute(boxes, p, q, both = false) {
  const route = wireRoute(p, q, { boxes: new Map(boxes.entries()), narrow: false }, 0, both, true)
  assert.ok(route)
  const parts = route.d.split(' ')
  const point = () => ({ x: Number(parts.shift()), y: Number(parts.shift()) })
  let start
  while (parts.length) {
    const command = parts.shift()
    if (command === 'M') { start = point(); continue }
    const controls = [start]
    for (let i = 0; i < ({L:1, Q:2, C:3})[command]; i++) controls.push(point())
    assert.ok(controls.length > 1)
    for (let i = 0; i <= 100; i++) {
      const t = i / 100
      let level = controls
      while (level.length > 1) level = level.slice(1).map((b, j) => ({
        x: level[j].x * (1-t) + b.x * t, y: level[j].y * (1-t) + b.y * t,
      }))
      const { x, y } = level[0]
      assert.ok(!boxes.some(b => x > b.x + .01 && x < b.x + b.width - .01 && y > b.y + .01 && y < b.y + b.height - .01))
    }
    start = controls.at(-1)
  }
  assert.ok(Math.hypot(start.x - q.x, start.y - q.y) <= 8)
}
const rect = (x,y,width,height) => ({x,y,width,height})
checkRoute([rect(40,60,180,200), rect(234,56,180,200)], {x:220,y:84,side:1}, {x:234,y:194,side:-1}, true)
checkRoute([rect(60,130,160,96), rect(570,145,160,96), rect(210,50,110,76), rect(206,230,110,70),
  rect(345,60,120,215)], {x:220,y:154,side:1}, {x:570,y:169,side:-1})
// Nonaligned distant cards formerly introduced a Cartesian product of axes for
// this one long path. Each corridor now keeps only neighboring free intervals.
const crowdedBottom = 700 + 140 * 130
const crowded = [[150,80], [800,crowdedBottom], [580,75], [430,crowdedBottom-5], [355,300], [593,300],
  ...Array.from({length:140}, (_, i) => [48 + i * 13 % 220, 410 + i * 130])].map(([x,y]) => rect(x,y,238,92))
checkRoute(crowded, {x:388,y:104,side:1}, {x:800,y:crowdedBottom+24,side:-1})

const deepRows = []
for (let i = 0; i < 12000; i++) deepRows.push(row(String(i), {parentThreadId:i ? String(i-1) : card.id}))
const deep = buildNodeTree(card, deepRows)
assert.equal(deep.nodes.get('11999').depth, deepRows.length)
assert.equal([...walkSubtree(deep.root)].length, deepRows.length + 1)
const foldedDeep = project([card], deepRows, [], new Set(['card/card']))
assert.equal(foldedDeep.boxes[0].rows.length, 1)
assert.equal(networkPath(foldedDeep.nodes.get('card/11999')).split(' › ').length, deepRows.length + 1)
console.log('OK: card root, stable parent paths, legacy forks, orphan/cycle repair, distinct graph paths and deep subtrees')
