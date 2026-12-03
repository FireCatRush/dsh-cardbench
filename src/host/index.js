/** Cordis entry point for the Cardbench Host plugin. */
import { ERRORS } from '../shared/protocol.js'
import { registerAgent } from './agent.js'
import { openBoard } from './board.js'
import { registerBlockService } from './blocks.js'
import { BoardError } from './errors.js'
import { domainSpec } from './records.js'
import { registerReleaseRoutes } from './releases.js'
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
  let boardReady
  let disposed = false
  const inFlight = new Set()
  const ready = ctx.storageDomain.open(domainSpec).then((opened) => {
    domain = opened
    return opened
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
    const opened = await ready
    if (disposed || !opened) {
      throw new BoardError(503, ERRORS.storage, {
        message: disposed ? 'Cardbench is unloading' : 'Cardbench storage could not be opened',
        detail: String(openError?.message ?? openError ?? ''),
      }, 'cardbench storage is unavailable')
    }
    // A transient write failure during migration leaves replayable records.
    // Reuse the domain and retry initialization on the next panel or Agent call.
    boardReady ??= openBoard(ctx, opened).catch(error => {
      boardReady = undefined
      throw new BoardError(503, ERRORS.storage, { message: 'Cardbench could not initialize its board. Retry to continue.',
        detail: String(error?.message ?? error) })
    })
    const result = boardReady.then(operation)
    inFlight.add(result)
    try {
      return await result
    } finally {
      inFlight.delete(result)
    }
  }

  registerRoutes(ctx, withBoard)
  registerReleaseRoutes(ctx)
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
