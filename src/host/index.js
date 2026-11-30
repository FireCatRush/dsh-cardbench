/** Cordis entry point for the Cardbench Host plugin. */
import { ERRORS } from '../shared/protocol.js'
import { registerAgent } from './agent.js'
import { createBoard } from './board.js'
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
  const ready = ctx.storageDomain.open(domainSpec).then((opened) => {
    if (disposed) {
      void opened.close()
      return null
    }
    domain = opened
    return createBoard(ctx, opened)
  }).catch((error) => {
    openError = error
    try {
      ctx.logger.warn(`cardbench: opening domain failed: ${String(error?.message ?? error)}`)
    } catch {
      /* logging only */
    }
    return null
  })

  async function getBoard() {
    const board = await ready
    if (board && !disposed) return board
    throw new BoardError(503, ERRORS.storage, {
      message: 'cardbench storage is unavailable; the board is read-only until the data file is repaired',
      detail: String(openError?.message ?? openError ?? ''),
    }, 'cardbench storage is unavailable')
  }

  registerRoutes(ctx, getBoard)
  registerAgent(ctx, getBoard)
  ctx.effect(() => () => {
    disposed = true
    void ready.then(() => { void domain?.close() })
  }, 'cardbench: domain lifecycle')
}
