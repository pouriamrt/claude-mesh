import { explain } from './api.js'
import { h, setText } from './dom.js'
import { countdown, EVERYONE, revealHidden, when } from './lib.js'

/** @param {import('./lib.js').Request} r @param {number} now Seconds since the relay reported it, on this page's clock. */
export const secondsLeft = (r, now) => r.seconds_left === null ? null : Math.max(0, r.seconds_left - now)

/** @param {import('./lib.js').Request} r @param {number} age */
export const isOpen = (r, age) => r.answer === null && secondsLeft(r, age) !== 0

/** @param {import('./app.js').Ctx} ctx */
export function approvalsView(ctx) {
  const { state } = ctx
  const open = h('ul', { class: 'requests' })
  const past = h('ul', { class: 'past' })
  const none = h('div', { class: 'empty' },
    h('p', {}, 'Nobody is waiting for you.'),
    h('p', {}, "When a teammate has turned on approvals and their Claude needs permission for something, you can allow or deny it here."),
    h('p', {}, 'To ask a teammate for approvals yourself, run ', h('code', {}, 'mesh approvals <teammate>'), ' on your machine.'))
  const earlier = h('h2', {}, 'Last 24 hours')
  const el = h('div', { class: 'page' },
    h('header', {}, h('a', { href: '#/', class: 'back' }, 'Back'), h('h1', {}, 'Approvals')), none, open, earlier, past)

  /** @type {Map<string, ReturnType<typeof card>>} */
  const cards = new Map()
  /** @type {Set<string>} */
  const listed = new Set()

  /** @param {import('./lib.js').Request} request */
  function card(request) {
    const outcome = h('p', { class: 'outcome', role: 'status' })
    const error = h('p', { class: 'error', role: 'alert' })
    const allow = h('button', { type: 'button', onclick: () => answer('allow') }, 'Allow')
    const deny = h('button', { type: 'button', onclick: () => answer('deny') }, 'Deny')
    const actions = h('div', { class: 'actions' }, allow, deny)
    const input = revealHidden(request.input)
    const node = h('li', { class: 'request' },
      h('h2', {}, `${request.from}'s Claude wants to use ${revealHidden(request.tool) || 'a tool'}`),
      request.description && h('p', { class: 'description' }, revealHidden(request.description)),
      input && h('pre', {}, h('code', {}, input)),
      input && h('p', { class: 'quiet' }, 'Claude Code shortens long input, so there may be more than you see here.'),
      actions, outcome, error)

    /** @param {'allow' | 'deny'} verdict */
    async function answer(verdict) {
      for (const b of [allow, deny]) b.toggleAttribute('disabled', true)
      setText(error, '')
      try {
        await ctx.call('POST', '/v1/permission/respond', { request_id: request.request_id, message_id: request.id, verdict })
        const latest = state.requests.find(r => r.id === request.id)
        const given = { by: state.me.handle, behavior: verdict, at: new Date().toISOString() }
        state.answered.set(request.id, given)
        if (latest) latest.answer = given
      } catch (err) {
        setText(error, explain(err, {
          already_answered: 'Someone else answered first.',
          request_expired: 'This expired before your answer arrived.',
          request_not_found: 'This request is no longer there.',
        }))
      } finally {
        for (const b of [allow, deny]) b.toggleAttribute('disabled', false)
        ctx.render()
      }
    }

    /** @param {import('./lib.js').Request} r @param {number} age */
    function show(r, age) {
      const left = secondsLeft(r, age)
      const active = isOpen(r, age)
      node.classList.toggle('open', active)
      actions.hidden = !active
      setText(outcome, active
        ? [r.to === EVERYONE ? 'Everyone was asked.' : '', left === null ? '' : `Expires in ${countdown(left)}`].filter(Boolean).join(' ')
        : outcomeOf(r))
      // A countdown read out every second would drown everything else.
      outcome.setAttribute('aria-live', active ? 'off' : 'polite')
    }
    return { node, show }
  }

  /** @param {import('./lib.js').Request} r */
  function outcomeOf(r) {
    if (!r.answer) return 'Expired without an answer'
    const verb = r.answer.behavior === 'allow' ? 'Allowed' : 'Denied'
    return `${verb} by ${r.answer.by === state.me.handle ? 'you' : r.answer.by}`
  }

  function update() {
    const age = state.age()
    // Oldest first, new ones at the end, and nothing leaves until you navigate away:
    // a button must never move under the pointer to belong to another request.
    for (const r of [...state.requests].reverse()) {
      if (!listed.has(r.id) && isOpen(r, age)) {
        listed.add(r.id)
        const c = card(r)
        cards.set(r.id, c)
        open.append(c.node)
      }
      cards.get(r.id)?.show(r, age)
    }
    const settled = state.requests.filter(r => !listed.has(r.id))
    const key = JSON.stringify(settled.map(r => [r.id, r.answer]))
    if (past.dataset.key !== key) {
      past.dataset.key = key
      past.replaceChildren(...settled.map(r => h('li', {},
        h('time', { datetime: r.sent_at }, when(r.sent_at)), ' ',
        `${r.from}: ${revealHidden(r.tool) || 'a tool'} `, h('code', {}, revealHidden(r.input)), ' ', h('span', { class: 'quiet' }, outcomeOf(r)))))
    }
    none.hidden = listed.size > 0
    earlier.hidden = past.hidden = settled.length === 0
  }

  return { el, update, title: 'Approvals', focus: null }
}
