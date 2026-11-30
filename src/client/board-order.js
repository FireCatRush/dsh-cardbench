const boardScopes = ['active', 'archived']

/**
 * Browser-local presentation order. The host continues to own card records.
 * Keep the active board and archive independent, including during a search.
 */
export class BoardOrder {
  #storage
  #key
  #orders = { active: [], archived: [] }
  #lastStored = { active: null, archived: null }
  #listeners = new Set()
  #revision = 0
  #events

  constructor(storage, key, events) {
    this.#storage = storage
    this.#key = key
    this.#events = events
    this.#syncFromStorage(boardScopes)
  }

  #syncFromStorage(scopes) {
    let changed = false
    for (const scope of scopes) {
      try {
        const raw = this.#storage?.getItem(this.#key + '.' + scope) ?? null
        if (raw === this.#lastStored[scope]) continue
        const ids = JSON.parse(raw ?? 'null')
        this.#orders[scope] = Array.isArray(ids) ? [...new Set(ids.filter(id => typeof id === 'string'))] : []
        this.#lastStored[scope] = raw
        changed = true
      } catch { /* Keep the in-memory order if the preference is unreadable. */ }
    }
    if (changed) this.#notify()
  }

  #refresh = event => {
    if (event.storageArea !== this.#storage) return
    const scopes = boardScopes.filter(scope => !event.key || event.key === this.#key + '.' + scope)
    this.#syncFromStorage(scopes)
  }

  #notify() {
    this.#revision++
    for (const listener of this.#listeners) listener()
  }

  getSnapshot = () => this.#revision
  subscribe = listener => {
    if (!this.#listeners.size) {
      this.#events?.addEventListener('storage', this.#refresh)
      // Other windows may have reordered cards while this panel was closed.
      this.#syncFromStorage(boardScopes)
    }
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
      if (!this.#listeners.size) this.#events?.removeEventListener('storage', this.#refresh)
    }
  }

  /** Apply manual order to known cards; new cards retain their usual leading position. */
  arrange(cards) {
    if (!cards.length) return []
    const order = this.#orders[cards[0].status]
    if (!order?.length) return cards
    const byId = new Map(cards.map(card => [card.id, card]))
    const known = new Set(order)
    return [...cards.filter(card => !known.has(card.id)), ...order.filter(id => byId.has(id)).map(id => byId.get(id))]
  }

  /** Move to a visible slot. Hidden search results keep their slots. */
  move(cards, visibleIds, id, targetId) {
    const sourceIndex = visibleIds.indexOf(id)
    const targetIndex = visibleIds.indexOf(targetId)
    if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex || !cards.length) return false
    const reordered = [...visibleIds]
    reordered.splice(sourceIndex, 1)
    reordered.splice(targetIndex, 0, id)
    const visible = new Set(visibleIds)
    let nextVisible = 0
    const scope = cards[0].status
    this.#orders[scope] = this.arrange(cards).map(card => visible.has(card.id) ? reordered[nextVisible++] : card.id)
    try {
      if (this.#storage) {
        const raw = JSON.stringify(this.#orders[scope])
        this.#storage.setItem(this.#key + '.' + scope, raw)
        this.#lastStored[scope] = raw
      }
    } catch { /* Keep in-memory ordering. */ }
    this.#notify()
    return true
  }
}
