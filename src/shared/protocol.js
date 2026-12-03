/**
 * Protocol shared by the Cardbench Host and client.
 *
 * The Host imports these constants directly. The client build inlines the
 * parts used by the board so the DSH browser loader only needs React.
 */

/** Card kinds accepted by the Host and available in the composer. */
export const KINDS = ['idea', 'reminder', 'reference']

/** Lifecycle states of notes still present on the board. */
export const STATUSES = ['active', 'archived']

/** Write verbs accepted by `dispatch`. */
export const VERBS = ['create', 'update', 'createNode', 'insertBlock', 'replaceBlock', 'archive', 'restore', 'archiveThread', 'restoreThread', 'restoreNativeSession', 'renameThread',
  'createGroup', 'renameGroup', 'deleteGroup', 'addEdge', 'removeEdge', 'moveCard', 'planNodeDeletion', 'deleteNode']

/** Maximum text lengths in UTF-16 code units (JavaScript String.length). */
export const MAX_TITLE = 200
export const MAX_BODY = 4000
export const MAX_MESSAGE = 4000
export const MAX_THREAD_TITLE = 120

/** Maximum conditional wait for a visible panel to observe a committed board change. */
export const BOARD_WAIT_SECONDS = 8

/** Opt in to ordered canvas changes on the existing board read endpoint. */
export const BOARD_SYNC_VERSION = '1'
export const BOARD_SYNC_HEADERS = {
  mode: 'x-cardbench-sync',
  cursor: 'x-cardbench-cursor',
  from: 'x-cardbench-from',
}

/** Stable error codes surfaced to the client. */
export const ERRORS = {
  invalid: 'invalid_payload',
  notFound: 'not_found',
  stale: 'stale_revision',
  storage: 'storage_unavailable',
  discuss: 'discuss_unavailable',
  discussionRecovery: 'discussion_recovery_required',
  sessionSync: 'session_sync_failed',
  prompt: 'prompt_failed',
  history: 'history_unavailable',
  sessionMissing: 'session_missing',
  internal: 'internal',
}

/** The single domain declared by this plugin. */
export const DOMAIN = {
  name: 'cardbench',
  version: 5,
  table: 'cards',
  threads: 'threads',
}

/** Discussion records, idea nodes with optional sessions, and the card's own root session. */
export const THREAD_KINDS = ['discussion', 'idea', 'root']

/** DSH registers these routes with their full /api/ prefix. */
export const ROUTES = {
  cards: '/api/cardbench/cards',
  dispatch: '/api/cardbench/dispatch',
  discuss: '/api/cardbench/discuss',
  latestTurn: '/api/cardbench/latest-turn',
  releaseVersions: '/api/cardbench/release-versions',
  releasePackage: '/api/cardbench/release-package',
  releaseInstall: '/api/cardbench/release-install',
}
