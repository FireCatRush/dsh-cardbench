import { createHash, randomUUID } from 'node:crypto'
import { DOMAIN, KINDS, MAX_TITLE, MAX_BODY, MAX_MESSAGE, MAX_THREAD_TITLE, STATUSES, THREAD_KINDS } from '../shared/protocol.js'
import { invalid } from './errors.js'
import { validateStoredBlocks } from './blocks.js'
import { validateDiscussionJournal } from './discussion-journal.js'
import { groupsTableSpec } from './groups.js'
import { edgeIdentity } from './directed-edges.js'

const KIND_SET = new Set(KINDS)
const STATUS_SET = new Set(STATUSES)
const THREAD_KIND_SET = new Set(THREAD_KINDS)
const KEY_RE = /^[a-zA-Z0-9_-]+$/

function asString(value, field, limit) {
  if (typeof value !== 'string') invalid(`${field} must be a string`)
  if (value.length > limit) invalid(`${field} exceeds ${limit} characters`)
  return value
}

function normalizeTitle(value) {
  const title = asString(value, 'title', MAX_TITLE).trim()
  if (title.length === 0) invalid('title must not be empty')
  return title
}

function normalizeBody(value) {
  return asString(value, 'body', MAX_BODY)
}

/** Validate the first user message for a new native session. */
export function normalizeMessage(value) {
  const message = asString(value, 'message', MAX_MESSAGE).trim()
  if (message.length === 0) invalid('message must not be empty')
  return message
}

/** Normalize a user-supplied native session title. */
export function normalizeThreadTitle(value) {
  const title = asString(value, 'title', MAX_THREAD_TITLE).trim()
  if (title.length === 0) invalid('title must not be empty')
  return title
}

function normalizeKind(value) {
  if (typeof value !== 'string' || !KIND_SET.has(value)) {
    invalid(`kind must be one of ${KINDS.join(', ')}`)
  }
  return value
}

/** Validate an entity key before table access or per-card serialization. */
export function requireId(value, message = 'id is missing or malformed') {
  if (typeof value !== 'string' || !KEY_RE.test(value)) invalid(message)
  return value
}

/** New external keys must also fit the per-record JSON filename on Windows. */
export function requireNewId(value, field) {
  requireId(value, `${field} is missing or malformed`)
  if (value.length > 120 || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/iu.test(value)) {
    invalid(`${field} is not a supported new record key`)
  }
  return value
}

/** Validate the caller’s optimistic concurrency token. */
export function requireIfRev(value) {
  if (!Number.isInteger(value) || value < 1) invalid('ifRev is required for this verb')
  return value
}

function isTimestamp(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

/** Validate one stored card; throws on anything a later read must not trust. */
function validateCard(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('card must be an object')
  }
  const card = value
  validateDiscussionJournal(card)
  if (typeof card.id !== 'string' || !KEY_RE.test(card.id)) throw new TypeError('card.id is invalid')
  normalizeTitle(card.title)
  normalizeBody(card.body)
  validateStoredBlocks(card.blocks)
  normalizeKind(card.kind)
  if (card.groupId !== undefined && card.groupId !== null) requireId(card.groupId, 'invalid stored group ID')
  if (typeof card.status !== 'string' || !STATUS_SET.has(card.status)) {
    throw new TypeError('card.status is invalid')
  }
  if (card.pendingAction !== undefined && !['archive', 'restore'].includes(card.pendingAction)) {
    throw new TypeError('card.pendingAction is invalid')
  }
  if (card.archiveOwnedSessionIds !== undefined && (!Array.isArray(card.archiveOwnedSessionIds) ||
    card.archiveOwnedSessionIds.some((id) => typeof id !== 'string' || !id.length))) {
    throw new TypeError('card.archiveOwnedSessionIds is invalid')
  }
  if (!Array.isArray(card.tags) || card.tags.some((tag) => typeof tag !== 'string')) {
    throw new TypeError('card.tags must be a string array')
  }
  if (!Number.isFinite(card.order)) throw new TypeError('card.order is not a number')
  if (!isTimestamp(card.createdAt)) throw new TypeError('card.createdAt is not a timestamp')
  if (!isTimestamp(card.updatedAt)) throw new TypeError('card.updatedAt is not a timestamp')
  if (!Number.isInteger(card.rev) || card.rev < 1) throw new TypeError('card.rev is not a positive integer')
  if (card.source === null || typeof card.source !== 'object' || Array.isArray(card.source)) {
    throw new TypeError('card.source must be an object')
  }
  if (card.source.actor !== 'human' && card.source.actor !== 'agent') {
    throw new TypeError('card.source.actor must be human or agent')
  }
  if (card.createRequestHash !== undefined && (typeof card.createRequestHash !== 'string' || !/^[a-f0-9]{64}$/u.test(card.createRequestHash))) {
    throw new TypeError('card.createRequestHash is invalid')
  }
  if (card.projectPath !== undefined) {
    if (typeof card.projectPath !== 'string' || card.projectPath.trim().length === 0) {
      throw new TypeError('card.projectPath is invalid')
    }
  }
  if (card.projectOwnerId !== undefined) requireId(card.projectOwnerId, 'invalid project manifest owner')
  return card
}

/** Validate one stored discussion record. */
function validateThread(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('thread must be an object')
  }
  const thread = value
  if (thread.operationId !== undefined) requireNewId(thread.operationId, 'thread.operationId')
  if (thread.startDismissed !== undefined && (thread.startDismissed !== true || !thread.operationId || !thread.sessionId)) {
    throw new TypeError('thread.startDismissed requires a known discussion binding')
  }
  if (typeof thread.id !== 'string' || !KEY_RE.test(thread.id)) throw new TypeError('thread.id is invalid')
  if (typeof thread.cardId !== 'string' || !KEY_RE.test(thread.cardId)) throw new TypeError('thread.cardId is invalid')
  const unboundNode = (thread.kind === 'idea' || thread.kind === 'root') && thread.sessionId === null
  if (!unboundNode && (typeof thread.sessionId !== 'string' || thread.sessionId.length === 0)) {
    throw new TypeError('thread.sessionId is invalid')
  }
  if (typeof thread.kind !== 'string' || !THREAD_KIND_SET.has(thread.kind)) {
    throw new TypeError('thread.kind is invalid')
  }
  if (thread.kind === 'root' && (thread.id !== thread.cardId || thread.parentThreadId !== undefined ||
    thread.parentSessionId !== undefined)) {
    throw new TypeError('invalid card-root session binding')
  }
  if (thread.kind === 'idea' && (thread.id === thread.cardId || thread.parentThreadId === undefined ||
    thread.parentThreadId === thread.id)) {
    throw new TypeError('invalid child node parent')
  }
  if (thread.kind === 'idea' && thread.createdTitle !== undefined &&
    (typeof thread.createdTitle !== 'string' || !thread.createdTitle.trim())) {
    throw new TypeError('thread.createdTitle is invalid')
  }
  if (typeof thread.title !== 'string' || thread.title.trim().length === 0) {
    throw new TypeError('thread.title is invalid')
  }
  if (!isTimestamp(thread.createdAt)) throw new TypeError('thread.createdAt is not a timestamp')
  if (thread.archivedAt !== undefined && thread.archivedAt !== null && !isTimestamp(thread.archivedAt)) {
    throw new TypeError('thread.archivedAt is invalid')
  }
  if (thread.nativeArchivedAt !== undefined && thread.nativeArchivedAt !== null && !isTimestamp(thread.nativeArchivedAt)) {
    throw new TypeError('thread.nativeArchivedAt is invalid')
  }
  if (thread.pendingAction !== undefined && !['archive', 'restore'].includes(thread.pendingAction)) {
    throw new TypeError('thread.pendingAction is invalid')
  }
  if (!Number.isInteger(thread.rev) || thread.rev < 1) throw new TypeError('thread.rev is not a positive integer')
  if (thread.parentThreadId !== undefined) {
    if (typeof thread.parentThreadId !== 'string' || !KEY_RE.test(thread.parentThreadId)) {
      throw new TypeError('thread.parentThreadId is invalid')
    }
  }
  if (thread.parentSessionId !== undefined) {
    if (typeof thread.parentSessionId !== 'string' || thread.parentSessionId.length === 0) {
      throw new TypeError('thread.parentSessionId is invalid')
    }
  }
  return thread
}

/**
 * Duck-typed zod replacement: `open()` calls `parse` for every stored record,
 * and `defineDomain`'s only extra check (`safeParse(null)`) does not apply
 * because this domain declares no global slot.
 */
function duckSchema(validate) {
  return {
    parse: (value) => validate(value),
    safeParse(value) {
      try {
        return { success: true, data: validate(value) }
      } catch (error) {
        return { success: false, error }
      }
    },
  }
}

export function endpoint(value) {
  return { cardId: requireId(value?.cardId), nodeId: requireId(value?.nodeId) }
}

export function coordinate(value) {
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) invalid('invalid canvas coordinate')
  return value
}

/** v5 stores positions by a digest, while the public row is keyed by card ID. */
export function positionKey(cardId) {
  return createHash('sha256').update(cardId).digest('hex')
}

export function publicPosition({ id, x, y, z, rev }) {
  return { id, x, y, z, rev }
}

export function publicEdge({ id, a, b, directed, rev, deleted }) {
  return { id, a: endpoint(a), b: endpoint(b), ...(directed === undefined ? {} : { directed }), rev, deleted }
}

function validateEdge(edge) {
  if (!/^[a-f0-9]{64}$/.test(edge?.id) || typeof edge.deleted !== 'boolean') invalid('invalid edge')
  endpoint(edge.a)
  endpoint(edge.b)
  if (edge.directed !== undefined && (typeof edge.directed !== 'boolean' ||
    edge.id !== edgeIdentity(edge.a, edge.b, edge.directed).id)) {
    invalid('invalid edge identity or relation type')
  }
  requireIfRev(edge.rev)
  return edge
}

function validatePosition(position) {
  requireId(position?.id)
  coordinate(position.x)
  coordinate(position.y)
  if (!Number.isSafeInteger(position.z) || position.z < 0) invalid('invalid canvas layer')
  requireIfRev(position.rev)
  return position
}

const digestKey = /^[0-9a-f]{64}$/u
function validateRetired(value) {
  if (!digestKey.test(value?.token)) throw new TypeError('invalid retired identity')
  return value
}

function validateDeletion(job) {
  const view = job?.view
  if (job?.edgeFormat !== undefined && !['directed', 'mixed'].includes(job.edgeFormat)) throw new TypeError('invalid deletion edge format')
  if (!['native', 'local'].includes(job?.phase)) throw new TypeError('invalid deletion phase')
  requireId(view?.cardId)
  requireId(view?.nodeId)
  validateRetired(view)
  normalizeTitle(view.title)
  if (!Array.isArray(view.path) || view.path.some(title => typeof title !== 'string')) throw new TypeError('invalid deletion path')
  if (!['node', 'subtree'].includes(view.mode)) throw new TypeError('invalid deletion mode')
  for (const key of ['directChildren','nodeCount','sessionCount','sharedSessionCount','missingSessionCount','edgeCount','rewiredEdgeCount']) {
    if (!Number.isSafeInteger(view[key]) || view[key] < 0) throw new TypeError('invalid deletion counts')
  }
  for (const list of [job.deletedNodeIds, job.promotedCardIds, job.edgeCards, job.removes?.cards, job.removes?.threads]) {
    if (!Array.isArray(list)) throw new TypeError('invalid deletion identities')
    for (const id of list) requireId(id)
  }
  if (!Array.isArray(job.sessions) || job.sessions.some(id => typeof id !== 'string' || !id.length)) throw new TypeError('invalid deletion sessions')
  for (const list of [job.retired, job.removes.edges, job.removes.positions]) {
    if (!Array.isArray(list) || list.some(key => !digestKey.test(key))) throw new TypeError('invalid deletion keys')
  }
  if (job.removes.cards.some(id => id !== view.cardId) || !job.deletedNodeIds.includes(view.nodeId)) {
    throw new TypeError('invalid deletion root')
  }
  for (const [name, validate] of [['cards', validateCard], ['threads', validateThread], ['edges', validateEdge]]) {
    if (!Array.isArray(job.puts?.[name])) throw new TypeError('invalid deletion updates')
    for (const row of job.puts[name]) validate(row)
  }
  if (job.edgeFormat === 'directed' && job.puts.edges.some(edge => !edge.directed)) {
    throw new TypeError('directed deletion contains an undirected edge update')
  }
  if (job.edgeFormat === 'mixed' && job.puts.edges.some(edge => typeof edge.directed !== 'boolean')) {
    throw new TypeError('deletion contains an edge without a relation type')
  }
  if (!Array.isArray(job.native) || job.native.some(target => typeof target?.sessionId !== 'string' ||
    !target.sessionId || (target.createdAt !== null && !Number.isFinite(target.createdAt)))) {
    throw new TypeError('invalid native deletion identity')
  }
  return job
}

/** openBoard normalizes legacy relations and approved deletion plans before use. */
export const domainSpec = {
  name: DOMAIN.name,
  version: DOMAIN.version,
  compatibleVersions: [1, 2, 3, 4],
  layout: 'per-record',
  tables: {
    [DOMAIN.table]: { valueSchema: duckSchema(validateCard) },
    [DOMAIN.threads]: { valueSchema: duckSchema(validateThread) },
    groups: groupsTableSpec,
    edges: { valueSchema: duckSchema(validateEdge) },
    positions: { valueSchema: duckSchema(validatePosition) },
    deletions: { valueSchema: duckSchema(validateDeletion) },
    retired: { valueSchema: duckSchema(validateRetired) },
  },
}

/** Build a card from either UI or Agent input, recording the actor at creation. */
export function newCard(input, actor) {
  const now = new Date().toISOString()
  const card = {
    title: normalizeTitle(input.title),
    body: normalizeBody(input.body ?? ''),
    kind: normalizeKind(input.kind ?? (KIND_SET.has(input.groupId) ? input.groupId : 'idea')),
    ...(input.groupId !== undefined ? { groupId: input.groupId } : {}),
    status: 'active',
    tags: [],
    order: Date.now(),
    createdAt: now,
    updatedAt: now,
    rev: 1,
    source: { actor },
  }
  if (input.requestId === undefined) return { id: randomUUID(), ...card }
  if (typeof input.requestId !== 'string' || !/^[a-f0-9]{32}$/u.test(input.requestId)) invalid('requestId must have 32 lowercase hexadecimal characters')
  const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  const id = hash(['cardbench-create', actor, input.requestId]).slice(0, 32)
  // Compare the original normalized request even after the card has been edited.
  const createRequestHash = hash([id, card.title, card.body, card.kind, card.groupId === undefined ? card.kind : card.groupId])
  return { id, ...card, createRequestHash }
}

/** Apply editable fields while preserving links, archival progress and creation metadata. */
export function editCard(current, input) {
  return {
    ...current,
    title: input.title === undefined ? current.title : normalizeTitle(input.title),
    body: input.body === undefined ? current.body : normalizeBody(input.body),
    kind: input.kind === undefined ? (KIND_SET.has(input.groupId) ? input.groupId : current.kind) : normalizeKind(input.kind),
    ...(input.groupId !== undefined ? { groupId: input.groupId } : input.kind !== undefined ? { groupId: input.kind } : {}),
    updatedAt: new Date().toISOString(),
    rev: current.rev + 1,
  }
}
