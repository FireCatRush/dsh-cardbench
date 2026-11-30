/** Cordis entry point for the Cardbench Host plugin. */
import { ERRORS } from '../shared/protocol.js'
import { registerAgent } from './agent.js'
import { createBoard } from './board.js'
import { registerBlockService } from './blocks.js'
import { BoardError } from './errors.js'
import { domainSpec } from './records.js'
import { registerRoutes } from './routes.js'

export const name = 'cardbench'
export const inject = ['storageDomain', 'connection']

/**
 * Open the persistent board once and bind the HTTP and optional Agent adapters.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  let domain
  let openError
  let disposed = false
  const inFlight = new Set()
  const ready = ctx.storageDomain.open(domainSpec).then((opened) => {
    domain = opened
    return disposed ? null : createBoard(ctx, opened)
  }).catch((error) => {
    openError = error
    try {
      ctx.logger.warn(`cardbench: opening domain failed: ${String(error?.message ?? error)}`)
    } catch {
      /* logging only */
    }
    return null
  })

  async function withBoard(operation) {
    const board = await ready
    if (disposed || !board) {
      throw new BoardError(503, ERRORS.storage, {
        message: disposed ? 'Cardbench is unloading' : 'Cardbench storage could not be opened',
        detail: String(openError?.message ?? openError ?? ''),
      }, 'cardbench storage is unavailable')
    }
    const result = Promise.resolve().then(() => operation(board))
    inFlight.add(result)
    try {
      return await result
    } finally {
      inFlight.delete(result)
    }
  }

  registerRoutes(ctx, withBoard)
  registerAgent(ctx, withBoard)
  ctx.effect(() => async () => {
    disposed = true
    await ready
    // A native operation may still need to save its session binding or archive ownership.
    await Promise.allSettled(inFlight)
    await domain?.close()
  }, 'cardbench: domain lifecycle')
  registerBlockService(ctx, withBoard)
}
