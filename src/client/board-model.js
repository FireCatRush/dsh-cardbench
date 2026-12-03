import { buildNodeTree } from '../shared/node-tree.js'

const empty = Object.freeze([])

/** Derive outlines and discussion lists from the same Host rows in every layout. */
export function createBoardModel(getSnapshot) {
  let cards
  let cardsById
  let threads
  let nodesByCard = new Map()
  const outlines = new WeakMap()
  const discussions = new WeakMap()

  function findCard(id) {
    const rows = getSnapshot().cards
    if (cards !== rows) {
      cardsById = new Map(rows.map(card => [card.id, card]))
      cards = rows
    }
    return cardsById.get(id) ?? null
  }

  function getNodesFor(cardId) {
    const rows = getSnapshot().threads
    if (threads !== rows) {
      const next = new Map()
      for (const row of rows) {
        if (!next.has(row.cardId)) next.set(row.cardId, [])
        next.get(row.cardId).push(row)
      }
      for (const [id, nodes] of next) {
        const previous = nodesByCard.get(id)
        if (previous?.length === nodes.length && nodes.every((node, i) => node === previous[i])) {
          next.set(id, previous)
        }
      }
      nodesByCard = next
      threads = rows
    }
    return nodesByCard.get(cardId) ?? empty
  }

  function getThreadsFor(cardId) {
    const nodes = getNodesFor(cardId)
    if (!discussions.has(nodes)) discussions.set(nodes, nodes.filter(thread => thread.sessionId))
    return discussions.get(nodes)
  }

  function getBoardTree(card, rows = getNodesFor(card.id)) {
    const cached = outlines.get(card)
    if (cached?.rows === rows) return cached.tree
    const tree = buildNodeTree(card, rows)
    outlines.set(card, { rows, tree })
    return tree
  }
  return { findCard, getNodesFor, getThreadsFor, getBoardTree }
}
