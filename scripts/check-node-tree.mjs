import assert from 'node:assert/strict'
import { buildNodeTree, cardRoot, nodePath, walkSubtree } from '../src/shared/node-tree.js'
import { buildNetwork, nodePath as networkPath } from '../src/client/network-model.js'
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

const edges = [
  { id:'cross', a:{cardId:card.id,nodeId:leaf.id}, b:{cardId:other.id,nodeId:other.id}, rev:1 },
  { id:'reverse', a:{cardId:card.id,nodeId:leaf.id}, b:{cardId:card.id,nodeId:card.id}, rev:1 },
]
const graph = buildNetwork([card,other], records, edges, new Set([card.id + '/' + branch.id]))
assert.equal(graph.links.length, 2)
const leafRow = graph.nodes.get(card.id + '/' + leaf.id)
assert.equal(leafRow.representative, card.id + '/' + branch.id)
assert.equal(networkPath(leafRow), 'Renamed root › branch › leaf')
const keptRow = graph.nodes.get(card.id + '/' + kept.id)
assert.equal(networkPath(keptRow), 'Renamed root › archived › kept')
assert.equal(keptRow.depth, nodes.get(kept.id).depth)
assert.equal(graph.nodes.get(card.id + '/' + card.id).node.card, card)
const archivedRoot = { ...binding, sessionId:null, archivedAt:created }
const promotedGraph = buildNetwork([card], [archivedRoot,archived,kept], [], new Set())
assert.equal(promotedGraph.nodes.get(card.id + '/' + card.id).writable, false)
assert.equal(promotedGraph.nodes.get(card.id + '/' + kept.id).writable, true)
assert.equal(promotedGraph.nodes.get(card.id + '/' + card.id).node.thread, archivedRoot)

const deepRows = []
for (let i = 0; i < 12000; i++) deepRows.push(row(String(i), {parentThreadId:i ? String(i-1) : card.id}))
const deep = buildNodeTree(card, deepRows)
assert.equal(deep.nodes.get('11999').depth, deepRows.length)
assert.equal([...walkSubtree(deep.root)].length, deepRows.length + 1)
console.log('OK: card root, stable parent paths, legacy forks, orphan/cycle repair, graph projection and deep subtrees')
