import { DOMAIN, ERRORS, KINDS } from '../shared/protocol.js'
import { pendingThreadAction } from '../shared/thread-status.js'
import { checkRevision, BoardError, invalid } from './errors.js'
import { editCard, newCard, normalizeThreadTitle, requireId, requireIfRev } from './records.js'
import { restoreExternalSession, syncCardStatus, syncThreadStatus } from './archive.js'
import { startDiscussion } from './discussions.js'
import { renameNativeSession } from './session-start.js'
import { recoveryRequired } from './discussion-journal.js'
import { addIdea, assertUnusedIdentity, writableCard } from './tree.js'
import { readLatestTurn } from './turn-history.js'
import { snapshotBlock, writeBlock } from './blocks.js'
import { groupDirectory } from './groups.js'
import { createCanvas } from './canvas.js'
import { nodeDeletion } from './node-delete.js'
import { migrateRelations } from './directed-edges.js'
import { changeCounter } from './board-changes.js'

function byUpdatedAtDesc(a, b) {
  if (a.updatedAt === b.updatedAt) return a.id < b.id ? 1 : -1
  return a.updatedAt < b.updatedAt ? 1 : -1
}

function byCreatedAtDesc(a, b) {
  if (a.createdAt === b.createdAt) return a.id < b.id ? 1 : -1
  return a.createdAt < b.createdAt ? 1 : -1
}

function rows(table) {
  return [...table.entries()].map(([, record]) => record)
}

/** Open an existing domain for reading and writing, including interrupted edge upgrades. */
export async function openBoard(ctx, domain) {
  await migrateRelations(domain)
  return createBoard(ctx, domain)
}

/**
 * Bind card operations to one fresh or already migrated domain. Create once per plugin
 * instance so HTTP requests and Agent calls share the discussion/archive queue.
 * Edits and archive operations require the revision returned by a previous read.
 */
export function createBoard(ctx, domain) {
  const cards = domain.table(DOMAIN.table)
  const threads = domain.table(DOMAIN.threads)
  const operations = new Map()
  const archiveOperations = new Set()
  const archiveActivity = changeCounter()
  const deletion = nodeDeletion(ctx, domain, serial)
  const groups = groupDirectory(domain, withLock)
  const canvas = createCanvas(domain, cards, threads, withLock)
  let lastCardOrder = 0
  for (const [, card] of cards.entries()) lastCardOrder = Math.max(lastCardOrder, card.order)

  async function serial(key, operation) {
    const previous = operations.get(key) ?? Promise.resolve()
    const running = previous.then(operation, operation)
    operations.set(key, running)
    try {
      return await running
    } finally {
      if (operations.get(key) === running) operations.delete(key)
    }
  }

  function withLock(key, operation) {
    return serial(key, () => {
      deletion.guard(key)
      return operation()
    })
  }

  function changeBlock(mode, input) {
    const id = requireId(input?.id)
    const ifRev = mode === 'replace' || input.ifRev !== undefined ? requireIfRev(input.ifRev) : undefined
    const block = snapshotBlock(input.block)
    return withLock(id, () => writeBlock(cards, id, block, ifRev, mode))
  }

  // Register before the queued work gets its turn. Readers can distinguish a
  // live request from a durable pendingAction left by a stopped or failed one.
  function trackArchive(target, completion) {
    archiveOperations.add(target)
    archiveActivity.changed()
    return completion.finally(() => {
      archiveOperations.delete(target)
      archiveActivity.changed()
    })
  }

  function withThread(id, ifRev, operation, archiveVerb) {
    const thread = threads.get(id)
    if (!thread) throw new BoardError(404, ERRORS.notFound)
    const completion = withLock(thread.cardId, async () => {
      const current = threads.get(id)
      if (!current || current.cardId !== thread.cardId) throw new BoardError(404, ERRORS.notFound)
      checkRevision(current, ifRev, 'thread')
      return operation(current)
    })
    return archiveVerb ? trackArchive({ verb: archiveVerb, cardId: thread.cardId, nodeId: id }, completion) : completion
  }

  return {
    archiveActivity,
    canReadCanvasChanges: () => !deletion.hasPending() && archiveOperations.size === 0,
    async nativeArchiveStatus(nodeId) {
      requireId(nodeId, 'nativeStatusFor must be a node ID')
      const thread = threads.get(nodeId)
      if (!thread?.sessionId || !cards.get(thread.cardId)) return null
      const { sessionId } = thread
      // An absent archive marker can also mean that the native log was deleted.
      // A live session or a matching storage header establishes its identity.
      if (ctx.get?.('sessions')?.get(sessionId)?.id !== sessionId) {
        const stored = await ctx.get?.('sessionPersistence')?.stat?.(sessionId)
        if (stored?.header?.id !== sessionId) return null
      }
      const current = threads.get(nodeId)
      if (current?.sessionId !== sessionId || current.cardId !== thread.cardId || !cards.get(thread.cardId)) return null
      const archived = ctx.get?.('workspaceRegistry')?.archivedSessionIds
      if (!Array.isArray(archived)) return null
      return { nodeId, sessionId, archived: archived.includes(sessionId) }
    },
    /** Complete board snapshot for the panel, including archived cards and threads. */
    snapshot() {
      return {
        cards: rows(cards).sort(byUpdatedAtDesc),
        kinds: [...KINDS],
        groups: groups.list(),
        threads: rows(threads).sort(byCreatedAtDesc),
        deletions: deletion.pending(),
        archiveOperations: [...archiveOperations],
        ...canvas.snapshot(),
      }
    },
    planNodeDeletion: deletion.planNodeDeletion,
    deleteNode: deletion.deleteNode,
    createGroup: groups.createGroup,
    addEdge: canvas.addEdge,
    removeEdge: canvas.removeEdge,
    moveCard: canvas.moveCard,
    renameGroup: input => groups.change(input, false),
    deleteGroup: input => groups.change(input, true),

    /** Compact summaries ordered by update time, optionally including archived cards. */
    listCards({ includeArchived = false, limit } = {}) {
      const counts = new Map()
      const ideas = new Map()
      for (const [, thread] of threads.entries()) {
        if (thread.archivedAt) continue
        if (thread.sessionId) counts.set(thread.cardId, (counts.get(thread.cardId) ?? 0) + 1)
        if (thread.kind === 'idea') ideas.set(thread.cardId, (ideas.get(thread.cardId) ?? 0) + 1)
      }
      const maximum = Number.isInteger(limit) ? Math.max(1, Math.min(200, limit)) : 50
      return rows(cards).filter((card) => includeArchived === true || card.status === 'active')
        .sort(byUpdatedAtDesc).slice(0, maximum).map((card) => ({
          id: card.id,
          title: card.title,
          kind: card.kind,
          status: card.status,
          ...(card.pendingAction ? { pendingAction: card.pendingAction } : {}),
          rev: card.rev,
          updatedAt: card.updatedAt,
          projectPath: card.projectPath ?? null,
          discussions: counts.get(card.id) ?? 0,
          ideaNodes: ideas.get(card.id) ?? 0,
        }))
    },

    /** Fetch a card and all its discussions, newest first. */
    getCard(id) {
      requireId(id)
      const card = cards.get(id)
      if (!card) throw new BoardError(404, ERRORS.notFound, {}, `card not found: ${id}`)
      return { card, threads: rows(threads).filter((thread) => thread.cardId === id).sort(byCreatedAtDesc) }
    },

    /** Read the bound session at one point in time, including archived nodes. */
    async latestTurn(cardId, nodeId, signal) {
      requireId(cardId, 'cardId is missing or malformed')
      requireId(nodeId, 'nodeId is missing or malformed')
      const thread = threads.get(nodeId)
      const belongsToCard = thread ? thread.cardId === cardId : nodeId === cardId
      if (!cards.get(cardId) || !belongsToCard) {
        throw new BoardError(404, ERRORS.notFound, { message: 'node not found on this card' })
      }
      if (!thread?.sessionId) return { state: 'unbound', cursor: null, sessionId: null }
      const deadline = AbortSignal.timeout(20000)
      const readSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
      try {
        const result = await readLatestTurn(ctx.get('sessionController'), thread.sessionId, readSignal)
        return { ...result, sessionId: thread.sessionId }
      } catch (error) {
        if (error instanceof BoardError) throw error
        if (error?.code === 'session/not-found') {
          throw new BoardError(404, ERRORS.sessionMissing, { message: 'the linked DSH session could not be found' })
        }
        throw new BoardError(deadline.aborted ? 504 : 503, ERRORS.history, { message: 'could not read the linked DSH session history' })
      }
    },

    /** Create one note with an explicit 'human' or 'agent' source. */
    async createCard(input, actor) {
      if (actor !== 'human' && actor !== 'agent') invalid('card.source.actor must be human or agent')
      const card = newCard(input, actor)
      return withLock(card.id, () => withLock('node:' + card.id.toLowerCase(), async () => {
        if (deletion.isRetiredNode(card.id)) throw new BoardError(409, 'card_create_retired', {
          message: 'The card created by this request was permanently deleted.',
        })
        const existing = cards.get(card.id)
        if (existing && card.createRequestHash) {
          if (existing.createRequestHash === card.createRequestHash) return existing
          throw new BoardError(409, 'card_create_conflict', { message: 'The creation request ID is already in use.' })
        }
        assertUnusedIdentity(cards, threads, card.id)
        groups.assign(input)
        // Reserve the slot before the storage write yields, even if the clock moves back.
        lastCardOrder = Math.max(card.order, lastCardOrder + 1)
        card.order = lastCardOrder
        await cards.put(card.id, card)
        return card
      }))
    },

    /** Attach a new snapshot or replace one known block at the card revision the producer read. */
    insertBlock: (input) => changeBlock('insert', input),
    replaceBlock: (input) => changeBlock('replace', input),

    /** Apply the supplied title, body and kind fields to the revision the caller read. */
    updateCard(id, ifRev, patch) {
      requireId(id)
      requireIfRev(ifRev)
      return withLock(id, () => {
        writableCard(cards, id)
        return cards.update(id, current => {
          checkRevision(current, ifRev, 'card')
          groups.assign(patch)
          return editCard(current, patch)
        })
      })
    },

    /** 'archive' or 'restore' a card. Partial failure returns the revision needed for retry. */
    changeCardStatus(id, ifRev, action) {
      requireId(id)
      requireIfRev(ifRev)
      if (action !== 'archive' && action !== 'restore') invalid('unknown card lifecycle action')
      return trackArchive({ verb: action, cardId: id }, withLock(id, () => syncCardStatus(ctx, cards, threads, id, ifRev, action)))
    },

    /** Append a child below its parent without creating a workspace or session. */
    createNode(input) {
      const cardId = requireId(input?.id)
      const nodeId = requireId(input?.nodeId, 'nodeId is missing or malformed')
      // Card operations share their lock; independently guard a client-issued
      // id against concurrent attempts to attach it to two different cards.
      return withLock(cardId, () => withLock('node:' + nodeId.toLowerCase(), () => {
        deletion.guardNode(nodeId)
        return addIdea(cards, threads, cardId, nodeId, input)
      }))
    },

    /** Start a native session or fork sourceThreadId, keeping it associated with cardId. */
    discuss(input) {
      const id = requireId(input?.cardId, 'cardId is missing or malformed')
      return withLock(id, () => {
        deletion.guardOperation(id, input.operationId)
        return startDiscussion(ctx, cards, threads, id, input)
      })
    },

    /** Archive or restore one bound DSH session and its node, leaving descendants alone. */
    setThreadArchived(id, ifRev, archived) {
      requireId(id)
      requireIfRev(ifRev)
      return withThread(id, ifRev, thread => {
        const card = writableCard(cards, thread.cardId)
        if (archived && card.pendingDiscussion?.nodeId === id) {
          throw recoveryRequired(card, 'Resolve the unfinished discussion before archiving its node.')
        }
        return syncThreadStatus(ctx, threads, thread, archived ? 'archive' : 'restore')
      }, archived ? 'archiveThread' : 'restoreThread')
    },

    /** Serialize a native-only restore with card and node archive operations. */
    restoreNativeSession(id, ifRev) {
      requireId(id)
      requireIfRev(ifRev)
      return withThread(id, ifRev, thread => restoreExternalSession(ctx, writableCard(cards, thread.cardId), threads, thread), 'restoreNativeSession')
    },

    /** Rename the saved discussion and propagate its title to DSH when available. */
    async renameThread(id, ifRev, newTitle) {
      requireId(id)
      requireIfRev(ifRev)
      const title = normalizeThreadTitle(newTitle)
      return withThread(id, ifRev, async thread => {
        writableCard(cards, thread.cardId)
        if (thread.archivedAt || pendingThreadAction(thread)) invalid('restore the archived node before renaming it')
        const original = thread.kind === 'idea' && !thread.createdTitle ? { createdTitle: thread.title } : {}
        const updated = await threads.update(id, current => ({ ...current, ...original, title, rev: current.rev + 1 }))
        if (updated.sessionId) await renameNativeSession(ctx, updated.sessionId, title)
        return updated
      })
    },
  }
}
