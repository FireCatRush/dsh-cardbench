import { KINDS } from './protocol.js'

export const DEFAULT_GROUPS = KINDS.map(id => ({ id, name: null, rev: 1, deleted: false }))
export const ALL_GROUPS = '*'
export const MAX_GROUP_NAME = 64

// A board snapshot replaces the group array on change. Reuse its lookup while
// filtering, counting and drawing cards, including cards from older versions.
const indexes = new WeakMap()
export function findActiveGroup(groups, id) {
  let index = indexes.get(groups)
  if (!index) {
    index = new Map(groups.filter(row => !row.deleted).map(row => [row.id, row]))
    indexes.set(groups, index)
  }
  return index.get(id)
}

/** A missing field is a legacy card. Explicit null and deleted groups resolve to ungrouped. */
export function cardGroupId(card, groups) {
  const id = card.groupId === undefined ? card.kind : card.groupId
  return findActiveGroup(groups, id)?.id ?? null
}
