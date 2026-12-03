import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { BOARD_WAIT_SECONDS, DOMAIN, ERRORS, ROUTES } from '../shared/protocol.js'
import { changeCounter } from './board-changes.js'
import { BoardError, invalid } from './errors.js'
import { publicBoardResult } from './discussion-journal.js'

function json(status, body, headers) {
  return new Response(JSON.stringify(publicBoardResult(body)), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  })
}

function failure(error) {
  if (error instanceof BoardError) {
    return json(error.status, { ok: false, error: error.code, ...error.details })
  }
  if (error?.code === 'missing-key') {
    return json(404, { ok: false, error: ERRORS.notFound, message: 'record no longer exists' })
  }
  return json(500, { ok: false, error: ERRORS.internal, message: String(error?.message ?? error) })
}

async function readBody(request) {
  try {
    return await request.json()
  } catch {
    invalid('body must be valid JSON')
  }
}

async function dispatch(board, request) {
  const body = await readBody(request)
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body must be an object')
  const { verb, ifRev } = body
  const payload = body.payload ?? {}
  switch (verb) {
    case 'planNodeDeletion':
      return json(200, { ok: true, plan: await board.planNodeDeletion(payload) })
    case 'deleteNode':
      return json(200, { ok: true, ...await board.deleteNode(payload) })
    case 'createGroup':
    case 'renameGroup':
    case 'deleteGroup':
      return json(200, { ok: true, group: await board[verb]({ ...payload, ifRev }) })
    case 'addEdge':
    case 'removeEdge':
      return json(200, { ok: true, ...await board[verb]({ ...payload, ifRev }) })
    case 'moveCard':
      return json(200, { ok: true, position: await board.moveCard({ ...payload, ifRev }) })
    case 'create':
      return json(200, { ok: true, card: await board.createCard(payload, 'human') })
    case 'createNode':
      return json(200, { ok: true, thread: await board.createNode(payload) })
    case 'insertBlock':
    case 'replaceBlock':
      return json(200, { ok: true, ...await board[verb]({ id: payload.id, block: payload.block, ifRev }) })
    case 'update':
      return json(200, { ok: true, card: await board.updateCard(payload.id, ifRev, payload) })
    case 'archive':
    case 'restore': {
      const result = await board.changeCardStatus(payload.id, ifRev, verb)
      if (result.ok) return json(200, result)
      return json(result.error === ERRORS.notFound ? 404 : 409, result)
    }
    case 'archiveThread':
    case 'restoreThread':
      return json(200, { ok: true, thread: await board.setThreadArchived(payload.id, ifRev, verb === 'archiveThread') })
    case 'restoreNativeSession':
      return json(200, { ok: true, thread: await board.restoreNativeSession(payload.id, ifRev) })
    case 'renameThread':
      return json(200, { ok: true, thread: await board.renameThread(payload.id, ifRev, payload.title) })
    default:
      invalid(`unknown verb: ${String(verb)}`)
  }
}

/** Register each admitted Fetch endpoint independently using the shared board service. */
export function registerRoutes(ctx, withBoard) {
  const instance = randomUUID()
  const durable = changeCounter()
  ctx.on?.('domain/changed', event => {
    if (event.domain === DOMAIN.name) durable.changed()
  })
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'cardbench: release waiting board reads')
  async function readCards(board, request) {
    const nodeId = new URL(request.url).searchParams.get('nativeStatusFor')
    if (nodeId !== null) {
      const nativeArchiveStatus = await board.nativeArchiveStatus(nodeId)
      return json(200, { ok: true, ...board.snapshot(), nativeArchiveStatus })
    }
    const { archiveActivity } = board
    const etag = () => '"' + instance + '.' + durable.revision + '.' + (archiveActivity?.revision ?? 0) + '"'
    const previous = request.headers.get('if-none-match')
    const preference = 'wait=' + BOARD_WAIT_SECONDS
    const live = ctx.on && request.headers.get('prefer') === preference
    if (live && previous === etag()) {
      const untilChange = AbortSignal.any([request.signal, lifetime.signal, durable.signal, archiveActivity.signal])
      try { await delay(BOARD_WAIT_SECONDS * 1000, undefined, { signal: untilChange }) }
      catch (error) { if (!untilChange.aborted) throw error }
      request.signal.throwIfAborted()
      lifetime.signal.throwIfAborted()
    }
    const headers = ctx.on ? { etag: etag() } : {}
    if (live) headers['preference-applied'] = preference
    if (headers.etag && previous === headers.etag) {
      return new Response(null, { status: 304, headers: { ...headers, 'cache-control': 'no-store' } })
    }
    return json(200, { ok: true, ...board.snapshot() }, headers)
  }
  const routes = [
    { path: ROUTES.cards, method: 'GET', handle: readCards },
    {
      path: ROUTES.latestTurn,
      method: 'GET',
      async handle(board, request) {
        const query = new URL(request.url).searchParams
        const result = await board.latestTurn(query.get('cardId'), query.get('nodeId'), request.signal)
        return json(200, { ok: true, ...result })
      },
    },
    { path: ROUTES.dispatch, method: 'POST', handle: dispatch },
    {
      path: ROUTES.discuss,
      method: 'POST',
      handle: async (board, request) => json(200, { ok: true, ...await board.discuss(await readBody(request)) }),
    },
  ]
  for (const { path, method, handle } of routes) {
    try {
      ctx.effect(() => ctx.connection.fetch.register({
        path,
        methods: [method],
        requestBody: 'buffered',
        async fetch(request) {
          try {
            return await withBoard((board) => handle(board, request))
          } catch (error) {
            return failure(error)
          }
        },
      }), `cardbench: route ${path}`)
    } catch (error) {
      console.error(`[cardbench] route registration failed: ${path}`, error)
    }
  }
}
