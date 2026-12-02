import assert from 'node:assert/strict'
import { cardGroupId } from '../src/shared/groups.js'

/** Run against a fresh board and its storage domain, including pre-group records. */
export async function checkGroups(board, domain) {
  const cards = domain.table('cards')
  const active = await board.createCard({ title: 'Legacy note', kind: 'reference' }, 'agent')
  const archived = await board.createCard({ title: 'Archived note', kind: 'reference' }, 'human')
  await cards.update(active.id, row => ({ ...row, tags: ['external-tag'] }))
  const groupOf = cardId => cardGroupId(board.getCard(cardId).card, board.snapshot().groups)
  assert.equal(Object.hasOwn(cards.get(active.id), 'groupId'), false)
  assert.equal(groupOf(active.id), 'reference')

  const request = { id: 'g-' + '1'.repeat(32), name: 'Field notes' }
  const custom = await board.createGroup(request)
  assert.deepEqual(await board.createGroup(request), custom)
  const conflicts = await Promise.allSettled([board.createGroup({ name: 'Lab' }), board.createGroup({ name: 'ＬＡＢ' })])
  assert.equal(conflicts.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(conflicts.find(result => result.status === 'rejected').reason.code, 'group_name_taken')

  const moved = await board.updateCard(active.id, active.rev, { groupId: custom.id })
  assert.equal(groupOf(active.id), custom.id)
  assert.deepEqual(moved.tags, ['external-tag'])
  const renamed = await board.renameGroup({ id: custom.id, name: 'Readings', ifRev: custom.rev })
  assert.equal(renamed.rev, custom.rev + 1)
  assert.equal(groupOf(active.id), custom.id)
  await assert.rejects(board.renameGroup({ id: custom.id, name: 'Stale name', ifRev: custom.rev }),
    error => error.code === 'stale_revision' && error.details.group.name === 'Readings')
  const rewritten = await board.updateCard(active.id, moved.rev, { body: 'Other producer' })
  assert.equal(rewritten.groupId, custom.id)

  const filed = await board.updateCard(archived.id, archived.rev, { groupId: custom.id })
  const archivedResult = await board.changeCardStatus(archived.id, filed.rev, 'archive')
  assert(archivedResult.ok)
  await assert.rejects(board.updateCard(archived.id, archivedResult.card.rev, { groupId: null }),
    error => error.code === 'invalid_payload')
  await assert.rejects(board.deleteGroup({ id: custom.id, ifRev: custom.rev }), error => error.code === 'stale_revision')
  assert((await board.deleteGroup({ id: custom.id, ifRev: renamed.rev })).deleted)
  assert.equal(groupOf(active.id), null)
  assert.equal(groupOf(archived.id), null)
  assert.equal(cards.get(archived.id).status, 'archived')
  assert.equal(cards.get(active.id).rev, rewritten.rev)
  const restored = await board.changeCardStatus(archived.id, archivedResult.card.rev, 'restore')
  assert(restored.ok)
  assert.equal(groupOf(archived.id), null)
  await assert.rejects(board.updateCard(active.id, rewritten.rev, { groupId: custom.id }), error => error.code === 'group_unavailable')
  const replacement = await board.createGroup({ name: renamed.name })
  assert.notEqual(replacement.id, custom.id)
  assert.equal(groupOf(archived.id), null)

  const reset = await board.updateCard(active.id, rewritten.rev, { kind: 'reference' })
  assert.equal(groupOf(active.id), 'reference')
  await board.deleteGroup({ id: 'reference', ifRev: 1 })
  assert.equal(groupOf(active.id), null)
  const ungrouped = await board.updateCard(active.id, reset.rev, { groupId: null })
  assert.equal(ungrouped.groupId, null)
  console.log('OK: group creation, retries, name collisions, legacy mapping, concurrent edits and archived membership')
}
