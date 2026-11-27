/**
 * Two-half protocol constants for the v0 whiteboard.
 *
 * Host imports this file. The client bundle deliberately does NOT import it:
 * a browser bundle may only require baseline modules such as `react`, so its
 * copy of these literals lives at the top of `client/client.js`. Keep both in
 * sync — the list endpoint also returns `kinds`, which the UI prefers, so a
 * new kind only needs a Host-side change plus a client color fallback.
 */

/** Sticky-note kinds. `kind` is the extension point for later note types. */
export const KINDS = ['idea', 'reminder', 'reference']

/** Lifecycle of a note: sticky notes are archived, never hard-deleted in v0. */
export const STATUSES = ['active', 'archived']

/** Write verbs accepted by `dispatch`. */
export const VERBS = ['create', 'update', 'archive', 'restore']

/** Record limits (code points, enforced on both ends). */
export const MAX_TITLE = 200
export const MAX_BODY = 4000

/** Stable error codes surfaced to the client. */
export const ERRORS = {
  invalid: 'invalid_payload',
  notFound: 'not_found',
  stale: 'stale_revision',
  storage: 'storage_unavailable',
  internal: 'internal',
}

/** The single domain declared by this plugin. */
export const DOMAIN = {
  name: 'cardbench',
  version: 1,
  table: 'cards',
}

/** HTTP paths; `connection.fetch.register` requires the full `/api/` prefix (P04). */
export const ROUTES = {
  cards: '/api/cardbench/cards',
  dispatch: '/api/cardbench/dispatch',
}
