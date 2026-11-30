/**
 * Register React components for displayable block types. The stored card body
 * remains a string; the renderer never interprets it as HTML or executable code.
 */
export class BlockRenderers {
  #components = new Map()

  register(type, component) {
    if (typeof type !== 'string' || !type || typeof component !== 'function') throw new TypeError('Expected a block type and component')
    if (this.#components.has(type)) throw new Error('Block renderer already registered: ' + type)
    const registration = { component }
    this.#components.set(type, registration)
    return () => {
      if (this.#components.get(type) === registration) this.#components.delete(type)
    }
  }

  get(type) { return this.#components.get(type)?.component }
}

/** Recognize complete fenced code blocks; keep incomplete fences as editable text. */
export function readNoteBlocks(body) {
  const blocks = []
  const fences = /^```(?<language>[\w.+#-]*)[^\S\r\n]*\r?\n(?<code>[\s\S]*?)^```[^\S\r\n]*(?=\r?$)/gm
  let textStart = 0
  for (const match of body.matchAll(fences)) {
    if (match.index > textStart) blocks.push({ type: 'text', text: body.slice(textStart, match.index) })
    const { language, code } = match.groups
    blocks.push({ type: 'code', language, text: code.replace(/\r?\n$/, '') })
    textStart = match.index + match[0].length
    if (body.startsWith('\r\n', textStart)) textStart += 2
    else if (body[textStart] === '\n') textStart++
  }
  if (textStart < body.length) blocks.push({ type: 'text', text: body.slice(textStart) })
  return blocks
}

/** Supply a reader and registry to extend the set of displayable blocks. */
export function createContentView(React, { read = readNoteBlocks, registry = new BlockRenderers() } = {}) {
  const h = React.createElement
  if (!registry.get('text')) {
    registry.register('text', ({ block, preview }) =>
      h('p', { className: preview ? 'cb-note-body' : 'cb-drawer-text' }, block.text))
  }
  if (!registry.get('code')) {
    registry.register('code', ({ block, preview }) =>
      h('pre', { className: preview ? 'cb-code cb-code-preview' : 'cb-code' },
        h('code', { 'data-language': block.language || undefined }, block.text)))
  }

  return function CardBody({ body, preview = false }) {
    const blocks = read(body)
    // The grid stays scannable; the detail pane shows every block.
    const visible = preview ? blocks.slice(0, 1) : blocks
    return h(React.Fragment, null, visible.map((block, i) =>
      h(registry.get(block.type) ?? registry.get('text'), { key: i, block, preview })))
  }
}
