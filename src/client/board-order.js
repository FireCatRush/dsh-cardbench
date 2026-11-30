/**
 * Browser-local presentation order. The host continues to own card records.
 * Keep the active board and archive independent, including during a search.
 */
export class BoardOrder {
  #storage
  #key
  #orders = { active: [], archived: [] }
  #listeners = new Set()
  #revision = 0
  #events

  constructor(storage, key, events) {
    this.#storage = storage
    this.#key = key
    this.#events = events
    for (const scope of ['active', 'archived']) this.#read(scope)
  }

  #read(scope) {
    try {
      const stored = JSON.parse(this.#storage?.getItem(this.#key + '.' + scope) ?? 'null')
      this.#orders[scope] = Array.isArray(stored) ? [...new Set(stored.filter(id => typeof id === 'string'))] : []
    } catch { /* A blocked or old browser preference starts with the host order. */ }
  }

  #refresh = event => {
    if (event.storageArea !== this.#storage) return
    const changed = ['active', 'archived'].filter(scope => !event.key || event.key === this.#key + '.' + scope)
    if (!changed.length) return
    for (const scope of changed) this.#read(scope)
    this.#notify()
  }

  #notify() {
    this.#revision++
    for (const listener of this.#listeners) listener()
  }

  getSnapshot = () => this.#revision
  subscribe = listener => {
    if (!this.#listeners.size) this.#events?.addEventListener('storage', this.#refresh)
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
    const from = visibleIds.indexOf(id)
    const to = visibleIds.indexOf(targetId)
    if (from < 0 || to < 0 || from === to || !cards.length) return false
    const reordered = [...visibleIds]
    reordered.splice(from, 1)
    reordered.splice(to, 0, id)
    const visible = new Set(visibleIds)
    let next = 0
    const scope = cards[0].status
    this.#orders[scope] = this.arrange(cards).map(card => visible.has(card.id) ? reordered[next++] : card.id)
    try {
      this.#storage?.setItem(this.#key + '.' + scope, JSON.stringify(this.#orders[scope]))
    } catch { /* Keep in-memory ordering. */ }
    this.#notify()
    return true
  }
}
