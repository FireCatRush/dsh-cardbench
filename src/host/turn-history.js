import { BoardError } from './errors.js'

const MAX_PAGES = 64
const MAX_EVENTS = 16000
const MAX_TEXT_UNITS = 1_000_000

function invalidHistory() {
  throw new BoardError(502, 'history_invalid', { message: 'DSH returned an inconsistent session history page.' })
}

function overBudget() {
  throw new BoardError(422, 'history_limit', { message: 'The latest turn exceeds the history read limit.' })
}

function messageText(content, budget) {
  if (!Array.isArray(content)) invalidHistory()
  const blocks = []
  let length = 0
  for (const block of content) {
    if (block?.type !== 'text') continue
    if (typeof block.text !== 'string') invalidHistory()
    length += block.text.length + (blocks.length ? 1 : 0)
    if (length > budget) overBudget()
    blocks.push(block.text)
  }
  const text = blocks.join('\n')
  return text.trim().length ? text : ''
}

/** Messages arrived newest first. Keep all human inputs and the last text-bearing committed reply. */
function projectTurn(start, end, messages, cursor) {
  const number = start.data?.turn
  if (!Number.isSafeInteger(number) || number < 0 || (end && end.turn !== number)) invalidHistory()
  const questions = []
  let answer = null
  let remaining = MAX_TEXT_UNITS
  for (const { seq, turn, content, type } of messages) {
    let text
    if (type === 'assistant/message') {
      if (turn !== number) invalidHistory()
      if (answer) continue
      text = messageText(content, remaining)
      if (text) answer = { seq, text }
    } else {
      text = messageText(content, remaining)
      if (text) questions.push({ seq, text })
    }
    remaining -= text.length
  }
  return {
    state: 'turn', cursor,
    turn: { number, startSeq: start.seq, questions: questions.reverse(), answer, endReason: end?.reason.kind ?? null },
  }
}

/**
 * Read the newest turn started by this session using only the cold-safe rc.5
 * events API. The cursor pins an inclusive snapshot; beforeSeq is exclusive.
 * Branches can contain many inherited boundaries and ordinary resume markers.
 */
export async function readLatestTurn(sessions, sessionId, signal = new AbortController().signal) {
  signal.throwIfAborted()
  if (typeof sessions?.events !== 'function') {
    throw new BoardError(503, 'history_unavailable', { message: 'The DSH session history service is unavailable.' })
  }

  const address = { kind: 'session', sessionId }
  const messages = []
  let cursor
  let beforeSeq
  let end
  let scanned = 0
  for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex++) {
    const page = await sessions.events({
      address, maxMessages: 32, turnWindow: { minMessages: 1, minTurns: 1 },
      ...(beforeSeq === undefined ? {} : { throughSeq: cursor, beforeSeq }),
    }, signal)
    signal.throwIfAborted()
    if (!Number.isSafeInteger(page?.cursor) || page.cursor < -1 ||
      (cursor !== undefined && page.cursor !== cursor) ||
      !Array.isArray(page.records) || typeof page.hasMore !== 'boolean') invalidHistory()
    cursor = page.cursor
    const lastSeq = beforeSeq === undefined ? cursor : beforeSeq - 1
    const firstSeq = lastSeq - page.records.length + 1
    // rc.5 returns the complete contiguous slice, including unrecognized events.
    if (firstSeq < 0 || page.hasMore !== (firstSeq > 0) ||
      (page.records.length === 0 && lastSeq !== -1)) invalidHistory()

    for (let i = page.records.length - 1; i >= 0; i--) {
      const entry = page.records[i]
      const event = entry?.event
      if (entry?.type !== 'event' || event?.seq !== firstSeq + i || typeof event.type !== 'string') invalidHistory()
      if (++scanned > MAX_EVENTS) overBudget()
      if (event.type === 'session/end-seed' && event.data?.inherited === true) {
        // Synthetic closers for a forked-open parent are *after* this marker
        // and have no branch-local turn/start. Never surface that parent's turn.
        return { state: 'empty', cursor, inherited: true }
      }
      if (event.type === 'turn/start') return projectTurn(event, end, messages, cursor)
      if (event.type === 'turn/end') {
        if (end || !Number.isSafeInteger(event.data?.turn) || typeof event.data?.reason?.kind !== 'string' ||
          !event.data.reason.kind.length) invalidHistory()
        end = event.data
        messages.length = 0 // Ignore any records outside the closed turn.
      } else if (event.surfaceOp === 'append' && (event.type === 'assistant/message' ||
        (event.type === 'user/message' && event.data?.source?.kind === 'user'))) {
        // Surface replacements are model-only. Attempt streams, injected
        // instructions and tool results never enter this transcript.
        const data = event.data
        const content = event.type === 'assistant/message' ? data?.message?.content : data.content
        if (!Array.isArray(content)) invalidHistory()
        // Do not retain stream, tool or reasoning payloads from prior pages.
        messages.push({ type: event.type, seq: event.seq, turn: data.turn, content: content.filter(block => block?.type === 'text') })
      }
    }
    if (!page.hasMore) {
      if (end || messages.length) invalidHistory()
      return { state: 'empty', cursor }
    }
    beforeSeq = firstSeq
  }
  overBudget()
}
