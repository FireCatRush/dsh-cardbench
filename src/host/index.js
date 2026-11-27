/**
 * Cardbench · Host half (v0 whiteboard).
 *
 * Scope (docs/02 §0, docs/03 ADR-11):
 *   - one durable domain `cardbench` (per-record `cards` table),
 *   - two admitted Fetch routes: read the board, and one write entry point
 *     (`dispatch(verb, payload, ifRev)`),
 *   - no tools, no schedule, no SSE — those are later adapter slices.
 *
 * Deliberately dependency-free: a linked bundle directory has no
 * `node_modules`, so `import '@deepseek-ai/...'` / `import 'zod'` resolution is
 * unreliable (docs/05 P13). `ctx.storageDomain.open` only reads the spec shape
 * and calls each table's `valueSchema.parse` while loading stored records
 * (storage-domain/src/index.ts:126), so a duck-typed validator is sufficient.
 */

import {
  DOMAIN,
  ERRORS,
  KINDS,
  MAX_BODY,
  MAX_TITLE,
  ROUTES,
  STATUSES,
} from '../shared/protocol.js'

export const name = 'cardbench'
export const inject = ['storageDomain', 'connection']

const KIND_SET = new Set(KINDS)
const STATUS_SET = new Set(STATUSES)
const KEY_RE = /^[a-zA-Z0-9_-]+$/

class InvalidPayload extends Error {}
class StaleRevision extends Error {
  constructor(card) {
    super(ERRORS.stale)
    this.card = card
  }
}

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

/** Validate one stored record; throws on anything a later read must not trust. */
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
  if (!Array.isArray(card.tags) || card.tags.some((tag) => typeof tag !== 'string')) {
    throw new TypeError('card.tags must be a string array')
  }
  if (!Number.isFinite(card.order)) throw new TypeError('card.order is not a number')
  if (typeof card.createdAt !== 'string' || Number.isNaN(Date.parse(card.createdAt))) {
    throw new TypeError('card.createdAt is not a timestamp')
  }
  if (typeof card.updatedAt !== 'string' || Number.isNaN(Date.parse(card.updatedAt))) {
    throw new TypeError('card.updatedAt is not a timestamp')
  }
  if (!Number.isInteger(card.rev) || card.rev < 1) throw new TypeError('card.rev is not a positive integer')
  if (card.source === null || typeof card.source !== 'object' || Array.isArray(card.source)) {
    throw new TypeError('card.source must be an object')
  }
  if (card.source.actor !== 'human' && card.source.actor !== 'agent') {
    throw new TypeError('card.source.actor must be human or agent')
  }
  return card
}

/**
 * Duck-typed zod replacement: `open()` calls `parse` for every stored record,
 * and `defineDomain`'s only extra check (`safeParse(null)`) does not apply
 * because this domain declares no global slot.
 */
const cardSchema = {
  parse: (value) => validateCard(value),
  safeParse(value) {
    try {
      return { success: true, data: validateCard(value) }
    } catch (error) {
      return { success: false, error }
    }
  },
}

const spec = {
  name: DOMAIN.name,
  version: DOMAIN.version,
  layout: 'per-record',
  tables: { [DOMAIN.table]: { valueSchema: cardSchema } },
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
    return json(409, { ok: false, error: ERRORS.stale, card: error.card })
  }
  if (error && typeof error.code === 'string' && error.code === 'missing-key') {
    return json(404, { ok: false, error: ERRORS.notFound, message: 'note no longer exists' })
  }
  return json(500, { ok: false, error: ERRORS.internal, message: String(error?.message ?? error) })
}

function byUpdatedAtDesc(a, b) {
  if (a.updatedAt === b.updatedAt) return a.id < b.id ? 1 : -1
  return a.updatedAt < b.updatedAt ? 1 : -1
}

function newId() {
  return globalThis.crypto.randomUUID()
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

/**
 * Host plugin entry.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  let domain = null
  let openError = null
  let disposed = false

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
    return json(200, { ok: true, cards, kinds: [...KINDS] })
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
      if (current.rev !== ifRev) throw new StaleRevision(current)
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
        const status = verb === 'archive' ? 'archived' : 'active'
        return await mutate(opened, id, ifRev, (current) => (current.status === status
          ? current
          : { ...current, status, updatedAt: new Date().toISOString(), rev: current.rev + 1 }))
      }

      return json(400, { ok: false, error: ERRORS.invalid, message: `unknown verb: ${String(verb)}` })
    } catch (error) {
      return failure(error)
    }
  }

  const routes = [
    { path: ROUTES.cards, methods: ['GET'], handler: handleList },
    { path: ROUTES.dispatch, methods: ['POST'], handler: handleDispatch },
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

  ctx.effect(() => () => {
    disposed = true
    void ready.then(() => {
      void domain?.close()
    })
  }, 'cardbench: domain lifecycle')
}
