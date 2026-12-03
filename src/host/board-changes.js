/** A changing revision and a one-shot wakeup for readers of that exact revision. */
export function changeCounter() {
  let revision = 0
  let next
  return {
    get revision() { return revision },
    get signal() { return (next ??= new AbortController()).signal },
    changed() {
      revision++
      const previous = next
      next = undefined
      previous?.abort()
    },
  }
}
