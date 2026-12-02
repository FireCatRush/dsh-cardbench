import { KINDS } from '../shared/protocol.js'
import { publicBoardResult } from './discussion-journal.js'
import { BoardError } from './errors.js'

// A raw ToolDefinition (no `defineTool` import) because a linked bundle must
// stay dependency-free (P13). `parameters` is the supported JSON Schema subset
// that the registry validates before exposing the tool to a model.

const TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['list', 'get', 'create', 'update', 'insertBlock', 'replaceBlock', 'archive', 'restore'],
      description: 'Operation to perform.',
    },
    id: { type: 'string', description: 'Target card id for all actions except list and create.' },
    title: { type: 'string', description: 'Card title for create/update; at most 200 characters.' },
    body: { type: 'string', description: 'Card body for create/update; at most 4000 characters.' },
    kind: { type: 'string', enum: [...KINDS], description: 'Sticky-note kind.' },
    ifRev: { type: 'integer', description: 'Required for replaceBlock/update/archive/restore. Optional for insertBlock.' },
    block: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'Stable id within this card. Use the same id and content when retrying.' },
        type: { type: 'string', description: 'Producer-defined record type.' },
        version: { type: 'integer', description: 'Positive version of the record type.' },
        data: { description: 'JSON snapshot such as an object, array, string, number, boolean or null.' },
        source: {
          type: 'object', additionalProperties: false,
          properties: {
            provider: { type: 'string' }, externalId: { type: 'string' },
            label: { type: 'string' }, url: { type: 'string', description: 'Optional HTTP(S) source link.' },
          },
          required: ['provider'],
        },
      },
      required: ['id', 'type', 'version', 'data'],
    },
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
    block: { type: 'object', additionalProperties: true },
    inserted: { type: 'boolean' },
    replaced: { type: 'boolean' },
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
      const children = card.ideaNodes > 0 ? `  ${card.ideaNodes} child node(s)` : ''
      const pending = card.pendingAction ? `  pending ${card.pendingAction}` : ''
      lines.push(`- ${card.id}  [${card.kind}/${card.status}] ${card.title}  rev ${card.rev}${discussions}${children}${pending}`)
    }
  } else if (value?.card) {
    const card = value.card
    lines.push(`${card.title}  [${card.kind}/${card.status}]  rev ${card.rev}  id ${card.id}`)
    if (card.pendingAction) lines.push(`pending: ${card.pendingAction}`)
    if (card.projectPath) lines.push(`project: ${card.projectPath}`)
    if (card.body) lines.push(card.body)
    if (value.action === 'get') {
      for (const block of card.blocks ?? []) lines.push(JSON.stringify(block))
    } else if (value.action === 'insertBlock') {
      lines.push(value.inserted ? 'Inserted block ' + value.block.id : 'Block already present: ' + value.block.id)
    } else if (value.action === 'replaceBlock') {
      lines.push(value.replaced ? 'Updated block ' + value.block.id : 'Block already up to date: ' + value.block.id)
    }
    if (Array.isArray(value.threads)) {
      for (const thread of value.threads) {
        const parent = thread.kind === 'root' ? '' : `  parent ${thread.parentThreadId ?? card.id}`
        const label = thread.kind === 'idea' ? 'child node' : thread.kind
        lines.push(`- [${label}] ${thread.archivedAt ? '(archived) ' : ''}${thread.title}  id ${thread.id}${parent}  ${thread.sessionId ?? '(no session yet)'}`)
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
    case 'insertBlock':
    case 'replaceBlock': return { ok: true, action, ...await board[action](args) }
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
    description: 'Read and edit Cardbench sticky notes. Use insertBlock to attach a typed JSON snapshot and replaceBlock to update an existing block by id. Archive also archives linked DSH sessions; restore reopens sessions archived by the card. Active sessions can block archival. Retry a pending action with the latest card rev. ReplaceBlock, update, archive and restore require ifRev.',
    parameters: TOOL_PARAMETERS,
    output: { schema: TOOL_OUTPUT_SCHEMA, render: renderToolResult },
    async execute(args) {
      try {
        return publicBoardResult(await withBoard((board) => executeAction(board, args)))
      } catch (error) {
        if (error instanceof BoardError) throw new BoardError(error.status, error.code, publicBoardResult(error.details), error.message)
        throw error
      }
    },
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
