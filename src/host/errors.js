import { ERRORS } from '../shared/protocol.js'

/** An expected operation failure. Both adapters retain its stable code and record details. */
export class BoardError extends Error {
  constructor(status, code, details = {}, diagnostic = details.message ?? code) {
    super(diagnostic)
    this.status = status
    this.code = code
    this.details = details
  }
}

/** Reject a malformed input before mutating the board or creating native resources. */
export function invalid(message) {
  throw new BoardError(400, ERRORS.invalid, { message })
}

/** Compare revisions within table.update so a concurrent write returns the latest record. */
export function checkRevision(current, ifRev, field) {
  if (current.rev !== ifRev) throw new BoardError(409, ERRORS.stale, { [field]: current })
}
