import { explain } from './api.js'
import { confirmAction, copyable, h, setText } from './dom.js'
import { HANDLE, joinCommands, when } from './lib.js'

/** @typedef {{ id: string, label: string, tier: string, created_at: string, revoked_at: string | null, handle: string, current: boolean }} Device */

/** @param {import('./app.js').Ctx} ctx */
export function teamView(ctx) {
  const { state } = ctx
  const input = /** @type {HTMLInputElement} */ (h('input', {
    id: 'invite-handle', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', required: true, maxlength: '32', placeholder: 'bob',
    'aria-describedby': 'invite-help',
  }))
  const inviteButton = h('button', { class: 'primary' }, 'Create invite')
  const result = h('div', { class: 'result', role: 'status' })
  const error = h('p', { class: 'error', role: 'alert' })
  const people = h('ul', { class: 'people' })
  const el = h('div', { class: 'page' },
    h('header', {}, h('a', { href: '#/', class: 'back' }, 'Back'), h('h1', {}, 'Manage team')),
    h('form', { class: 'invite', onsubmit: invite },
      h('label', { for: 'invite-handle' }, 'Invite a teammate'),
      h('div', { class: 'row' }, input, inviteButton),
      h('p', { id: 'invite-help', class: 'quiet' }, 'Choose their handle, the short name people send messages to. Lowercase letters, digits, _ and -.')),
    error, result, h('h2', {}, 'People'), people)

  /** @type {Device[] | null} */
  let devices = null
  let peersKey = ''

  /** @param {() => Promise<void>} action @param {Record<string, string>} [known] */
  async function run(action, known) {
    setText(error, '')
    try { await action() } catch (err) { setText(error, explain(err, known)) }
    await load()
    ctx.refresh()
  }

  async function load() {
    try {
      devices = await ctx.call('GET', '/v1/admin/tokens')
      draw()
    } catch (err) {
      setText(error, explain(err))
    }
  }

  /** @param {string} handle @param {{ pair_code: string }} answer @param {string} note @param {boolean} [replace] */
  function showInvite(handle, answer, note, replace) {
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
    result.replaceChildren(h('div', {},
      h('h2', {}, `Invite for ${handle}`),
      h('p', {}, note),
      copyable(joinCommands(location.origin, answer.pair_code, replace)),
      h('p', { class: 'quiet' }, 'It works once, for 24 hours, and is not shown again.'),
      local && h('p', { class: 'error' }, 'It only works on this machine. For others to join, restart the relay with mesh up --host <address>.')))
    result.scrollIntoView({ block: 'nearest' })
  }

  const create = (/** @type {string} */ handle, /** @type {object} */ extra) =>
    ctx.call('POST', '/v1/admin/users', { handle, display_name: handle, tier: 'human', ...extra })

  /** @param {Event} e */
  async function invite(e) {
    e.preventDefault()
    const handle = input.value.trim()
    if (!HANDLE.test(handle)) {
      input.focus()
      return setText(error, 'A handle uses lowercase letters, digits, _ or -, starts with a letter, and has up to 32 characters.')
    }
    inviteButton.toggleAttribute('disabled', true)
    await run(async () => {
      showInvite(handle, await create(handle, {}), `Send this to ${handle} over a channel you trust:`)
      input.value = ''
    }, { handle_taken: `${handle} is already on the team, or was removed earlier. To bring someone back, use "New invite" next to their name, or pick another handle.` })
    inviteButton.toggleAttribute('disabled', false)
  }

  const addDevice = (/** @type {string} */ handle) => run(async () => {
    showInvite(handle, await create(handle, { add_device: true }), `Run this on ${handle === state.me.handle ? 'your' : `${handle}'s`} other machine. The devices already connected keep working.`)
  })

  /** @param {string} handle @param {boolean} connected */
  async function reset(handle, connected) {
    if (connected && !await confirmAction({
      title: `New invite for ${handle}?`, text: `Every device ${handle} has connected stops working right away.`, action: 'Disconnect and create invite',
    })) return
    await run(async () => showInvite(handle, await create(handle, { force: true }), `Send this to ${handle} over a channel you trust:`, connected))
  }

  /** @param {string} handle */
  async function remove(handle) {
    if (!await confirmAction({
      title: `Remove ${handle}?`, text: `${handle}'s devices are disconnected right away and no longer receive messages. You can invite them again later.`, action: 'Remove',
    })) return
    await run(() => ctx.call('DELETE', `/v1/admin/users/${handle}`))
  }

  /** @param {Device} d */
  async function revoke(d) {
    if (!await confirmAction({
      title: `Disconnect "${d.label}"?`, text: `This device of ${d.handle} stops working right away. To use it again, it needs a new invite.`, action: 'Disconnect',
    })) return
    await run(() => ctx.call('DELETE', `/v1/admin/tokens/${d.id}`))
  }

  /** @param {string} text @param {string} about @param {() => void} onclick */
  const action = (text, about, onclick) => h('button', { type: 'button', 'aria-label': `${text}: ${about}`, onclick }, text)

  /** @param {string} handle @param {Device[]} own @param {boolean} active */
  function person(handle, own, active) {
    const me = handle === state.me.handle
    return h('li', {},
      h('div', { class: 'row' },
        h('h3', {}, handle, me && h('span', { class: 'quiet' }, ' (you)')),
        h('div', { class: 'actions' },
          active && own.length > 0 && action('Add a device', handle, () => { void addDevice(handle) }),
          !me && action('New invite', handle, () => { void reset(handle, own.length > 0) }),
          !me && active && action('Remove', handle, () => { void remove(handle) }))),
      own.length === 0 && h('p', { class: 'quiet' }, active ? "Hasn't joined yet" : 'Removed'),
      own.length > 0 && h('ul', { class: 'devices' }, ...own.map(d => h('li', { class: 'row' },
        h('span', {}, d.tier === 'admin' ? 'Admin access' : d.label, h('span', { class: 'quiet' }, `, since ${when(d.created_at)}`)),
        d.current ? h('span', { class: 'quiet' }, 'In use here') : action('Disconnect', `${d.label} of ${d.handle}`, () => { void revoke(d) })))))
  }

  function draw() {
    if (!devices) return
    const live = Map.groupBy(devices.filter(d => d.revoked_at === null), d => d.handle)
    const active = state.peers.map(p => p.handle)
    const removed = [...new Set(devices.map(d => d.handle))].filter(name => !active.includes(name))
    const focused = document.activeElement?.getAttribute('aria-label')
    people.replaceChildren(
      ...active.map(name => person(name, live.get(name) ?? [], true)),
      ...removed.map(name => person(name, [], false)))
    if (focused) /** @type {HTMLElement | null} */ (people.querySelector(`[aria-label="${CSS.escape(focused)}"]`))?.focus()
  }

  function update() {
    const key = JSON.stringify(state.peers.map(p => p.handle))
    if (key === peersKey) return
    peersKey = key
    draw()
    void load()
  }

  return { el, update, title: 'Manage team', focus: null }
}
