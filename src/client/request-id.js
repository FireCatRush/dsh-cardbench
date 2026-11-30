/** getRandomValues also works when DSH Web is served from a local network address. */
export function newRequestId() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)),
    word => word.toString(16).padStart(8, '0')).join('')
}
