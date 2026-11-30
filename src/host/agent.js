import { KINDS } from '../shared/protocol.js'

// A raw ToolDefinition (no `defineTool` import) because a linked bundle must
// stay dependency-free (P13). `parameters` is the supported JSON Schema subset
// that the registry validates before exposing the tool to a model.

const TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['list', 'get', 'create', 'update', 'archive', 'restore'],
      description: 'Operation to perform.',
    },
    id: { type: 'string', description: 'Card id for get/update/archive/restore.' },
    title: { type: 'string', description: 'Card title for create/update; at most 200 characters.' },
    body: { type: 'string', description: 'Card body for create/update; at most 4000 characters.' },
    kind: { type: 'string', enum: [...KINDS], description: 'Sticky-note kind.' },
    ifRev: { type: 'integer', description: 'Current card revision; required for update/archive/restore.' },
    includeArchived: { type: 'boolean', description: 'Also list archived cards.' },
    limit: { type: 'integer', description: 'Maximum cards returned by list; default 50, max 200.' },
  },
  required: ['action'],
}

const TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    ok: { type: 'boolean' },
    action: { type: 'string' },
    card: { type: 'object', additionalProperties: true },
    cards: { type: 'array', items: { type: 'object', additionalProperties: true } },
    threads: { type: 'array', items: { type: 'object', additionalProperties: true } },
    message: { type: 'string' },
  },
  required: ['ok', 'action'],
}

function renderToolResult(_args, value) {
  const lines = []
  if (value?.ok === false && value.message) lines.push(value.message)
  if (Array.isArray(value?.cards)) {
    lines.push(`${value.cards.length} card(s)`)
    for (const card of value.cards) {
      const discussions = card.discussions > 0 ? `  ${card.discussions} discussion(s)` : ''
      const ideas = card.ideaNodes > 0 ? `  ${card.ideaNodes} idea node(s)` : ''
      const pending = card.pendingAction ? `  pending ${card.pendingAction}` : ''
      lines.push(`- ${card.id}  [${card.kind}/${card.status}] ${card.title}  rev ${card.rev}${discussions}${ideas}${pending}`)
    }
  } else if (value?.card) {
    const card = value.card
    lines.push(`${card.title}  [${card.kind}/${card.status}]  rev ${card.rev}  id ${card.id}`)
    if (card.pendingAction) lines.push(`pending: ${card.pendingAction}`)
    if (card.projectPath) lines.push(`project: ${card.projectPath}`)
    if (card.body) lines.push(card.body)
    if (Array.isArray(value.threads)) {
      for (const thread of value.threads) {
        const parent = thread.kind === 'root' ? '' : `  parent ${thread.parentThreadId ?? card.id}`
        lines.push(`- [${thread.kind}] ${thread.archivedAt ? '(archived) ' : ''}${thread.title}  id ${thread.id}${parent}  ${thread.sessionId ?? '(no session yet)'}`)
      }
    }
  } else if (value?.ok !== false && value?.message) {
    lines.push(value.message)
  }
  return [{ type: 'text', text: lines.join('\n') || 'ok' }]
}

async function executeAction(board, args) {
  const action = typeof args?.action === 'string' ? args.action : ''
  switch (action) {
    case 'list': return { ok: true, action, cards: board.listCards(args) }
    case 'get': return { ok: true, action, ...board.getCard(args.id) }
    case 'create': return { ok: true, action, card: await board.createCard(args, 'agent') }
    case 'update': return { ok: true, action, card: await board.updateCard(args.id, args.ifRev, args) }
    case 'archive':
    case 'restore': return { ...await board.changeCardStatus(args.id, args.ifRev, action), action }
    default: throw new Error(`unknown action: ${action}`)
  }
}

/** Register the optional DSH Agent tool over the same board instance as the Fetch API. */
export function registerAgent(ctx, withBoard) {
  const tool = {
    name: 'cardbench',
    description: 'Read and edit Cardbench sticky notes. Archive also archives linked DSH sessions; restore reopens sessions archived by the card. Active sessions can block archival. Retry a pending action with the latest card rev. Update, archive and restore require ifRev.',
    parameters: TOOL_PARAMETERS,
    output: { schema: TOOL_OUTPUT_SCHEMA, render: renderToolResult },
    execute: (args) => withBoard((board) => executeAction(board, args)),
  }

  try {
    ctx.inject(['tools'], (scope) => {
      scope.effect(() => {
        try {
          return scope.tools.register(tool)
        } catch (error) {
          console.error('[cardbench] agent tool registration failed', error)
          return () => {}
        }
      }, 'cardbench: agent tool')
    })
  } catch (error) {
    console.error('[cardbench] tools service injection failed', error)
  }
}
