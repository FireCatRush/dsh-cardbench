import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { ERRORS } from '../shared/protocol.js'
import { BoardError, invalid } from './errors.js'
import { normalizeMessage, requireId } from './records.js'
import { nodeLineage, writableCard } from './tree.js'

const CONTEXT_BODY_LIMIT = 1500
const CONTEXT_PATH_LIMIT = 1500

function truncate(value, limit) {
  if (value.length <= limit) return value
  // slice counts UTF-16 units. Avoid leaving half of a supplementary character.
  return value.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…'
}

function formatIdeaPath(titles) {
  const separator = ' → '
  const fullLength = titles.reduce((sum, title) => sum + title.length, (titles.length - 1) * separator.length)
  if (fullLength <= CONTEXT_PATH_LIMIT) return titles.join(separator)

  // Card titles are capped at MAX_TITLE. Reserve their space before selecting
  // a contiguous suffix, always keeping the selected node's name.
  const prefix = titles[0] + separator + '…' + separator
  const selected = truncate(titles.at(-1), CONTEXT_PATH_LIMIT - prefix.length)
  const suffix = [selected]
  let used = prefix.length + selected.length
  for (let i = titles.length - 2; i > 0; i--) {
    const cost = separator.length + titles[i].length
    if (used + cost > CONTEXT_PATH_LIMIT) break
    used += cost
    suffix.push(titles[i])
  }
  return prefix + suffix.reverse().join(separator)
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
function buildDiscussionPrompt(card, message, pathTitles) {
  const body = card.body.length > CONTEXT_BODY_LIMIT
    ? `${card.body.slice(0, CONTEXT_BODY_LIMIT)}…`
    : card.body
  return [
    '【白板卡片】',
    `标题：${card.title}`,
    `类型：${card.kind}`,
    ...(pathTitles ? [`想法路径：${formatIdeaPath(pathTitles)}`] : []),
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
  let card = writableCard(cards, cardId)
  let node
  let source
  let pathTitles
  if (input.nodeId !== undefined) {
    if (input.sourceThreadId !== undefined) invalid('nodeId and sourceThreadId are mutually exclusive')
    const id = requireId(input.nodeId, 'nodeId is malformed')
    const saved = threads.get(id)
    if (saved && saved.cardId !== cardId) invalid('idea node belongs to another card')
    if (saved?.archivedAt) invalid('restore the archived node before starting a discussion')
    // An existing binding can be opened even if a legacy parent record was lost.
    if (saved?.sessionId) return { sessionId: saved.sessionId, thread: saved, card }
    const chain = nodeLineage(threads, card, id)
    node = chain[0]
    source = chain.slice(1).find((ancestor) => ancestor.sessionId)
    pathTitles = chain.map((ancestor) => ancestor.kind === 'root' ? card.title : ancestor.title).reverse()
  } else if (input.sourceThreadId !== undefined) {
    requireId(input.sourceThreadId, 'sourceThreadId is malformed')
    source = threads.get(input.sourceThreadId)
    if (!source) throw new BoardError(404, ERRORS.notFound)
    if (source.cardId !== card.id) invalid('sourceThreadId belongs to another card')
    if (!source.sessionId) invalid('sourceThreadId has no session to fork')
  }

  const message = normalizeMessage(input.message)
  const workspaces = ctx.get('workspaceController')
  const sessions = ctx.get('sessionController')
  if (!workspaces || !sessions) {
    throw new BoardError(503, ERRORS.discuss, { message: 'the harness workspace/session services are not available' })
  }

  const dir = await ensureProjectDir(card)
  const workspace = await registerWorkspace(workspaces, card, dir)
  if (card.projectPath !== dir) {
    card = await cards.update(cardId, (current) => ({
      ...current, projectPath: dir, updatedAt: new Date().toISOString(), rev: current.rev + 1,
    }))
  }

  const sessionId = source ? await forkSession(sessions, source)
    : (await sessions.create({ workspaceId: workspace.workspaceId }))?.sessionId
  if (typeof sessionId !== 'string' || !sessionId.length) throw new Error('session creation returned no session id')

  let thread
  if (node?.kind === 'idea') {
    // Keep the logical parent even when the native session came from a more distant ancestor.
    thread = await threads.update(node.id, (current) => ({
      ...current, sessionId, ...(source ? { parentSessionId: source.sessionId } : {}), rev: current.rev + 1,
    }))
  } else {
    const number = [...threads.entries()].filter(([, row]) => row.cardId === cardId && row.kind === 'discussion').length + 1
    let title = card.title
    if (!node) {
      title = source ? `${truncate(card.title, 30)} · 分叉 ${number}` : `${truncate(card.title, 36)} · 讨论 ${number}`
    }
    thread = {
      id: node ? cardId : randomUUID(),
      kind: node ? 'root' : 'discussion',
      cardId, sessionId, title, createdAt: new Date().toISOString(),
      archivedAt: null, nativeArchivedAt: null, rev: 1,
      ...(source ? { parentThreadId: source.id, parentSessionId: source.sessionId } : {}),
    }
    await threads.put(thread.id, thread)
  }

  // Persist the binding before the prompt. If DSH accepts the prompt but its
  // response is lost, reopening this node cannot submit it a second time.
  const result = { sessionId, thread, card }
  await renameNativeSession(ctx, sessionId, thread.title)
  try {
    await sessions.prompt({
      requestId: `cardbench-${randomUUID()}`,
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: buildDiscussionPrompt(card, message, pathTitles) }],
    }, AbortSignal.timeout(30000))
  } catch (error) {
    throw new BoardError(502, ERRORS.prompt, { ...result, message: String(error?.message ?? error) })
  }
  return result
}
