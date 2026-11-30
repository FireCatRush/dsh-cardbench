import { newRequestId } from '../request-id.js'

/** Paste any JSON value with a type name. A lost reply can be retried with the same block ID. */
export function createInsertData({ React, tr, controller }) {
  const h = React.createElement
  return function InsertData({ card }) {
    const [open, setOpen] = React.useState(false)
    const [type, setType] = React.useState('json')
    const [text, setText] = React.useState('')
    const [error, setError] = React.useState('')
    const [busy, setBusy] = React.useState(false)
    const attempt = React.useRef(null)
    async function submit(event) {
      event.preventDefault()
      if (busy) return
      let data
      try { data = JSON.parse(text) }
      catch { setError(tr('invalidJson')); return }
      const name = type.trim()
      if (attempt.current?.text !== text || attempt.current?.name !== name) {
        attempt.current = { id: newRequestId(), text, name }
      }
      setBusy(true)
      setError('')
      try {
        await controller.insertBlock(card.id, { id: attempt.current.id, type: name, version: 1, data })
        setText('')
        setOpen(false)
        attempt.current = null
      } catch (failure) { setError(failure.message) }
      finally { setBusy(false) }
    }
    if (!open) return h('button', { className: 'cb-btn', type: 'button', onClick: () => setOpen(true) }, tr('insertData'))
    return h('form', { className: 'cb-insert-form', onSubmit: submit },
      h('label', null, tr('blockType'), h('input', {
        className: 'cb-rename-input', value: type, disabled: busy, required: true,
        onChange: event => setType(event.target.value),
      })),
      h('label', null, tr('blockJson'), h('textarea', {
        className: 'cb-textarea', value: text, disabled: busy, required: true,
        autoFocus: true, rows: 5, onChange: event => setText(event.target.value),
      })),
      error && h('p', { className: 'cb-drawer-error', role: 'alert' }, error),
      h('div', { className: 'cb-drawer-actions' },
        h('button', { className: 'cb-btn cb-btn-primary', type: 'submit', disabled: busy || !text.trim() || !type.trim() }, tr('insertData')),
        h('button', { className: 'cb-btn', type: 'button', disabled: busy, onClick: () => { setError(''); setOpen(false) } }, tr('cancel'))))
  }
}
