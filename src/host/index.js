/**
 * Cardbench · Host half (0.0.2 whiteboard + lazy project upgrade).
 *
 * Scope (docs/03 ADR-11/ADR-13):
 *   - one durable domain `cardbench` (per-record `cards` + `threads`),
 *   - admitted Fetch routes: read the board, one write entry point
 *     (`dispatch(verb, payload, ifRev)`), and `discuss` (lazy project upgrade),
 *   - an optional Agent tool over the same board and card lifecycle.
 *
 * Resources (ADR-13):
 *   - card archive and restore use native session services; individual
 *     discussion visibility is local to the board,
 *   - archive operations preserve workspace registrations and project files,
 *   - the only filesystem writes are under `$DSH_HOME/cardbench/projects/<cardId>`,
 *     and nothing non-empty is ever removed.
 *
 * Deliberately dependency-free: a linked bundle directory has no
 * `node_modules`, so `import '@deepseek-ai/...'` / `import 'zod'` resolution is
 * unreliable (docs/05 P13). `ctx.storageDomain.open` only reads the spec shape
 * and calls each table's `valueSchema.parse` while loading stored records
 * (storage-domain/src/index.ts:126), so a duck-typed validator is sufficient.
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import {
  DOMAIN,
  ERRORS,
  KINDS,
  MAX_BODY,
  MAX_MESSAGE,
  MAX_THREAD_TITLE,
  MAX_TITLE,
  ROUTES,
  STATUSES,
  THREAD_KINDS,
} from '../shared/protocol.js'

export const name = 'cardbench'
export const inject = ['storageDomain', 'connection']

const KIND_SET = new Set(KINDS)
const STATUS_SET = new Set(STATUSES)
const THREAD_KIND_SET = new Set(THREAD_KINDS)
const KEY_RE = /^[a-zA-Z0-9_-]+$/
const CONTEXT_BODY_LIMIT = 1500

class InvalidPayload extends Error {}
class StaleRevision extends Error {
  constructor(record, field) {
    super(ERRORS.stale)
    this.record = record
    this.field = field
  }
}
class DiscussUnavailable extends Error {}

function invalid(message) {
  throw new InvalidPayload(message)
}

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

function normalizeMessage(value) {
  const message = asString(value, 'message', MAX_MESSAGE).trim()
  if (message.length === 0) invalid('message must not be empty')
  return message
}

function normalizeThreadTitle(value) {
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

function requireId(payload) {
  const id = payload?.id
  if (typeof id !== 'string' || !KEY_RE.test(id)) invalid('id is missing or malformed')
  return id
}

function requireIfRev(value) {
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
  if (typeof card.id !== 'string' || !KEY_RE.test(card.id)) throw new TypeError('card.id is invalid')
  normalizeTitle(card.title)
  normalizeBody(card.body)
  normalizeKind(card.kind)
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
  if (card.projectPath !== undefined) {
    if (typeof card.projectPath !== 'string' || card.projectPath.trim().length === 0) {
      throw new TypeError('card.projectPath is invalid')
    }
  }
  return card
}

/** Validate one stored discussion record. */
function validateThread(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('thread must be an object')
  }
  const thread = value
  if (typeof thread.id !== 'string' || !KEY_RE.test(thread.id)) throw new TypeError('thread.id is invalid')
  if (typeof thread.cardId !== 'string' || !KEY_RE.test(thread.cardId)) throw new TypeError('thread.cardId is invalid')
  if (typeof thread.sessionId !== 'string' || thread.sessionId.length === 0) {
    throw new TypeError('thread.sessionId is invalid')
  }
  if (typeof thread.kind !== 'string' || !THREAD_KIND_SET.has(thread.kind)) {
    throw new TypeError('thread.kind is invalid')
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

const spec = {
  name: DOMAIN.name,
  version: DOMAIN.version,
  layout: 'per-record',
  tables: {
    [DOMAIN.table]: { valueSchema: duckSchema(validateCard) },
    [DOMAIN.threads]: { valueSchema: duckSchema(validateThread) },
  },
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

function failure(error) {
  if (error instanceof InvalidPayload) {
    return json(400, { ok: false, error: ERRORS.invalid, message: error.message })
  }
  if (error instanceof StaleRevision) {
    return json(409, { ok: false, error: ERRORS.stale, [error.field]: error.record })
  }
  if (error instanceof DiscussUnavailable) {
    return json(503, { ok: false, error: ERRORS.discuss, message: error.message })
  }
  if (error && typeof error.code === 'string' && error.code === 'missing-key') {
    return json(404, { ok: false, error: ERRORS.notFound, message: 'record no longer exists' })
  }
  return json(500, { ok: false, error: ERRORS.internal, message: String(error?.message ?? error) })
}

function byUpdatedAtDesc(a, b) {
  if (a.updatedAt === b.updatedAt) return a.id < b.id ? 1 : -1
  return a.updatedAt < b.updatedAt ? 1 : -1
}

function byCreatedAtDesc(a, b) {
  if (a.createdAt === b.createdAt) return a.id < b.id ? 1 : -1
  return a.createdAt < b.createdAt ? 1 : -1
}

function newId() {
  return globalThis.crypto.randomUUID()
}

function truncate(value, limit) {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`
}

/** Build one note record; `source` is the audit seam for later agent writes. */
function buildCard({ title, body, kind, source }) {
  const now = new Date().toISOString()
  return {
    id: newId(),
    title,
    body,
    kind,
    status: 'active',
    tags: [],
    order: Date.now(),
    createdAt: now,
    updatedAt: now,
    rev: 1,
    source: source ?? { actor: 'human' },
  }
}

/** $DSH_HOME, with the desktop default as a fallback. */
function dshHome() {
  const fromEnv = process.env.DSH_HOME
  return fromEnv && fromEnv.length > 0 ? fromEnv : path.join(os.homedir(), '.dsh')
}

function projectPathFor(cardId) {
  return path.join(dshHome(), 'cardbench', 'projects', cardId)
}

/**
 * Ensure the project directory and its ownership manifest. Only ever writes
 * inside our own project root; an unknown or foreign manifest aborts instead
 * of being overwritten.
 */
async function ensureProjectDir(card) {
  const dir = typeof card.projectPath === 'string' && card.projectPath.length > 0
    ? card.projectPath
    : projectPathFor(card.id)
  await fs.mkdir(dir, { recursive: true })

  const manifestPath = path.join(dir, '.cardbench.json')
  let raw = null
  try {
    raw = await fs.readFile(manifestPath, 'utf8')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }

  if (raw !== null) {
    let manifest = null
    try {
      manifest = JSON.parse(raw)
    } catch {
      throw new Error(`project manifest is unreadable: ${manifestPath}`)
    }
    if (manifest?.cardId !== card.id) {
      throw new Error(`project directory belongs to another card: ${dir}`)
    }
    return dir
  }

  await fs.writeFile(manifestPath, `${JSON.stringify({
    schemaVersion: 1,
    cardId: card.id,
    title: card.title,
    createdAt: new Date().toISOString(),
  }, null, 2)}\n`, 'utf8')
  return dir
}

/** Compose the first-message context block for a discussion. */
function buildDiscussionPrompt(card, message) {  const body = card.body.length > CONTEXT_BODY_LIMIT
    ? `${card.body.slice(0, CONTEXT_BODY_LIMIT)}…`
    : card.body
  return [
    '【白板卡片】',
    `标题：${card.title}`,
    `类型：${card.kind}`,
    body.length > 0 ? '正文：' : '正文：（空）',
    body,
    '',
    '【说明】以上是白板卡片的内容，本次讨论围绕它展开。',
    '',
    `（用户）${message}`,
  ].join('\n')
}

// ---------------------------------------------------------------- agent tool
// A raw ToolDefinition (no `defineTool` import) because a linked bundle must
// stay dependency-free (P13). `parameters` is the supported JSON Schema subset
// that the registry validates before exposing the tool to a model.

const TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['list', 'get', 'create', 'update', 'archive', 'restore'],
      description: 'Operation to perform.',
    },
    id: { type: 'string', description: 'Card id for get/update/archive/restore.' },
    title: { type: 'string', description: 'Card title for create/update; at most 200 characters.' },
    body: { type: 'string', description: 'Card body for create/update; at most 4000 characters.' },
    kind: { type: 'string', enum: [...KINDS], description: 'Sticky-note kind.' },
    ifRev: { type: 'integer', description: 'Current card revision; required for update/archive/restore.' },
    includeArchived: { type: 'boolean', description: 'Also list archived cards.' },
    limit: { type: 'integer', description: 'Maximum cards returned by list; default 50, max 200.' },
  },
  required: ['action'],
}

const TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    ok: { type: 'boolean' },
    action: { type: 'string' },
    card: { type: 'object', additionalProperties: true },
    cards: { type: 'array', items: { type: 'object', additionalProperties: true } },
    threads: { type: 'array', items: { type: 'object', additionalProperties: true } },
    message: { type: 'string' },
  },
  required: ['ok', 'action'],
}

function renderToolResult(_args, value) {
  const lines = []
  if (value?.ok === false && value.message) lines.push(value.message)
  if (Array.isArray(value?.cards)) {
    lines.push(`${value.cards.length} card(s)`)
    for (const card of value.cards) {
      const discussions = card.discussions > 0 ? `  ${card.discussions} discussion(s)` : ''
      const pending = card.pendingAction ? `  pending ${card.pendingAction}` : ''
      lines.push(`- ${card.id}  [${card.kind}/${card.status}] ${card.title}  rev ${card.rev}${discussions}${pending}`)
    }
  } else if (value?.card) {
    const card = value.card
    lines.push(`${card.title}  [${card.kind}/${card.status}]  rev ${card.rev}  id ${card.id}`)
    if (card.pendingAction) lines.push(`pending: ${card.pendingAction}`)
    if (card.projectPath) lines.push(`project: ${card.projectPath}`)
    if (card.body) lines.push(card.body)
    if (Array.isArray(value.threads)) {
      for (const thread of value.threads) {
        lines.push(`- ${thread.archivedAt ? '(archived) ' : ''}${thread.title}  ${thread.sessionId}`)
      }
    }
  } else if (value?.ok !== false && value?.message) {
    lines.push(value.message)
  }
  return [{ type: 'text', text: lines.join('\n') || 'ok' }]
}

/** One tool action over the open domain; throws to surface a model-facing error. */
async function runToolAction(opened, args, changeCardStatus) {
  const action = typeof args?.action === 'string' ? args.action : ''
  const cards = opened.table(DOMAIN.table)
  const threadsTable = opened.table(DOMAIN.threads)
  const allThreads = () => [...threadsTable.entries()].map(([, thread]) => thread)

  if (action === 'list') {
    const includeArchived = args.includeArchived === true
    const limit = Number.isInteger(args.limit) ? Math.max(1, Math.min(200, args.limit)) : 50
    const counts = new Map()
    for (const thread of allThreads()) {
      if (thread.archivedAt) continue
      counts.set(thread.cardId, (counts.get(thread.cardId) ?? 0) + 1)
    }
    const visible = [...cards.entries()]
      .map(([, card]) => card)
      .filter((card) => includeArchived || card.status === 'active')
      .sort(byUpdatedAtDesc)
      .slice(0, limit)
      .map((card) => ({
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
    return { ok: true, action, cards: visible }
  }

  if (action === 'get') {
    const id = requireId(args)
    const card = cards.get(id)
    if (card === undefined) throw new Error(`card not found: ${id}`)
    const threads = allThreads().filter((thread) => thread.cardId === id).sort(byCreatedAtDesc)
    return { ok: true, action, card, threads }
  }

  if (action === 'create') {
    const card = buildCard({
      title: normalizeTitle(args.title),
      body: normalizeBody(args.body ?? ''),
      kind: normalizeKind(args.kind ?? 'idea'),
      source: { actor: 'agent' },
    })
    await cards.put(card.id, card)
    return { ok: true, action, card }
  }

  if (action === 'update') {
    const id = requireId(args)
    const ifRev = requireIfRev(args.ifRev)
    if (cards.get(id) === undefined) throw new Error(`card not found: ${id}`)
    const card = await cards.update(id, (current) => {
      if (current.rev !== ifRev) throw new StaleRevision(current, 'card')
      return {
        ...current,
        title: args.title === undefined ? current.title : normalizeTitle(args.title),
        body: args.body === undefined ? current.body : normalizeBody(args.body),
        kind: args.kind === undefined ? current.kind : normalizeKind(args.kind),
        updatedAt: new Date().toISOString(),
        rev: current.rev + 1,
      }
    })
    return { ok: true, action, card }
  }

  if (action === 'archive' || action === 'restore') {
    const result = await changeCardStatus(opened, requireId(args), requireIfRev(args.ifRev), action)
    return { ...result, action }
  }

  throw new Error(`unknown action: ${action}`)
}

function createCardbenchTool(ensureDomain, changeCardStatus) {
  return {
    name: 'cardbench',
    description: 'Read and edit Cardbench sticky notes. Archive also archives linked DSH sessions; restore reopens sessions archived by the card. Active sessions can block archival. Retry a pending action with the latest card rev. Update, archive and restore require ifRev.',
    parameters: TOOL_PARAMETERS,
    output: { schema: TOOL_OUTPUT_SCHEMA, render: renderToolResult },
    async execute(args) {
      const opened = await ensureDomain()
      if (opened === null) throw new Error('cardbench storage is unavailable')
      return runToolAction(opened, args ?? {}, changeCardStatus)
    },
  }
}

// Write the intent before calling the host. After an interrupted write the
// next request can reconcile the session against DSH's durable archive set.
async function syncCardSession(ctx, cards, cardId, action, sessionId) {
  const controller = ctx.get('workspaceController')
  if (!controller) throw new Error('DSH workspace controller is unavailable')

  async function setOwned(owned) {
    await cards.update(cardId, (card) => {
      const ids = card.archiveOwnedSessionIds ?? []
      if (ids.includes(sessionId) === owned) return card
      return {
        ...card,
        archiveOwnedSessionIds: owned ? [...ids, sessionId] : ids.filter((id) => id !== sessionId),
        rev: card.rev + 1,
      }
    })
  }

  if (action === 'restore') {
    try {
      await controller.unarchiveSession({ sessionId })
    } catch (error) {
      if (error?.code !== 'session/not-found') throw error
    }
    await setOwned(false)
    return
  }

  const registry = ctx.get('workspaceRegistry')
  if (!Array.isArray(registry?.archivedSessionIds)) throw new Error('DSH session archive state is unavailable')
  if (registry.archivedSessionIds.includes(sessionId)) return
  const owned = cards.get(cardId).archiveOwnedSessionIds?.includes(sessionId)
  if (!owned) {
    await setOwned(true)
    if (registry.archivedSessionIds.includes(sessionId)) {
      // Another DSH surface archived it while we were saving the intent.
      await setOwned(false)
      return
    }
  }
  try {
    await controller.archiveSession({ sessionId })
  } catch (error) {
    if (error?.code === 'workspace/session-active' || error?.code === 'session/not-found' ||
      !registry.archivedSessionIds.includes(sessionId)) {
      await setOwned(false)
    }
    if (error?.code !== 'session/not-found') throw error
  }
}

async function syncCardStatus(ctx, opened, id, ifRev, action) {
  const cards = opened.table(DOMAIN.table)
  const stored = cards.get(id)
  if (!stored) return { ok: false, error: ERRORS.notFound, message: `Card not found: ${id}` }
  const status = action === 'archive' ? 'archived' : 'active'
  const linked = [...opened.table(DOMAIN.threads).entries()].map(([, thread]) => thread)
    .filter((thread) => thread.cardId === id)
  const targets = action === 'archive' ? linked
    : linked.filter((thread) => stored.archiveOwnedSessionIds?.includes(thread.sessionId))
  const card = await cards.update(id, (current) => {
    if (current.rev !== ifRev) throw new StaleRevision(current, 'card')
    if (current.pendingAction || current.status === status) return current
    return {
      ...current,
      ...(targets.length ? { pendingAction: action } : { status }),
      rev: current.rev + 1,
      updatedAt: new Date().toISOString(),
    }
  })
  if (!card.pendingAction) return { ok: true, card }
  if (card.pendingAction !== action) {
    return {
      ok: false, error: ERRORS.sessionSync, card, failedThreads: [],
      message: `The card has an unfinished ${card.pendingAction} operation. Retry it with revision ${card.rev}.`,
    }
  }

  const failedThreads = []
  for (const { id: threadId, title, sessionId } of targets) {
    try {
      await syncCardSession(ctx, cards, id, action, sessionId)
    } catch (error) {
      failedThreads.push({
        id: threadId, title, sessionId,
        code: error?.code ?? ERRORS.sessionSync,
        message: String(error?.message ?? error),
      })
    }
  }
  if (failedThreads.length) {
    const latest = cards.get(id)
    const details = failedThreads.map((thread) => `${thread.title} (${thread.code}): ${thread.message}`).join('\n')
    return {
      ok: false, error: ERRORS.sessionSync, card: latest, failedThreads,
      message: `Could not ${action} all discussions. Retry with revision ${latest.rev}.\n${details}`,
    }
  }
  const finished = await cards.update(id, (current) => {
    const next = { ...current, status, rev: current.rev + 1, updatedAt: new Date().toISOString() }
    delete next.pendingAction
    if (!next.archiveOwnedSessionIds?.length || action === 'restore') delete next.archiveOwnedSessionIds
    return next
  })
  return { ok: true, card: finished }
}

/**
 * Host plugin entry.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  let domain = null
  let openError = null
  let disposed = false
  const cardOperations = new Map()

  // A queued discuss/fork has either persisted its thread or failed before
  // archive enumerates it. Other cards can still accept work independently.
  async function withCard(id, operation) {
    const previous = cardOperations.get(id) ?? Promise.resolve()
    const running = previous.then(operation, operation)
    cardOperations.set(id, running)
    try {
      return await running
    } finally {
      if (cardOperations.get(id) === running) cardOperations.delete(id)
    }
  }

  function changeCardStatus(opened, id, ifRev, action) {
    return withCard(id, () => syncCardStatus(ctx, opened, id, ifRev, action))
  }

  const ready = ctx.storageDomain
    .open(spec)
    .then((opened) => {
      if (disposed) {
        void opened.close()
        return
      }
      domain = opened
    })
    .catch((error) => {
      openError = error
      try {
        ctx.logger.warn(`cardbench: opening domain failed: ${String(error?.message ?? error)}`)
      } catch {
        /* logging must never break activation */
      }
    })

  async function ensureDomain() {
    if (domain !== null) return domain
    if (openError !== null) return null
    await ready
    return domain
  }

  function unavailable() {
    return json(503, {
      ok: false,
      error: ERRORS.storage,
      message: 'cardbench storage is unavailable; the board is read-only until the data file is repaired',
      detail: String(openError?.message ?? openError ?? ''),
    })
  }

  async function handleList() {
    const opened = await ensureDomain()
    if (opened === null) return unavailable()
    const cards = [...opened.table(DOMAIN.table).entries()].map(([, card]) => card)
    cards.sort(byUpdatedAtDesc)
    const threads = [...opened.table(DOMAIN.threads).entries()].map(([, thread]) => thread)
    threads.sort(byCreatedAtDesc)
    return json(200, { ok: true, cards, kinds: [...KINDS], threads })
  }

  /**
   * Read → check `rev` → transform, all inside `table.update` so the compare
   * and the write happen at the same slot on the domain's write chain. A
   * concurrent writer therefore hits `stale_revision` instead of being
   * overwritten.
   */
  async function mutate(opened, id, ifRev, transform) {
    const table = opened.table(DOMAIN.table)
    if (table.get(id) === undefined) return json(404, { ok: false, error: ERRORS.notFound })
    const card = await table.update(id, (current) => {
      if (current.rev !== ifRev) throw new StaleRevision(current, 'card')
      return transform(current)
    })
    return json(200, { ok: true, card })
  }

  async function handleDispatch(request) {
    const opened = await ensureDomain()
    if (opened === null) return unavailable()

    let body
    try {
      body = await request.json()
    } catch {
      return json(400, { ok: false, error: ERRORS.invalid, message: 'body must be valid JSON' })
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return json(400, { ok: false, error: ERRORS.invalid, message: 'body must be an object' })
    }

    const verb = body.verb
    const payload = body.payload ?? {}

    try {
      if (verb === 'create') {
        const card = buildCard({
          title: normalizeTitle(payload.title),
          body: normalizeBody(payload.body ?? ''),
          kind: normalizeKind(payload.kind ?? 'idea'),
          source: { actor: 'human' },
        })
        await opened.table(DOMAIN.table).put(card.id, card)
        return json(200, { ok: true, card })
      }

      if (verb === 'update') {
        const id = requireId(payload)
        const ifRev = requireIfRev(body.ifRev)
        return await mutate(opened, id, ifRev, (current) => ({
          ...current,
          title: payload.title === undefined ? current.title : normalizeTitle(payload.title),
          body: payload.body === undefined ? current.body : normalizeBody(payload.body),
          kind: payload.kind === undefined ? current.kind : normalizeKind(payload.kind),
          updatedAt: new Date().toISOString(),
          rev: current.rev + 1,
        }))
      }

      if (verb === 'archive' || verb === 'restore') {
        const id = requireId(payload)
        const ifRev = requireIfRev(body.ifRev)
        const result = await changeCardStatus(opened, id, ifRev, verb)
        if (result.ok) return json(200, result)
        return json(result.error === ERRORS.notFound ? 404 : 409, result)
      }

      if (verb === 'archiveThread' || verb === 'restoreThread') {
        const id = requireId(payload)
        const ifRev = requireIfRev(body.ifRev)
        const table = opened.table(DOMAIN.threads)
        if (table.get(id) === undefined) return json(404, { ok: false, error: ERRORS.notFound })
        const archivedAt = verb === 'archiveThread' ? new Date().toISOString() : null
        const thread = await table.update(id, (current) => {
          if (current.rev !== ifRev) throw new StaleRevision(current, 'thread')
          return { ...current, archivedAt, rev: current.rev + 1 }
        })
        return json(200, { ok: true, thread })
      }

      if (verb === 'renameThread') {
        const id = requireId(payload)
        const ifRev = requireIfRev(body.ifRev)
        const title = normalizeThreadTitle(payload.title)
        const table = opened.table(DOMAIN.threads)
        if (table.get(id) === undefined) return json(404, { ok: false, error: ERRORS.notFound })
        const thread = await table.update(id, (current) => {
          if (current.rev !== ifRev) throw new StaleRevision(current, 'thread')
          return { ...current, title, rev: current.rev + 1 }
        })
        // Keep the harness session list coherent, best-effort only.
        const sessionController = ctx.get('sessionController')
        if (sessionController) {
          try {
            await sessionController.rename({ sessionId: thread.sessionId, title })
          } catch (error) {
            try {
              ctx.logger.warn(`cardbench: session rename failed: ${String(error?.message ?? error)}`)
            } catch {
              /* logging only */
            }
          }
        }
        return json(200, { ok: true, thread })
      }

      return json(400, { ok: false, error: ERRORS.invalid, message: `unknown verb: ${String(verb)}` })
    } catch (error) {
      return failure(error)
    }
  }

  /**
   * Lazy project upgrade + first discussion.
   * Creates resources only for a user-initiated action, and only inside our own
   * project root; sessions and workspaces stay owned by the harness.
   */
  async function handleDiscuss(request) {
    const opened = await ensureDomain()
    if (opened === null) return unavailable()

    let body
    try {
      body = await request.json()
    } catch {
      return json(400, { ok: false, error: ERRORS.invalid, message: 'body must be valid JSON' })
    }
    const cardId = body?.cardId
    if (typeof cardId !== 'string' || !KEY_RE.test(cardId)) {
      return json(400, { ok: false, error: ERRORS.invalid, message: 'cardId is missing or malformed' })
    }

    async function startDiscussion() {
      const message = normalizeMessage(body?.message)
      const cards = opened.table(DOMAIN.table)
      const threadsTable = opened.table(DOMAIN.threads)
      const card = cards.get(cardId)
      if (card === undefined) return json(404, { ok: false, error: ERRORS.notFound })
      if (card.status !== 'active' || card.pendingAction) {
        return json(400, { ok: false, error: ERRORS.invalid, card, message: 'archived cards and cards with a pending archive operation cannot start a discussion' })
      }

      const workspaceController = ctx.get('workspaceController')
      const sessionController = ctx.get('sessionController')
      if (!workspaceController || !sessionController) {
        throw new DiscussUnavailable('the harness workspace/session services are not available')
      }

      const dir = await ensureProjectDir(card)
      const created = await workspaceController.create({ path: dir })
      let workspace = created.workspace
      if (created.created) {
        const baseTitle = `${truncate(card.title, 40)} · ${card.id.slice(0, 4)}`
        try {
          workspace = (await workspaceController.rename({
            workspaceId: workspace.workspaceId,
            title: baseTitle,
          })).workspace
        } catch (error) {
          if (error?.code !== 'workspace/name-conflict') throw error
          workspace = (await workspaceController.rename({
            workspaceId: workspace.workspaceId,
            title: `${truncate(card.title, 36)} · ${card.id.slice(0, 8)}`,
          })).workspace
        }
      }

      const sourceThreadId = body?.sourceThreadId
      if (sourceThreadId !== undefined) {
        if (typeof sourceThreadId !== 'string' || !KEY_RE.test(sourceThreadId)) {
          return json(400, { ok: false, error: ERRORS.invalid, message: 'sourceThreadId is malformed' })
        }
        const source = threadsTable.get(sourceThreadId)
        if (source === undefined) return json(404, { ok: false, error: ERRORS.notFound })
        if (source.cardId !== card.id) {
          return json(400, { ok: false, error: ERRORS.invalid, message: 'sourceThreadId belongs to another card' })
        }

        let childSessionId
        try {
          const child = await sessionController.fork({ sessionId: source.sessionId })
          childSessionId = child?.sessionId
        } catch (error) {
          return json(502, {
            ok: false,
            error: 'fork_failed',
            message: `could not fork the discussion: ${String(error?.message ?? error)}`,
          })
        }
        if (typeof childSessionId !== 'string' || childSessionId.length === 0) {
          return json(502, { ok: false, error: 'fork_failed', message: 'fork returned no session id' })
        }

        let forkPromptError = null
        try {
          await sessionController.prompt({
            requestId: `cardbench-${randomUUID()}`,
            sessionId: childSessionId,
            mode: 'queue',
            content: [{ type: 'text', text: buildDiscussionPrompt(card, message) }],
          }, AbortSignal.timeout(30000))
        } catch (error) {
          forkPromptError = error
        }

        const siblings = [...threadsTable.entries()].filter(([, thread]) => thread.cardId === card.id)
        const forkTitle = `${truncate(card.title, 30)} · 分叉 ${siblings.length + 1}`
        try {
          await sessionController.rename({ sessionId: childSessionId, title: forkTitle })
        } catch (error) {
          try {
            ctx.logger.warn(`cardbench: session rename failed: ${String(error?.message ?? error)}`)
          } catch {
            /* logging only */
          }
        }

        const forkedAt = new Date().toISOString()
        const forkedThread = {
          id: randomUUID(),
          cardId: card.id,
          sessionId: childSessionId,
          kind: 'discussion',
          title: forkTitle,
          createdAt: forkedAt,
          archivedAt: null,
          nativeArchivedAt: null,
          parentThreadId: source.id,
          parentSessionId: source.sessionId,
          rev: 1,
        }
        await threadsTable.put(forkedThread.id, forkedThread)

        let forkedCard = card
        if (card.projectPath !== dir) {
          forkedCard = await cards.update(card.id, (current) => ({
            ...current,
            projectPath: dir,
            updatedAt: forkedAt,
            rev: current.rev + 1,
          }))
        }

        if (forkPromptError !== null) {
          return json(502, {
            ok: false,
            error: ERRORS.prompt,
            message: String(forkPromptError?.message ?? forkPromptError),
            sessionId: childSessionId,
            thread: forkedThread,
            card: forkedCard,
          })
        }
        return json(200, { ok: true, sessionId: childSessionId, thread: forkedThread, card: forkedCard })
      }

      const sessionCreated = await sessionController.create({ workspaceId: workspace.workspaceId })
      const sessionId = sessionCreated?.sessionId
      if (typeof sessionId !== 'string' || sessionId.length === 0) {
        throw new Error('session creation returned no session id')
      }

      let promptError = null
      try {
        await sessionController.prompt({
          requestId: `cardbench-${randomUUID()}`,
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: buildDiscussionPrompt(card, message) }],
        }, AbortSignal.timeout(30000))
      } catch (error) {
        promptError = error
      }

      const existing = [...threadsTable.entries()].filter(([, thread]) => thread.cardId === card.id)
      const title = `${truncate(card.title, 36)} · 讨论 ${existing.length + 1}`
      try {
        await sessionController.rename({ sessionId, title })
      } catch (error) {
        try {
          ctx.logger.warn(`cardbench: session rename failed: ${String(error?.message ?? error)}`)
        } catch {
          /* logging only */
        }
      }

      const now = new Date().toISOString()
      const thread = {
        id: randomUUID(),
        cardId: card.id,
        sessionId,
        kind: 'discussion',
        title,
        createdAt: now,
        archivedAt: null,
        nativeArchivedAt: null,
        rev: 1,
      }
      await threadsTable.put(thread.id, thread)

      let updatedCard = card
      if (card.projectPath !== dir) {
        updatedCard = await cards.update(card.id, (current) => ({
          ...current,
          projectPath: dir,
          updatedAt: now,
          rev: current.rev + 1,
        }))
      }

      if (promptError !== null) {
        return json(502, {
          ok: false,
          error: ERRORS.prompt,
          message: String(promptError?.message ?? promptError),
          sessionId,
          thread,
          card: updatedCard,
        })
      }

      return json(200, { ok: true, sessionId, thread, card: updatedCard })
    }

    try {
      return await withCard(cardId, startDiscussion)
    } catch (error) {
      return failure(error)
    }
  }

  const routes = [
    { path: ROUTES.cards, methods: ['GET'], handler: handleList },
    { path: ROUTES.dispatch, methods: ['POST'], handler: handleDispatch },
    { path: ROUTES.discuss, methods: ['POST'], handler: handleDiscuss },
  ]

  for (const route of routes) {
    try {
      ctx.effect(() => ctx.connection.fetch.register({
        path: route.path,
        methods: route.methods,
        requestBody: 'buffered',
        fetch: async (request) => route.handler(request),
      }), `cardbench: route ${route.path}`)
    } catch (error) {
      console.error(`[cardbench] route registration failed: ${route.path}`, error)
    }
  }

  // Agent tool: optional, so a profile without the tools service still works.
  try {
    ctx.inject(['tools'], (scope) => {
      scope.effect(() => {
        try {
          return scope.tools.register(createCardbenchTool(ensureDomain, changeCardStatus))
        } catch (error) {
          console.error('[cardbench] agent tool registration failed', error)
          return () => {}
        }
      }, 'cardbench: agent tool')
    })
  } catch (error) {
    console.error('[cardbench] tools service injection failed', error)
  }

  ctx.effect(() => () => {
    disposed = true
    void ready.then(() => {
      void domain?.close()
    })
  }, 'cardbench: domain lifecycle')
}
