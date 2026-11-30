import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { ERRORS } from '../shared/protocol.js'
import { BoardError, invalid } from './errors.js'
import { normalizeMessage, requireId } from './records.js'

const CONTEXT_BODY_LIMIT = 1500

function truncate(value, limit) {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`
}

/** $DSH_HOME, with the desktop default as a fallback. */
function dshHome() {
  const fromEnv = process.env.DSH_HOME
  return fromEnv && fromEnv.length > 0 ? fromEnv : path.join(os.homedir(), '.dsh')
}

function projectPathFor(cardId) {
  return path.join(dshHome(), 'cardbench', 'projects', cardId)
}

/**
 * Ensure the project directory and its ownership manifest. Only ever writes
 * inside our own project root; an unknown or foreign manifest aborts instead
 * of being overwritten.
 */
async function ensureProjectDir(card) {
  const dir = typeof card.projectPath === 'string' && card.projectPath.length > 0
    ? card.projectPath
    : projectPathFor(card.id)
  await fs.mkdir(dir, { recursive: true })

  const manifestPath = path.join(dir, '.cardbench.json')
  let raw = null
  try {
    raw = await fs.readFile(manifestPath, 'utf8')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }

  if (raw !== null) {
    let manifest = null
    try {
      manifest = JSON.parse(raw)
    } catch {
      throw new Error(`project manifest is unreadable: ${manifestPath}`)
    }
    if (manifest?.cardId !== card.id) {
      throw new Error(`project directory belongs to another card: ${dir}`)
    }
    return dir
  }

  await fs.writeFile(manifestPath, `${JSON.stringify({
    schemaVersion: 1,
    cardId: card.id,
    title: card.title,
    createdAt: new Date().toISOString(),
  }, null, 2)}\n`, 'utf8')
  return dir
}

/** Compose the first-message context block for a discussion. */
function buildDiscussionPrompt(card, message) {
  const body = card.body.length > CONTEXT_BODY_LIMIT
    ? `${card.body.slice(0, CONTEXT_BODY_LIMIT)}…`
    : card.body
  return [
    '【白板卡片】',
    `标题：${card.title}`,
    `类型：${card.kind}`,
    body.length > 0 ? '正文：' : '正文：（空）',
    body,
    '',
    '【说明】以上是白板卡片的内容，本次讨论围绕它展开。',
    '',
    `（用户）${message}`,
  ].join('\n')
}

/** Update the sidebar title when the optional native controller is available. */
export async function renameNativeSession(ctx, sessionId, title) {
  const sessions = ctx.get('sessionController')
  if (!sessions) return
  try {
    await sessions.rename({ sessionId, title })
  } catch (error) {
    try {
      ctx.logger.warn(`cardbench: session rename failed: ${String(error?.message ?? error)}`)
    } catch {
      /* logging only */
    }
  }
}

async function registerWorkspace(controller, card, dir) {
  const created = await controller.create({ path: dir })
  if (!created.created) return created.workspace
  const workspaceId = created.workspace.workspaceId
  try {
    return (await controller.rename({ workspaceId, title: `${truncate(card.title, 40)} · ${card.id.slice(0, 4)}` })).workspace
  } catch (error) {
    if (error?.code !== 'workspace/name-conflict') throw error
    return (await controller.rename({ workspaceId, title: `${truncate(card.title, 36)} · ${card.id.slice(0, 8)}` })).workspace
  }
}

async function forkSession(sessions, source) {
  let child
  try {
    child = await sessions.fork({ sessionId: source.sessionId })
  } catch (error) {
    throw new BoardError(502, 'fork_failed', { message: `could not fork the discussion: ${String(error?.message ?? error)}` })
  }
  if (typeof child?.sessionId !== 'string' || !child.sessionId.length) {
    throw new BoardError(502, 'fork_failed', { message: 'fork returned no session id' })
  }
  return child.sessionId
}

/**
 * Create a discussion, optionally forking a thread on the same card.
 * Call under the per-card queue. If prompt submission fails, the error carries
 * the saved thread, session id and card so the client can reopen the conversation.
 */
export async function startDiscussion(ctx, cards, threads, cardId, input) {
  const message = normalizeMessage(input.message)
  const card = cards.get(cardId)
  if (card === undefined) throw new BoardError(404, ERRORS.notFound)
  if (card.status !== 'active' || card.pendingAction) {
    throw new BoardError(400, ERRORS.invalid, { card, message: 'archived cards and cards with a pending archive operation cannot start a discussion' })
  }
  const workspaces = ctx.get('workspaceController')
  const sessions = ctx.get('sessionController')
  if (!workspaces || !sessions) {
    throw new BoardError(503, ERRORS.discuss, { message: 'the harness workspace/session services are not available' })
  }

  const dir = await ensureProjectDir(card)
  const workspace = await registerWorkspace(workspaces, card, dir)
  let source
  let sessionId
  if (input.sourceThreadId !== undefined) {
    requireId(input.sourceThreadId, 'sourceThreadId is malformed')
    source = threads.get(input.sourceThreadId)
    if (!source) throw new BoardError(404, ERRORS.notFound)
    if (source.cardId !== card.id) invalid('sourceThreadId belongs to another card')
    sessionId = await forkSession(sessions, source)
  } else {
    sessionId = (await sessions.create({ workspaceId: workspace.workspaceId }))?.sessionId
    if (typeof sessionId !== 'string' || !sessionId.length) throw new Error('session creation returned no session id')
  }

  let promptError = null
  try {
    await sessions.prompt({
      requestId: `cardbench-${randomUUID()}`,
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: buildDiscussionPrompt(card, message) }],
    }, AbortSignal.timeout(30000))
  } catch (error) {
    promptError = error
  }

  const number = [...threads.entries()].filter(([, thread]) => thread.cardId === cardId).length + 1
  const title = source ? `${truncate(card.title, 30)} · 分叉 ${number}` : `${truncate(card.title, 36)} · 讨论 ${number}`
  await renameNativeSession(ctx, sessionId, title)
  const now = new Date().toISOString()
  const thread = {
    id: randomUUID(),
    cardId,
    sessionId,
    kind: 'discussion',
    title,
    createdAt: now,
    archivedAt: null,
    nativeArchivedAt: null,
    ...(source ? { parentThreadId: source.id, parentSessionId: source.sessionId } : {}),
    rev: 1,
  }
  await threads.put(thread.id, thread)
  let updatedCard = card
  if (card.projectPath !== dir) {
    updatedCard = await cards.update(cardId, (current) => ({
      ...current, projectPath: dir, updatedAt: now, rev: current.rev + 1,
    }))
  }
  const result = { sessionId, thread, card: updatedCard }
  if (promptError !== null) {
    throw new BoardError(502, ERRORS.prompt, { ...result, message: String(promptError?.message ?? promptError) })
  }
  return result
}
