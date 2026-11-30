import { DOMAIN, ERRORS, KINDS } from '../shared/protocol.js'
import { checkRevision, BoardError, invalid } from './errors.js'
import { editCard, newCard, normalizeThreadTitle, requireId, requireIfRev } from './records.js'
import { syncCardStatus } from './archive.js'
import { renameNativeSession, startDiscussion } from './discussions.js'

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

/**
 * Bind card operations to one open DSH storage domain. Create once per plugin
 * instance so HTTP requests and Agent calls share the discussion/archive queue.
 * Edits and archive operations require the revision returned by a previous read.
 */
export function createBoard(ctx, domain) {
  const cards = domain.table(DOMAIN.table)
  const threads = domain.table(DOMAIN.threads)
  const operations = new Map()

  async function withCard(id, operation) {
    const previous = operations.get(id) ?? Promise.resolve()
    const running = previous.then(operation, operation)
    operations.set(id, running)
    try {
      return await running
    } finally {
      if (operations.get(id) === running) operations.delete(id)
    }
  }

  function updateThread(id, ifRev, patch) {
    if (!threads.get(id)) throw new BoardError(404, ERRORS.notFound)
    return threads.update(id, (current) => {
      checkRevision(current, ifRev, 'thread')
      return { ...current, ...patch, rev: current.rev + 1 }
    })
  }

  return {
    /** Complete board snapshot for the panel, including archived cards and threads. */
    snapshot() {
      return { cards: rows(cards).sort(byUpdatedAtDesc), kinds: [...KINDS], threads: rows(threads).sort(byCreatedAtDesc) }
    },

    /** Compact summaries ordered by update time, optionally including archived cards. */
    listCards({ includeArchived = false, limit } = {}) {
      const counts = new Map()
      for (const [, thread] of threads.entries()) {
        if (!thread.archivedAt) counts.set(thread.cardId, (counts.get(thread.cardId) ?? 0) + 1)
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
        }))
    },

    /** Fetch a card and all its discussions, newest first. */
    getCard(id) {
      requireId(id)
      const card = cards.get(id)
      if (!card) throw new BoardError(404, ERRORS.notFound, {}, `card not found: ${id}`)
      return { card, threads: rows(threads).filter((thread) => thread.cardId === id).sort(byCreatedAtDesc) }
    },

    /** Create one note with an explicit 'human' or 'agent' source. */
    async createCard(input, actor) {
      if (actor !== 'human' && actor !== 'agent') invalid('card.source.actor must be human or agent')
      const card = newCard(input, actor)
      await cards.put(card.id, card)
      return card
    },

    /** Apply the supplied title, body and kind fields to the revision the caller read. */
    updateCard(id, ifRev, patch) {
      requireId(id)
      requireIfRev(ifRev)
      if (!cards.get(id)) throw new BoardError(404, ERRORS.notFound, {}, `card not found: ${id}`)
      return cards.update(id, (current) => {
        checkRevision(current, ifRev, 'card')
        return editCard(current, patch)
      })
    },

    /** 'archive' or 'restore' a card. Partial failure returns the revision needed for retry. */
    changeCardStatus(id, ifRev, action) {
      requireId(id)
      requireIfRev(ifRev)
      if (action !== 'archive' && action !== 'restore') invalid('unknown card lifecycle action')
      return withCard(id, () => syncCardStatus(ctx, cards, threads, id, ifRev, action))
    },

    /** Start a native session or fork sourceThreadId, keeping it associated with cardId. */
    discuss(input) {
      const id = requireId(input?.cardId, 'cardId is missing or malformed')
      return withCard(id, () => startDiscussion(ctx, cards, threads, id, input))
    },

    /** Change a single discussion's visibility in the drawer. */
    setThreadArchived(id, ifRev, archived) {
      requireId(id)
      requireIfRev(ifRev)
      return updateThread(id, ifRev, { archivedAt: archived ? new Date().toISOString() : null })
    },

    /** Rename the saved discussion and propagate its title to DSH when available. */
    async renameThread(id, ifRev, newTitle) {
      requireId(id)
      requireIfRev(ifRev)
      const title = normalizeThreadTitle(newTitle)
      const thread = await updateThread(id, ifRev, { title })
      await renameNativeSession(ctx, thread.sessionId, title)
      return thread
    },
  }
}
