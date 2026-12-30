import { explain } from './api.js'
import { h, setText } from './dom.js'
import { EVERYONE, isTooLong, peerOf, when } from './lib.js'

const PAGE_SIZE = 50 // what the relay returns at most
const NEAR_BOTTOM_PX = 60

/** @type {Map<string, string>} Unsent text survives switching between conversations. */
const drafts = new Map()

/**
 * @param {import('./app.js').Ctx} ctx
 * @param {string} peer
 */
export function chatView(ctx, peer) {
  const { state } = ctx
  const everyone = peer === EVERYONE
  const name = everyone ? 'Everyone' : peer
  const audience = everyone ? "everyone's Claude" : `${peer}'s Claude`

  const status = h('p', { class: 'quiet' })
  const log = h('ol', { class: 'log', role: 'list' })
  const empty = h('p', { class: 'empty' }, `No messages yet. What you write here goes to ${audience}, marked as coming from you.`)
  const older = h('button', { type: 'button', class: 'plain older', onclick: loadOlder }, 'Show earlier messages')
  const scroller = h('div', { class: 'scroller', tabindex: '0', role: 'region', 'aria-label': `Messages with ${name}` }, older, empty, log)

  const box = /** @type {HTMLTextAreaElement} */ (h('textarea', {
    id: 'compose', rows: '1', placeholder: `Message ${audience}`, oninput: () => { drafts.set(peer, box.value); setText(error, '') }, onkeydown: onKey,
  }))
  box.value = drafts.get(peer) ?? ''
  const error = h('p', { class: 'error', role: 'alert' })
  const button = h('button', { class: 'primary' }, 'Send')
  const form = h('form', { class: 'composer', onsubmit: send },
    h('label', { for: 'compose', class: 'visually-hidden' }, `Message ${audience}`), box, button, error)
  const gone = h('p', { class: 'composer quiet' }, `${peer} is no longer on the team.`)

  const el = h('div', { class: 'chat' },
    h('header', {}, h('a', { href: '#/', class: 'back' }, 'Back'), h('div', {}, h('h1', {}, name), status)),
    scroller, form, gone)

  /** @type {Map<string, { el: HTMLElement, state: HTMLElement }>} */
  const shown = new Map()
  let sending = false
  /** @type {{ content: string, key: string } | undefined} */
  let attempt

  /** @param {KeyboardEvent} e */
  function onKey(e) {
    if (e.key !== 'Enter' || e.shiftKey) return
    e.preventDefault()
    // Enter also confirms a character in Japanese, Chinese and Korean input; Safari only says so through 229.
    if (!e.isComposing && e.keyCode !== 229) /** @type {HTMLFormElement} */ (form).requestSubmit()
  }

  /** @param {Event} e */
  async function send(e) {
    e.preventDefault()
    const content = box.value.trim()
    if (!content || sending) return
    if (isTooLong(content)) return setText(error, 'That is over the 64 KB limit. Shorten it or send it in parts.')
    // Sending the same text again after a lost answer reuses the key, so the relay doesn't deliver it twice.
    if (attempt?.content !== content) {
      attempt = { content, key: [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('') }
    }
    sending = true
    box.readOnly = true
    button.toggleAttribute('disabled', true)
    setText(error, '')
    try {
      const sent = await ctx.call('POST', '/v1/messages', { to: peer, kind: 'chat', content }, { 'idempotency-key': attempt.key })
      attempt = undefined
      box.value = ''
      drafts.delete(peer)
      state.messages.set(sent.id, sent)
      if (!everyone && sent.delivered_at === null) state.waiting.add(sent.id)
      scroller.scrollTop = scroller.scrollHeight
      ctx.render()
    } catch (err) {
      setText(error, explain(err, { invalid_message: `${name} is no longer on the team.` }))
    } finally {
      sending = false
      box.readOnly = false
      button.toggleAttribute('disabled', false)
    }
  }

  const mine = () => [...state.messages.values()].filter(m => peerOf(m, state.me.handle) === peer).sort((a, b) => a.id < b.id ? -1 : 1)

  async function loadOlder() {
    const first = mine()[0]
    if (!first) return
    older.toggleAttribute('disabled', true)
    try {
      const { messages } = await ctx.call('GET', `/v1/web/messages?with=${encodeURIComponent(peer)}&before=${first.id}`)
      for (const m of messages) state.messages.set(m.id, m)
      if (messages.length < PAGE_SIZE) state.complete.add(peer)
      const fromEnd = scroller.scrollHeight - scroller.scrollTop
      update()
      scroller.scrollTop = scroller.scrollHeight - fromEnd
    } catch (err) {
      setText(error, explain(err))
    } finally {
      older.toggleAttribute('disabled', false)
    }
  }

  /** @param {import('./lib.js').Message} m */
  function row(m) {
    const delivery = h('p', { class: 'delivery' })
    const own = m.from === state.me.handle
    return {
      state: delivery,
      el: h('li', { class: own ? 'message own' : 'message' },
        h('p', { class: 'meta' }, h('strong', {}, own ? 'You' : m.from), ' ', h('time', { datetime: m.sent_at }, when(m.sent_at))),
        h('p', { class: 'body' }, m.content), delivery),
    }
  }

  function describe() {
    if (everyone) {
      const online = state.peers.filter(p => p.online && p.handle !== state.me.handle).map(p => p.handle)
      return online.length ? `Online: ${online.join(', ')}` : 'No teammate is online right now'
    }
    const p = state.peers.find(x => x.handle === peer)
    if (!p) return ''
    const where = [...new Set(p.sessions.map(s => [s.repo ?? s.cwd, s.branch].filter(Boolean).join(' · ')).filter(Boolean))]
    return [p.online ? 'Online' : 'Offline', p.online ? p.summary : '', ...(p.online ? where : [])].filter(Boolean).join(' · ')
  }

  function update() {
    const first = shown.size === 0
    const atBottom = first || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_BOTTOM_PX
    const list = mine()
    /** @type {Element | null} */
    let previous = null
    for (const m of list) {
      const r = shown.get(m.id) ?? row(m)
      shown.set(m.id, r)
      if (!r.el.isConnected || r.el.previousElementSibling !== previous) previous ? previous.after(r.el) : log.prepend(r.el)
      setText(r.state, state.waiting.has(m.id) ? `Waiting for ${peer}'s Claude to come online` : '')
      previous = r.el
    }
    empty.hidden = list.length > 0
    older.hidden = list.length < PAGE_SIZE || state.complete.has(peer)
    setText(status, describe())
    const here = everyone || state.peers.some(p => p.handle === peer)
    form.hidden = !here
    gone.hidden = here
    if (atBottom) scroller.scrollTop = scroller.scrollHeight
  }

  return { el, update, title: name, focus: () => box.focus() }
}
