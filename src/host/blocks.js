import { isDeepStrictEqual } from 'node:util'
import { ERRORS } from '../shared/protocol.js'
import { publicBoardResult } from './discussion-journal.js'
import { BoardError, checkRevision, invalid } from './errors.js'

// Snapshots travel with cards, including the full-board GET. Large artifacts stay
// at their source and can be referenced from a small block.
const MAX_BLOCK_BYTES = 64 * 1024
const MAX_CARD_BLOCK_BYTES = 1024 * 1024
const MAX_BLOCKS = 128
const BLOCK_FIELDS = new Set(['id', 'type', 'version', 'data', 'source'])
const SOURCE_FIELDS = new Set(['provider', 'externalId', 'label', 'url'])

function checkFields(value, allowed, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(name + ' must be an object')
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) invalid('unknown ' + name + ' field: ' + key)
  }
}

function checkText(value, field, limit) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() ||
      value.length > limit || /[\u0000-\u001f\u007f]/u.test(value)) {
    invalid(field + ' must be nonblank text of at most ' + limit + ' characters without control characters')
  }
}

function checkBlock(block) {
  checkFields(block, BLOCK_FIELDS, 'block')
  checkText(block.id, 'block.id', 256)
  checkText(block.type, 'block.type', 128)
  if (!Number.isSafeInteger(block.version) || block.version < 1) invalid('block.version must be a positive integer')
  if (!Object.hasOwn(block, 'data')) invalid('block.data is required')
  if (block.source === undefined) return
  const source = block.source
  checkFields(source, SOURCE_FIELDS, 'block.source')
  checkText(source.provider, 'block.source.provider', 128)
  if (source.externalId !== undefined) checkText(source.externalId, 'block.source.externalId', 1024)
  if (source.label !== undefined) checkText(source.label, 'block.source.label', 256)
  if (source.url !== undefined) {
    checkText(source.url, 'block.source.url', 2048)
    const url = URL.canParse(source.url) && new URL(source.url)
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      invalid('block.source.url must be an HTTP(S) URL without embedded credentials')
    }
  }
}

/** Detach producer input before queueing. Visit a bounded amount of data even for shared or cyclic objects. */
export function snapshotBlock(input) {
  let remaining = MAX_BLOCK_BYTES
  const depths = new WeakMap()
  let encoded
  try {
    encoded = JSON.stringify(input, function (key, value) {
      // Charge a lower bound while traversing. The exact UTF-8 byte check follows.
      remaining -= (Array.isArray(this) ? 0 : key.length) + (typeof value === 'string' ? value.length + 2 : 1)
      if (remaining < 0) invalid('block exceeds 64 KiB')
      if (this[key] !== value) invalid('block must contain plain JSON values')
      if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
      if (typeof value === 'number' && Number.isFinite(value)) return value
      if (typeof value !== 'object') invalid('block must contain only JSON values')
      const proto = Object.getPrototypeOf(value)
      if (!Array.isArray(value) && proto && Object.getPrototypeOf(proto) !== null) invalid('block must contain plain JSON records')
      const depth = (depths.get(this) ?? -1) + 1
      if (depth > 64) invalid('block exceeds 64 levels of nesting')
      depths.set(value, depth)
      return value
    })
  } catch (error) {
    if (error instanceof BoardError) throw error
    invalid('block must contain only JSON values and cannot be circular')
  }
  if (Buffer.byteLength(encoded) > MAX_BLOCK_BYTES) invalid('block exceeds 64 KiB')
  const block = JSON.parse(encoded)
  checkBlock(block)
  return block
}

/** Validate optional blocks on domain reopen, including types new to this reader. */
export function validateStoredBlocks(blocks) {
  if (blocks === undefined) return
  if (!Array.isArray(blocks)) invalid('card.blocks must be an array')
  checkCount(blocks)
  const ids = new Set()
  for (const block of blocks) {
    snapshotBlock(block)
    if (ids.has(block.id)) invalid('duplicate block.id on this card')
    ids.add(block.id)
  }
  checkCardBytes(blocks)
}

function checkCount(blocks) {
  if (blocks.length > MAX_BLOCKS) invalid('card.blocks must contain at most 128 blocks')
}

function checkCardBytes(blocks) {
  if (Buffer.byteLength(JSON.stringify(blocks)) > MAX_CARD_BLOCK_BYTES) invalid('card.blocks exceeds 1 MiB')
}

/** Called under the card's lifecycle lock. A replay is a read, with no write or change event. */
export async function writeBlock(cards, id, block, ifRev, mode) {
  const current = cards.get(id)
  if (!current) throw new BoardError(404, ERRORS.notFound, { message: 'card not found' })
  const existing = current.blocks?.find((item) => item.id === block.id)
  const replaced = mode === 'replace'
  const change = replaced ? 'replaced' : 'inserted'
  if (existing && isDeepStrictEqual(existing, block)) {
    return { card: current, block: existing, [change]: false }
  }
  if (existing && !replaced) {
    throw new BoardError(409, 'block_conflict', { message: 'another block on this card already uses this id' })
  }
  if (!existing && replaced) {
    throw new BoardError(404, ERRORS.notFound, { message: 'block not found on this card' })
  }
  const card = await cards.update(id, (latest) => {
    if (latest.status !== 'active' || latest.pendingAction) {
      throw new BoardError(409, 'card_read_only', { message: 'this card is archived or its archive state is changing' })
    }
    if (ifRev !== undefined) checkRevision(latest, ifRev, 'card')
    const blocks = replaced ? latest.blocks.map((item) => item.id === block.id ? block : item)
      : [...(latest.blocks ?? []), block]
    checkCount(blocks)
    checkCardBytes(blocks)
    return { ...latest, blocks, updatedAt: new Date().toISOString(), rev: latest.rev + 1 }
  })
  return { card, block, [change]: true }
}

/** Local Cordis producer API. The storage domain keeps live references, so detach both boundaries. */
export function registerBlockService(ctx, withBoard) {
  async function call(operation) {
    try {
      return structuredClone(publicBoardResult(await withBoard(operation)))
    } catch (error) {
      if (!(error instanceof BoardError) || !error.details.card) throw error
      throw new BoardError(error.status, error.code, structuredClone(publicBoardResult(error.details)), error.message)
    }
  }
  async function write(method, input) {
    // The producer may reuse its event object before storage finishes opening.
    const request = { id: input?.id, ifRev: input?.ifRev, block: snapshotBlock(input?.block) }
    return call((board) => board[method](request))
  }
  ctx.provide?.('cardbenchBlocks', {
    getCard: (id) => call((board) => board.getCard(id)),
    insertBlock: (input) => write('insertBlock', input),
    replaceBlock: (input) => write('replaceBlock', input),
  })
}
