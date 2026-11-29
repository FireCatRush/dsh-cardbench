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
export const VERBS = ['create', 'update', 'archive', 'restore', 'archiveThread', 'restoreThread', 'renameThread']

/** Record limits (code points, enforced on both ends). */
export const MAX_TITLE = 200
export const MAX_BODY = 4000
export const MAX_MESSAGE = 4000
export const MAX_THREAD_TITLE = 120

/** Stable error codes surfaced to the client. */
export const ERRORS = {
  invalid: 'invalid_payload',
  notFound: 'not_found',
  stale: 'stale_revision',
  storage: 'storage_unavailable',
  discuss: 'discuss_unavailable',
  sessionSync: 'session_sync_failed',
  prompt: 'prompt_failed',
  internal: 'internal',
}

/** The single domain declared by this plugin. */
export const DOMAIN = {
  name: 'cardbench',
  version: 1,
  table: 'cards',
  threads: 'threads',
}

/** Thread (discussion) kinds; `discussion` is the only one in v0.0.2. */
export const THREAD_KINDS = ['discussion']

/** HTTP paths; `connection.fetch.register` requires the full `/api/` prefix (P04). */
export const ROUTES = {
  cards: '/api/cardbench/cards',
  dispatch: '/api/cardbench/dispatch',
  discuss: '/api/cardbench/discuss',
}
