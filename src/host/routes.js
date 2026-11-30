import { ERRORS, ROUTES } from '../shared/protocol.js'
import { BoardError, invalid } from './errors.js'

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
    case 'create':
      return json(200, { ok: true, card: await board.createCard(payload, 'human') })
    case 'createNode':
      return json(200, { ok: true, thread: await board.createNode(payload) })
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
    case 'renameThread':
      return json(200, { ok: true, thread: await board.renameThread(payload.id, ifRev, payload.title) })
    default:
      invalid(`unknown verb: ${String(verb)}`)
  }
}

/** Register each admitted Fetch endpoint independently using the shared board service. */
export function registerRoutes(ctx, withBoard) {
  const routes = [
    { path: ROUTES.cards, method: 'GET', handle: (board) => json(200, { ok: true, ...board.snapshot() }) },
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
