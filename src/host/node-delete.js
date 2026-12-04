import { buildDeletion, deletionHash, retainedSessions, retiredNodeKey, retiredOperationKey } from './node-delete-plan.js'
import { assertSessionDeletionReady, deleteExclusiveSession } from './session-delete.js'
import { requireId } from './records.js'
import { BoardError, invalid } from './errors.js'

function request(input) {
  const cardId = requireId(input?.cardId), nodeId = requireId(input?.nodeId)
  if (!['node', 'subtree'].includes(input.mode)) invalid('choose node or subtree deletion')
  return { cardId, nodeId, mode: input.mode }
}

function unfinished(job, message, reason) {
  return new BoardError(409, 'node_delete_pending', { message, ...(reason ? { reason } : {}), plan: { ...job.view, pending: true } })
}

/** A journal contains the approved native identities and exact local writes. Every step is replayable. */
export function nodeDeletion(ctx, domain, lock) {
  const jobs = domain.table('deletions')
  const retired = domain.table('retired')
  const pending = () => Array.from(jobs?.entries() ?? [], ([, job]) => job)
  const same = (view, input) => view.cardId === input.cardId && view.nodeId === input.nodeId && view.mode === input.mode
  const writesCard = (job, id) => job.view.cardId === id || job.promotedCardIds.includes(id)
  function guard(key) {
    const job = pending().find(job => writesCard(job, key))
    if (job) {
      throw unfinished(job, 'Finish permanent deletion before changing this card.')
    }
  }
  const isRetiredNode = id => Boolean(retired?.get(retiredNodeKey(id)))
  function guardNode(id) {
    if (isRetiredNode(id)) invalid('this node ID has been permanently deleted')
  }
  function guardOperation(cardId, operationId) {
    if (typeof operationId !== 'string') return
    if (!retired?.get(retiredOperationKey(cardId, operationId))) {
      // Older receipts lack the owning card. Only an existing operation on this
      // card can safely proceed when an unscoped receipt matches.
      if (!retired?.get(deletionHash(['discussion', operationId]))) return
      const card = domain.table('cards').get(cardId)
      if (card?.pendingDiscussion?.operationId === operationId || card?.dismissedDiscussionIds?.includes(operationId)) return
      for (const [, thread] of domain.table('threads').entries()) {
        if (thread.cardId === cardId && thread.operationId === operationId) return
      }
    }
    invalid('the discussion created by this operation was permanently deleted')
  }
  async function prepare(target) {
    const active = pending()
    for (const job of active) {
      if (same(job.view, target)) return { job, started: true }
      if (writesCard(job, target.cardId) || job.edgeCards.includes(target.cardId)) {
        throw unfinished(job, 'Finish the deletion that changes this card or its relations first.')
      }
    }
    const job = await buildDeletion(ctx, domain, target)
    const conflict = active.find(other =>
      [...job.promotedCardIds, ...job.edgeCards].some(id => writesCard(other, id)) ||
      job.sessions.some(id => other.sessions.includes(id)))
    if (conflict) throw unfinished(conflict, 'Finish the deletion involving the same cards or sessions first.')
    return { job, started: false }
  }
  async function planNodeDeletion(input) {
    const target = request(input)
    return lock(target.cardId, () => lock('!delete', async () => {
      const { job, started } = await prepare(target)
      return started ? { ...job.view, pending: true } : job.view
    }))
  }
  async function finish(job) {
    const { view, retired: keys, puts, removes, deletedNodeIds, promotedCardIds } = job
    if (job.phase === 'native') {
      const retained = retainedSessions(domain.table('cards'), domain.table('threads'), new Set(deletedNodeIds))
      try {
        for (const target of job.native) {
          if (!retained.has(target.sessionId)) await deleteExclusiveSession(ctx, target)
        }
      } catch (error) {
        if (error?.code !== 'node_delete_session_changed') throw error
        // A fresh preview rechecks the changed identity, its project and any
        // previously erased sessions. The original cards and nodes are still intact.
        await jobs.delete(view.cardId)
        throw new BoardError(409, 'stale_revision', { reason: error.code, message: 'The session changed. Review the deletion again.' })
      }
      await jobs.put(view.cardId, { ...job, phase: 'local' })
    }
    // Reserve client-generated identities before removing the original row. A late
    // createNode or discussion retry cannot reconstruct a deleted node after a restart.
    for (const key of keys) await retired.put(key, { token: view.token })
    for (const [name, records] of Object.entries(puts)) {
      const table = domain.table(name)
      for (const row of records) await table.put(row.id, row)
    }
    for (const name of ['edges', 'positions', 'threads', 'cards']) {
      const keys = removes[name]
      if (keys.length) await domain.table(name).deleteMany(keys)
    }
    await jobs.delete(view.cardId)
    return { cardId: view.cardId, nodeId: view.nodeId, deletedCard: view.cardId === view.nodeId,
      deletedNodeIds, promotedCardIds }
  }
  async function deleteNode(input) {
    const target = request(input)
    if (typeof input.token !== 'string' || !/^[0-9a-f]{64}$/.test(input.token)) invalid('a deletion preview token is required')
    return lock(target.cardId, async () => {
      const receipt = deletionHash(['receipt', target.cardId, target.nodeId, target.mode, input.token])
      // This receipt is written before local removal completes. A different
      // active token means that the earlier job has already left its journal.
      if (jobs.get(target.cardId)?.view.token !== input.token && retired.get(receipt)?.token === input.token) {
        return { ...target, deletedCard: target.cardId === target.nodeId, deletedNodeIds: [], promotedCardIds: [], alreadyDeleted: true }
      }
      const job = await lock('!delete', async () => {
        const { job, started } = await prepare(target)
        if (started) {
          if (job.view.token !== input.token) throw unfinished(job, 'Retry the confirmed deletion.')
          return job
        }
        if (job.view.token !== input.token) {
          throw new BoardError(409, 'stale_revision', { plan: job.view, message: 'The affected nodes or relations changed. Review the new deletion plan.' })
        }
        // A currently busy session should leave the board unchanged and editable.
        // Native deletion checks again under the host's write lease.
        for (const target of job.native) await assertSessionDeletionReady(ctx, target)
        job.retired.push(receipt)
        job.phase = 'native'
        await jobs.put(target.cardId, job)
        return job
      })
      try {
        return await finish(job)
      } catch (error) {
        if (error?.code === 'stale_revision') throw error
        throw unfinished(job, error?.message || 'Permanent deletion was interrupted. Retry to finish.', error?.code)
      }
    })
  }
  return { planNodeDeletion, deleteNode, guard, guardNode, guardOperation, isRetiredNode,
    hasPending: () => (jobs?.size ?? pending().length) > 0,
    pending: () => pending().map(job => ({ ...job.view, pending: true })) }
}
