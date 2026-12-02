import { ALL_GROUPS, MAX_GROUP_NAME, cardGroupId } from '../../shared/groups.js'
import { newRequestId } from '../request-id.js'

export function createGroupPicker({ React, controller, tr, format }) {
  const h = React.createElement
  return function GroupPicker({ value, mode, onChange, card }) {
    const s = controller.useStore()
    const [page, setPage] = React.useState(null)
    const [base, setBase] = React.useState(null)
    const [name, setName] = React.useState('')
    const [error, setError] = React.useState('')
    const trigger = React.useRef(null)
    const pop = React.useRef(null)
    const latest = React.useRef(0)
    const managed = React.useRef(false)
    const originalCard = React.useRef(null)
    const available = s.groups.filter(group => !group.deleted)
    const label = id => format.groupLabel(id, s.groups)
    const isFilter = mode === 'filter'
    const cardBusy = card && !controller.mayWriteCard(card.id, 'update')
    const groupBusy = controller.isGroupBusy()
    const heading = tr(isFilter ? 'filterGroups' : 'chooseGroup')
    const counts = React.useMemo(() => {
      const byGroup = new Map()
      if (!page || (!isFilter && page !== 'delete')) return byGroup
      for (const card of s.cards) {
        for (const id of [ALL_GROUPS, cardGroupId(card, s.groups)]) {
          const count = byGroup.get(id) ?? { active: 0, archived: 0 }
          count[card.status]++
          byGroup.set(id, count)
        }
      }
      return byGroup
    }, [page, isFilter, s.cards, s.groups])

    function enter(next) {
      latest.current++
      setError('')
      setPage(next)
    }
    function close(focus = true) {
      enter(null)
      if (focus) trigger.current?.focus()
    }
    async function choose(id) {
      const version = latest.current
      if (mode === 'card') {
        try {
          if (!controller.mayWriteCard(originalCard.current.id, 'update')) return
          if (id !== value) await controller.moveToGroup(originalCard.current, id)
        } catch (reason) {
          if (version !== latest.current) return
          if (reason.data?.card) originalCard.current = reason.data.card
          setError(reason.code === 'stale_revision' ? tr('errStale') : reason.message)
          return
        }
        if (version !== latest.current) return
      } else onChange(id)
      close()
      if (mode === 'composer') controller.focusComposer()
    }
    function edit(group) {
      setBase(group)
      setName(group ? label(group.id) : '')
      managed.current = page === 'manage'
      enter(group ? 'rename' : 'create')
    }
    function back() {
      if (page === 'select') close()
      else if (page === 'delete') enter('rename')
      else if (page === 'manage') enter('select')
      else enter(managed.current ? 'manage' : 'select')
    }
    React.useEffect(() => () => { latest.current++ }, [])
    React.useLayoutEffect(() => {
      const panel = pop.current
      if (!panel) return
      panel.showPopover?.()
      const anchor = trigger.current
      function position() {
        const rect = anchor.getBoundingClientRect()
        const bounds = anchor.closest('.cb-root').getBoundingClientRect()
        const top = Math.max(bounds.top, 0) + 5
        const bottom = Math.min(bounds.bottom, window.innerHeight) - 5
        const left = Math.max(bounds.left, 0) + 5
        const right = Math.min(bounds.right, window.innerWidth) - 5
        const above = rect.top - top - 4
        const below = bottom - rect.bottom - 4
        const up = mode === 'composer' || (!isFilter && above > below)
        panel.style.maxHeight = Math.max(40, up ? above : below) + 'px'
        panel.style.maxWidth = Math.max(80, right - left) + 'px'
        panel.style.left = Math.max(left, Math.min(rect.left, right - panel.offsetWidth)) + 'px'
        panel.style.top = (up ? rect.top - 4 - panel.offsetHeight : rect.bottom + 4) + 'px'
      }
      position()
      const observer = new ResizeObserver(position)
      observer.observe(panel)
      observer.observe(anchor.closest('.cb-root'))
      const focus = panel.querySelector('input, [data-initial], [aria-selected="true"]') ?? panel.querySelector('button')
      focus?.focus({ preventScroll: true })
      if (page === 'rename') focus?.select?.()
      const outside = event => { if (!panel.contains(event.target) && !anchor.contains(event.target)) close(false) }
      document.addEventListener('pointerdown', outside, true)
      document.addEventListener('focusin', outside, true)
      window.addEventListener('scroll', position, true)
      return () => {
        observer.disconnect()
        document.removeEventListener('pointerdown', outside, true)
        document.removeEventListener('focusin', outside, true)
        window.removeEventListener('scroll', position, true)
      }
    }, [page])

    const requestId = React.useRef(null)
    async function submit() {
      if (controller.isGroupBusy()) return
      const version = latest.current
      try {
        let group
        if (page === 'create') {
          const title = name.trim()
          if (!requestId.current || requestId.current.title !== title) requestId.current = { title, id: 'g-' + newRequestId() }
          group = await controller.writeGroup('createGroup', { id: requestId.current.id, name: title })
        } else {
          const verb = page === 'delete' ? 'deleteGroup' : 'renameGroup'
          group = await controller.writeGroup(verb, { id: base.id, ...(page === 'rename' ? { name: name.trim() } : {}) }, base.rev)
        }
        if (version !== latest.current) return
        if (page === 'create') requestId.current = null
        if (page === 'create' && !managed.current) {
          enter('select')
          void choose(group.id)
        }
        else enter('manage')
      } catch (reason) {
        if (version !== latest.current) return
        if (reason.code === 'stale_revision' && reason.data?.group && !reason.data.group.deleted) setBase(reason.data.group)
        const message = {group_name_taken:'groupNameTaken',stale_revision:'errStale',group_unavailable:'groupUnavailable'}[reason.code]
        setError(message ? tr(message) : reason.message)
        const panel = pop.current
        if (panel && panel.ownerDocument.activeElement === panel.ownerDocument.body) {
          panel.querySelector('input, [data-initial]')?.focus()
        }
      }
    }
    const button = (text, onClick, props = {}) => h('button', { type: 'button', className: 'cb-btn', onClick, ...props }, text)
    function option(id) {
      const text = label(id)
      const count = isFilter ? counts.get(id)?.[s.boardStatus] ?? 0 : null
      return button(h(React.Fragment, null, h('span', {className:'cb-group-name'}, text),
        count !== null && h('small', null, count), h('span', {'aria-hidden':true}, value === id ? '✓' : '')), () => choose(id),
      { key:id ?? 'ungrouped', role:'option', 'aria-selected':value === id, disabled:Boolean(cardBusy), className:'cb-group-option' })
    }
    function keys(event) {
      if (event.nativeEvent?.isComposing) return
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); back(); return }
      if (event.target.getAttribute('role') !== 'option') return
      const options = [...pop.current.querySelectorAll('[role="option"]')]
      const i = options.indexOf(event.target)
      const next = { ArrowDown:(i+1)%options.length, ArrowUp:(i+options.length-1)%options.length, Home:0, End:options.length-1 }[event.key]
      if (next !== undefined) { event.preventDefault(); options[next].focus() }
    }
    const groups = available.map(group => group.id)
    const title = {select:heading,manage:tr('manageGroups'),create:tr('newGroup'),rename:tr('renameGroup'),delete:tr('deleteGroup')}
    let body
    if (page === 'select') {
      body = h(React.Fragment, null,
        h('div', { role:'listbox', 'aria-label':heading }, [...(isFilter ? [ALL_GROUPS] : []), ...groups, null].map(option)),
        h('div', {className:'cb-group-footer'}, button(tr('newGroup'), () => edit(null)), button(tr('manageGroups'), () => enter('manage'))))
    } else if (page === 'manage') {
      body = h(React.Fragment, null, ...available.map(group => button(label(group.id), () => edit(group),
        {key:group.id,className:'cb-group-option','aria-label':tr('editGroupName').replace('{name}', () => label(group.id))})),
        h('div', {className:'cb-group-footer'}, button(tr('newGroup'), () => edit(null)), button(tr('backToGroups'), back)))
    } else if (page === 'delete') {
      const members = counts.get(base.id) ?? { active: 0, archived: 0 }
      const impact = { name: label(base.id), ...members }
      body = h(React.Fragment, null, h('p', null, tr('deleteGroupImpact').replace(/\{(name|active|archived)\}/g, (_, key) => impact[key])),
        h('div', {className:'cb-group-footer'}, button(tr('cancel'), back, {'data-initial':''}),
          button(tr('confirmDeleteGroup'), submit, {disabled:groupBusy})))
    } else if (page) {
      body = h(React.Fragment, null,
        h('label', {className:'cb-group-field'}, tr('groupName'), h('input', {value:name,maxLength:MAX_GROUP_NAME,
          readOnly:groupBusy,onChange:event => setName(event.target.value),onKeyDown:event => {
            if (event.key === 'Enter' && name.trim() && !event.nativeEvent?.isComposing) { event.preventDefault(); void submit() }
          }})),
        h('div', {className:'cb-group-footer'}, page === 'rename' && button(tr('deleteGroup'), () => enter('delete')),
          button(tr('cancel'), back), button(tr(page === 'create' ? 'createGroup' : 'save'), submit,
            { className:'cb-btn cb-btn-primary', disabled:groupBusy || !name.trim() })))
    }
    return h('div', {className:'cb-group-picker'},
      button(label(value) + (mode === 'composer' ? ' ▴' : ' ▾'), () => {
        if (page) close()
        else {
          originalCard.current = card
          enter('select')
        }
      }, {
        'aria-label':heading + ' · ' + label(value), 'aria-haspopup':'dialog', 'aria-expanded':Boolean(page),
        ref:trigger, className:'cb-btn cb-group-trigger', disabled:Boolean(cardBusy),
      }),
      page && h('section', {ref:pop, popover:'manual', className:'cb-group-pop', role:'dialog', 'aria-label':title[page], onKeyDown:keys},
        h('strong', null,title[page]), body, error && h('p', {role:'alert'},error)))
  }
}
