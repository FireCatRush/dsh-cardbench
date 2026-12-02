import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBoard } from '../src/host/board.js'
import { domainSpec } from '../src/host/records.js'

class Rows extends Map {
  constructor(name) { super(); this.schema = domainSpec.tables[name].valueSchema }
  put(id, value) {
    if (this.rejectClear && this.get(id)?.pendingDiscussion && !value.pendingDiscussion) throw Error('interrupted clear')
    this.set(id, structuredClone(this.schema.parse(value)))
    return value
  }
  update(id, transform) { return this.put(id, transform(this.get(id))) }
}

// Use an isolated project directory and reopen the same persisted rows for each replay.
async function checkReplay(fault, directory) {
  const cards = new Rows('cards'), threads = new Rows('threads')
  const domain = { table: name => ({ cards, threads })[name] }
  const accepted = new Set(), prompts = [], sessions = new Set()
  const workspace = { workspaceId:'workspace', sessionIds:[], attachSession(id) {
    if (fault === 'attach') throw Error('attachment unavailable')
    this.sessionIds.push(id)
  } }
  const services = {
    workspaceRegistry:{ get:() => workspace }, workspaceController:{ create:() => ({ created:false, workspace }) },
    sessions:{ get:id => sessions.has(id) && {id}, flush:() => true }, sessionPersistence:{},
    sessionController:{
      create({sessionId}) {
        sessions.add(sessionId)
        if (fault === 'attach') throw Object.assign(Error('attachment failed'), {
          code:'session/workspace-attach-failed', details:{ workspaceId:workspace.workspaceId, sessionId },
        })
        workspace.sessionIds.push(sessionId)
        return {sessionId}
      },
      prompt({requestId}) {
        prompts.push(requestId)
        if (fault === 'reject') throw Object.assign(Error('offline'), {code:'session/model-unavailable'})
        accepted.add(requestId)
        if (fault === 'lost') throw Error('native admission receipt lost')
      },
    },
  }
  const open = () => createBoard({ get:name => services[name] }, domain)
  const board = open(), card = await board.createCard({title:'Replay'}, 'human')
  cards.update(card.id, row => ({...row, projectPath:join(directory,card.id)}))
  const request = {cardId:card.id,nodeId:card.id,operationId:'attempt',message:'First question'}
  const recover = recovery => open().discuss({cardId:card.id,operationId:request.operationId,recovery})
  const phase = fault === 'attach' ? 'binding' : fault === 'reject' ? 'rejected' : 'prompt'
  await assert.rejects(board.discuss(request), error => error.details.card.pendingDiscussion.phase === phase)
  const sessionId = threads.get(card.id).sessionId
  const attempts = prompts.length
  const needsRecovery = error => error.status === 409 && error.code === 'discussion_recovery_required' &&
    error.details.card.pendingDiscussion.phase === phase
  await assert.rejects(open().discuss(request), needsRecovery)
  await assert.rejects(open().discuss({cardId:card.id,nodeId:card.id,message:'Retry without an operation ID'}), needsRecovery)
  assert.equal(prompts.length, attempts)
  if (fault === 'attach') {
    await assert.rejects(recover('dismiss'), needsRecovery)
    assert.deepEqual(workspace.sessionIds, [])
    fault = null
    cards.rejectClear = true
    await assert.rejects(recover('dismiss'), needsRecovery)
    cards.rejectClear = false
    assert.deepEqual(workspace.sessionIds, [sessionId])
    await assert.rejects(recover('resume'), {code:'discussion_recovery_required'})
    assert.equal(cards.get(card.id).pendingDiscussion, undefined)
    assert.equal((await recover('dismiss')).sessionId, sessionId)
    await assert.rejects(open().discuss(request), {code:'invalid_payload'})
    assert.equal((await open().discuss({cardId:card.id,nodeId:card.id})).sessionId, sessionId)
    assert.equal(prompts.length, 0)
  } else {
    fault = null
    assert.equal((await recover('resume')).sessionId, sessionId)
    assert.equal((await open().discuss(request)).sessionId, sessionId)
    assert.equal(prompts.length, 2)
    assert.equal(new Set(prompts).size, 1)
    assert.equal(accepted.size, 1)
  }
  assert.equal(sessions.size, 1)
}

const directory = await mkdtemp(join(tmpdir(), 'cardbench-replay-'))
try {
  for (const fault of ['reject','lost','attach']) await checkReplay(fault, directory)
} finally { await rm(directory, {recursive:true,force:true}) }
console.log('OK: first-message replays require explicit recovery, retained sessions finish attachment before dismissal')
