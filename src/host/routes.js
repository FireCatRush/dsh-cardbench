import { setTimeout as delay } from 'node:timers/promises'
import { BOARD_SYNC_HEADERS, BOARD_SYNC_VERSION, BOARD_WAIT_SECONDS, ERRORS, ROUTES } from '../shared/protocol.js'
import { boardHistory } from './board-history.js'
import { BoardError, invalid } from './errors.js'
import { publicBoardResult } from './discussion-journal.js'

function jsonText(status, text, headers) {
  return new Response(text, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  })
}

function json(status, body, headers) {
  return jsonText(status, JSON.stringify(publicBoardResult(body)), headers)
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
  const history = boardHistory()
  ctx.on?.('domain/changed', history.record)
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort(); history.clear() }, 'cardbench: release waiting board reads')
  async function readCards(board, request) {
    const query = new URL(request.url).searchParams
    const nodeId = query.get('nativeStatusFor')
    if (nodeId !== null) {
      const nativeArchiveStatus = await board.nativeArchiveStatus(nodeId)
      return json(200, { ok: true, ...board.snapshot(), nativeArchiveStatus })
    }
    const { archiveActivity } = board
    const incremental = ctx.on && request.headers.get(BOARD_SYNC_HEADERS.mode) === BOARD_SYNC_VERSION
    const previous = incremental ? query.get('since') : request.headers.get('if-none-match')
    const cursor = () => history.cursor(archiveActivity?.revision ?? 0)
    const validator = () => incremental ? cursor() : '"' + cursor() + '"'
    const preference = 'wait=' + BOARD_WAIT_SECONDS
    const live = ctx.on && request.headers.get('prefer') === preference
    if (live && previous === validator()) {
      const untilChange = AbortSignal.any([request.signal, lifetime.signal, history.signal, archiveActivity.signal])
      try { await delay(BOARD_WAIT_SECONDS * 1000, undefined, { signal: untilChange }) }
      catch (error) { if (!untilChange.aborted) throw error }
      request.signal.throwIfAborted()
      lifetime.signal.throwIfAborted()
    }
    const current = validator()
    const headers = { 'cache-control': 'no-store' }
    if (live) headers['preference-applied'] = preference
    if (incremental) {
      // Read the deletion journal synchronously with the cursor. A native quarantine or closed
      // domain must surface even on idle reads, and multi-step operations use the public snapshot.
      const canSendDelta = board.canReadCanvasChanges()
      headers[BOARD_SYNC_HEADERS.cursor] = current
      if (previous === current) {
        headers[BOARD_SYNC_HEADERS.mode] = 'idle'
        return new Response(null, { status: 204, headers })
      }
      const delta = canSendDelta && history.delta(previous, archiveActivity.revision)
      if (delta) return jsonText(200, delta, { ...headers, [BOARD_SYNC_HEADERS.mode]: 'delta', [BOARD_SYNC_HEADERS.from]: previous })
      headers[BOARD_SYNC_HEADERS.mode] = 'snapshot'
    } else if (ctx.on) {
      headers.etag = current
      if (previous === current) return new Response(null, { status: 304, headers })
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
