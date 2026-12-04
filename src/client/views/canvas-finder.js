import { nodePath } from '../network-model.js'

const batch = 30

export function createCanvasFinder({ React, tr }) {
  const h = React.createElement
  return function CanvasFinder({ nodes, onFinish }) {
    const dialog = React.useRef(null), input = React.useRef(null), list = React.useRef(null)
    const nextFocus = React.useRef(null)
    const [query, setQuery] = React.useState('')
    const [limit, setLimit] = React.useState(batch)
    const found = React.useMemo(() => {
      const term = query.trim().toLowerCase(), matches = []
      for (const row of nodes.values()) {
        if (term && !row.title.toLowerCase().includes(term)) continue
        matches.push(row)
        if (matches.length > limit) break
      }
      return matches
    }, [nodes, query, limit])
    React.useLayoutEffect(() => {
      dialog.current.showModal()
      input.current.focus()
    }, [])
    React.useLayoutEffect(() => {
      if (nextFocus.current === null) return
      list.current.children[nextFocus.current]?.focus()
      nextFocus.current = null
    }, [found])
    function finish(row) {
      dialog.current.close()
      onFinish(row)
    }
    return h('dialog', { className: 'cb-canvas-finder', ref: dialog, 'aria-label': tr('canvasFind'),
      onCancel: e => { e.preventDefault(); finish(null) } },
      h('header', null, h('strong', null, tr('canvasFind')),
        h('button', { type: 'button', className: 'cb-icon-btn', 'aria-label': tr('close'), onClick: () => finish(null) }, '×')),
      h('label', null, tr('canvasFindByName'),
        h('input', { type: 'search', ref: input, value: query, onChange: e => { setQuery(e.target.value); setLimit(batch) },
          onKeyDown: e => {
            if (e.nativeEvent.isComposing || !found.length) return
            if (e.key === 'Enter') { e.preventDefault(); finish(found[0]) }
            if (e.key === 'ArrowDown') { e.preventDefault(); list.current.firstElementChild.focus() }
          } })),
      !found.length && h('p', { role: 'status' }, tr('noMatch')),
      h('div', { className: 'cb-canvas-find-results', ref: list },
        found.slice(0, limit).map(row => h('button', { type: 'button', key: row.key,
          'data-canvas-find-node': row.key, onClick: () => finish(row) }, nodePath(row)))),
      found.length > limit && h('button', { type: 'button', className: 'cb-link',
        onClick: () => { nextFocus.current = limit; setLimit(limit + batch) } }, tr('canvasMoreNodes')))
  }
}
