/** Local note parsers use unversioned keys. Stored blocks always specify a version. */
export class BlockRenderers {
  #components = new Map()
  #listeners = new Set()
  #revision = 0

  subscribe = listener => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }
  getSnapshot = () => this.#revision
  #changed() {
    this.#revision++
    for (const listener of this.#listeners) listener()
  }

  register(type, component, version) {
    if (typeof type !== 'string' || !type || typeof component !== 'function') throw new TypeError('Expected a block type and component')
    const key = JSON.stringify([type, version])
    if (this.#components.has(key)) throw new Error('Block renderer already registered: ' + key)
    const registration = { component }
    this.#components.set(key, registration)
    this.#changed()
    return () => {
      if (this.#components.get(key) !== registration) return
      this.#components.delete(key)
      this.#changed()
    }
  }

  get(type, version) { return this.#components.get(JSON.stringify([type, version]))?.component }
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

function createRendererBoundary(React) {
  return class RendererBoundary extends React.Component {
    state = { failed: false, block: this.props.block }
    static getDerivedStateFromProps({ block }, state) {
      return block === state.block ? null : { block, failed: false }
    }
    static getDerivedStateFromError() { return { failed: true } }
    render() { return this.state.failed ? this.props.fallback : this.props.children }
  }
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

  function RawData({ block, preview }) {
    return h('pre', { className: preview ? 'cb-code cb-code-preview' : 'cb-code' },
      JSON.stringify(block.data, null, preview ? undefined : 2))
  }

  // An installed renderer can fail independently of the rest of the whiteboard.
  let Boundary
  function StoredBlock({ block, preview }) {
    const revision = React.useSyncExternalStore(registry.subscribe, registry.getSnapshot, registry.getSnapshot)
    const Renderer = registry.get(block.type, block.version)
    const props = { block, preview }
    let content = h(RawData, props)
    if (Renderer) {
      Boundary ??= createRendererBoundary(React)
      content = h(Boundary, { key: revision, block, fallback: content }, h(Renderer, props))
    }
    const source = block.source
    return h('div', { className: 'cb-data-block', 'data-block-id': block.id },
      h('div', { className: 'cb-data-caption' }, block.type + ' · v' + block.version,
        source && h('span', { title: source.externalId }, source.label || source.provider)),
      content,
      !preview && source?.url && h('a', { className: 'cb-link', href: source.url, target: '_blank', rel: 'noreferrer' }, source.url))
  }

  return function CardBody({ body = '', blocks = [], preview = false }) {
    const note = read(body)
    const visible = preview ? note.slice(0, 1) : note
    const stored = preview ? blocks.slice(0, note.length ? 0 : 1) : blocks
    return h(React.Fragment, null, visible.map((block, index) =>
      h(registry.get(block.type) ?? registry.get('text'), { key: index, block, preview })),
      stored.map(block => h(StoredBlock, { key: block.id, block, preview })))
  }
}
