import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { ERRORS } from '../shared/protocol.js'
import { pendingThreadAction } from '../shared/thread-status.js'
import { truncate } from '../shared/text.js'
import { BoardError, invalid } from './errors.js'
import { normalizeMessage, requireId, requireNewId } from './records.js'
import { nodeLineage, writableCard } from './tree.js'
import { recoveryRequired, saveDiscussion } from './discussion-journal.js'
import { advanceDiscussion, checkProposedId, isSessionArchived } from './session-start.js'

const CONTEXT_BODY_LIMIT = 1500
const CONTEXT_PATH_LIMIT = 1500

function requireAvailableDiscussion(ctx, thread) {
  if (pendingThreadAction(thread)) invalid('finish the node archive operation before starting a discussion')
  if (thread?.archivedAt || isSessionArchived(ctx, thread?.sessionId)) {
    invalid('restore the archived node or session before starting a discussion')
  }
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

export function projectPathFor(cardId) {
  return path.join(dshHome(), 'cardbench', 'projects', cardId)
}

/**
 * Ensure the project directory and its ownership manifest. Only ever writes
 * inside our own project root; an unknown or foreign manifest aborts instead
 * of being overwritten.
 */
async function ensureProjectDir(card) {
  const ownerId = card.projectOwnerId ?? card.id
  const dir = typeof card.projectPath === 'string' && card.projectPath.length > 0
    ? card.projectPath
    : projectPathFor(ownerId)
  await fs.mkdir(dir, { recursive: true })

  const manifestPath = path.join(dir, '.cardbench.json')
  async function checkOwner() {
    const raw = await fs.readFile(manifestPath, 'utf8')
    let manifest
    try {
      manifest = JSON.parse(raw)
    } catch {
      throw new Error(`project manifest is unreadable: ${manifestPath}`)
    }
    if (manifest?.cardId !== ownerId) {
      throw new Error(`project directory belongs to another card: ${dir}`)
    }
  }
  try {
    await checkOwner()
    return dir
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  // Two promoted roots can start their first discussion in the same project concurrently.
  // Publish a complete ownership marker without overwriting the other starter's marker.
  const pending = path.join(dir, `.cardbench-${randomUUID()}.tmp`)
  await fs.writeFile(pending, JSON.stringify({ schemaVersion: 1, cardId: ownerId }) + '\n', { flag: 'wx' })
  try {
    await fs.link(pending, manifestPath)
  } catch (error) {
    if (error.code === 'EEXIST') await checkOwner()
    else if (['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS'].includes(error.code)) {
      // Filesystems without hard links can still create the marker exclusively.
      try { await fs.copyFile(pending, manifestPath, fs.constants.COPYFILE_EXCL) } catch (copyError) {
        if (copyError.code !== 'EEXIST') throw copyError
        await checkOwner()
      }
    } else throw error
  } finally {
    await fs.unlink(pending)
  }
  return dir
}

/** Compose the first-message context block for a discussion. */
function buildDiscussionPrompt(card, message, pathTitles) {
  const body = truncate(card.body, CONTEXT_BODY_LIMIT)
  return [
    '【白板卡片】',
    `标题：${card.title}`,
    `类型：${card.kind}`,
    ...(pathTitles ? [`节点路径：${formatIdeaPath(pathTitles)}`] : []),
    body.length > 0 ? '正文：' : '正文：（空）',
    body,
    '',
    '【说明】以上是白板卡片的内容，本次讨论围绕它展开。',
    '',
    `（用户）${message}`,
  ].join('\n')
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

async function runStart(ctx, cards, threads, card, action) {
  try {
    return await advanceDiscussion(ctx, cards, threads, card, action)
  } catch (error) {
    if (error instanceof BoardError) throw error
    const latest = cards.get(card.id)
    if (latest.pendingDiscussion) throw recoveryRequired(latest, 'The start could not finish. Its saved progress is available for recovery.')
    throw error
  }
}

/** Start or open a node/standalone discussion. Recovery only advances a matching durable operation. */
export async function startDiscussion(ctx, cards, threads, cardId, input) {
  let card = writableCard(cards, cardId)
  const operationId = input.operationId === undefined ? undefined : requireNewId(input.operationId, 'operationId')
  const completed = operationId && [...threads.entries()].find(([, row]) =>
    row.cardId === cardId && row.operationId === operationId)?.[1]
  const pending = card.pendingDiscussion
  const dismissed = completed?.startDismissed || (operationId && card.dismissedDiscussionIds?.includes(operationId))
  if (input.recovery !== undefined) {
    if (!['resume', 'dismiss'].includes(input.recovery) || !operationId ||
      input.message !== undefined || input.nodeId !== undefined || input.sourceThreadId !== undefined) invalid('invalid recovery command')
    if (pending?.operationId === operationId) return runStart(ctx, cards, threads, card, input.recovery)
    if (dismissed && input.recovery !== 'dismiss') throw recoveryRequired(card, 'This start was dismissed. Refresh the card.')
    if (completed) return { card, thread: completed, sessionId: completed.sessionId }
    if (dismissed) return { card }
    throw recoveryRequired(card, 'This start is no longer pending. Refresh the card.')
  }
  if (dismissed) invalid('this start was dismissed; use a new operationId')
  // A binding is saved before attachment and first-message admission. An ordinary
  // replay must not acknowledge the original start while either is unfinished.
  if (pending && (pending.operationId === operationId || pending.nodeId === input.nodeId)) {
    throw recoveryRequired(card, 'Resolve this unfinished start before opening its discussion.')
  }
  if (completed) {
    const sameTarget = input.nodeId === undefined
      ? completed.kind === 'discussion' && completed.parentThreadId === input.sourceThreadId
      : completed.id === input.nodeId && input.sourceThreadId === undefined
    if (!sameTarget) invalid('operationId belongs to another discussion')
    return { card, thread: completed, sessionId: completed.sessionId }
  }
  let node
  let source
  let pathTitles
  if (input.nodeId !== undefined) {
    if (input.sourceThreadId !== undefined) invalid('nodeId and sourceThreadId are mutually exclusive')
    const id = requireId(input.nodeId, 'nodeId is malformed')
    const saved = threads.get(id)
    if (saved && saved.cardId !== cardId) invalid('node belongs to another card')
    requireAvailableDiscussion(ctx, saved)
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

  if (source) requireAvailableDiscussion(ctx, source)
  if (card.pendingDiscussion) throw recoveryRequired(card, 'Resolve the unfinished discussion before starting another.')
  const message = normalizeMessage(input.message)
  const workspaces = ctx.get('workspaceController')
  const sessions = ctx.get('sessionController')
  const store = ctx.get('sessions')
  if (typeof workspaces?.create !== 'function' || typeof sessions?.[source ? 'fork' : 'create'] !== 'function' ||
    typeof sessions.prompt !== 'function' || typeof store?.get !== 'function' || typeof store.flush !== 'function' ||
    !ctx.get('sessionPersistence')) {
    throw new BoardError(503, ERRORS.discuss, { message: 'the harness workspace/session services are not available' })
  }

  const dir = await ensureProjectDir(card)
  const workspace = await registerWorkspace(workspaces, card, dir)
  if (card.projectPath !== dir) {
    card = await cards.update(cardId, (current) => ({
      ...current, projectPath: dir, updatedAt: new Date().toISOString(), rev: current.rev + 1,
    }))
  }

  let title = node?.kind === 'idea' ? node.title : card.title
  if (!node) {
    const number = [...threads.entries()].filter(([, row]) => row.cardId === cardId && row.kind === 'discussion').length + 1
    title = source ? `${truncate(card.title, 30)} · 分叉 ${number}` : `${truncate(card.title, 36)} · 讨论 ${number}`
  }
  const start = {
    operationId: operationId ?? randomUUID(), nodeId: node?.id ?? randomUUID(),
    kind: node?.kind ?? 'discussion', phase: 'allocating', mode: source ? 'fork' : 'create',
    workspaceId: workspace.workspaceId, title, prompt: buildDiscussionPrompt(card, message, pathTitles),
    requestId: `cardbench-${randomUUID()}`,
    ...(source ? { parentSessionId: source.sessionId } : { requestedSessionId: `session-${randomUUID()}` }),
    ...(!node && source ? { parentThreadId: source.id } : {}),
  }
  if (start.mode === 'create') start.exactIdChecked = await checkProposedId(sessions, start.requestedSessionId)
  card = await saveDiscussion(cards, cardId, start)
  return runStart(ctx, cards, threads, card, 'start')
}
