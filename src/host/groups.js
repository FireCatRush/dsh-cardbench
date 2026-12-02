import { randomUUID } from 'node:crypto'
import { DEFAULT_GROUPS, MAX_GROUP_NAME } from '../shared/groups.js'
import { KINDS } from '../shared/protocol.js'
import { BoardError, checkRevision, invalid } from './errors.js'

const customKey = /^g-[a-f0-9]{32}$/u
const builtins = { idea: ['想法', 'Idea'], reference: ['参考', 'Reference'], reminder: ['提醒', 'Reminder'] }
const normalize = text => text.trim().normalize('NFKC').toLowerCase()
const reserved = ['全部分组', '未分组', 'All groups', 'Ungrouped'].map(normalize)

function validName(name) {
  return typeof name === 'string' && name.trim().length > 0 && name.trim() === name &&
    name.length <= MAX_GROUP_NAME && !/[\u0000-\u001f\u007f]/u.test(name)
}

function parseGroup(row) {
  if (!row || typeof row.id !== 'string' || (!KINDS.includes(row.id) && !customKey.test(row.id)) ||
      !Number.isSafeInteger(row.rev) || row.rev < 1 || typeof row.deleted !== 'boolean' ||
      !(KINDS.includes(row.id) && row.name === null || validName(row.name))) {
    throw new TypeError('invalid stored group')
  }
  return row
}

export const groupsTableSpec = { valueSchema: {
  parse: parseGroup,
  safeParse(value) {
    try { return { success: true, data: parseGroup(value) } }
    catch (error) { return { success: false, error } }
  },
} }

export function groupDirectory(domain, withLock) {
  const table = () => domain.table('groups')
  function list() {
    const records = new Map(DEFAULT_GROUPS.map(group => [group.id, group]))
    for (const [id, row] of table()?.entries() ?? []) records.set(id, row)
    return [...records.values()]
  }
  function find(id) {
    return table()?.get(id) ?? DEFAULT_GROUPS.find(group => group.id === id)
  }
  function assign(input) {
    if (input.groupId === undefined) return
    if (input.groupId === null) return
    const group = find(input.groupId)
    if (!group || group.deleted) throw new BoardError(409, 'group_unavailable', { message: 'Choose an available group.' })
  }
  function checkName(input, id) {
    if (typeof input !== 'string' || !validName(input.trim())) invalid('invalid group name')
    const name = input.trim()
    const key = normalize(name)
    if (reserved.includes(key) || list().some(group => group.id !== id && !group.deleted &&
      (group.name === null ? builtins[group.id] : [group.name]).some(alias => normalize(alias) === key))) {
      throw new BoardError(409, 'group_name_taken', { message: 'This group name is already used.' })
    }
    return name
  }
  async function write(row) {
    await table().put(row.id, row)
    return row
  }
  return {
    list, assign,
    createGroup(input) {
      return withLock('groups:directory', async () => {
        const id = input.id ?? 'g-' + randomUUID().replaceAll('-', '')
        if (typeof id !== 'string' || !customKey.test(id)) invalid('invalid new group ID')
        const existing = find(id)
        if (existing) {
          if (!existing.deleted && typeof input.name === 'string' && existing.name === input.name.trim()) return existing
          throw new BoardError(409, 'group_id_used')
        }
        return write({ id, name: checkName(input.name, id), rev: 1, deleted: false })
      })
    },
    change(input, deleted) {
      return withLock('groups:directory', async () => {
        const current = find(input.id)
        if (!current) throw new BoardError(404, 'group_unavailable')
        if (!Number.isSafeInteger(input.ifRev) || input.ifRev < 1) invalid('ifRev is required')
        if (current.deleted && deleted) return current
        checkRevision(current, input.ifRev, 'group')
        if (current.deleted) throw new BoardError(409, 'group_unavailable')
        const name = deleted ? current.name : checkName(input.name, current.id)
        if (!deleted && current.name === name) return current
        return write({ ...current, name, deleted, rev: current.rev + 1 })
      })
    },
  }
}
