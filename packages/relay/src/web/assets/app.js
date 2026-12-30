import { ApiError, call, explain } from './api.js'
import { approvalsView, isOpen } from './approvals.js'
import { chatView } from './chat.js'
import { $, confirmAction, copyable, h, setText } from './dom.js'
import { conversations, EVERYONE, INVITE_CODE, joinCommands, peerOf, route } from './lib.js'
import { teamView } from './team.js'

/**
 * @typedef {object} State
 * @property {{ handle: string, display_name: string, admin: boolean }} me
 * @property {string} team
 * @property {import('./lib.js').Peer[]} peers
 * @property {Map<string, import('./lib.js').Message>} messages
 * @property {Set<string>} waiting Messages of mine that nobody has received yet.
 * @property {import('./lib.js').Request[]} requests Newest first.
 * @property {Map<string, NonNullable<import('./lib.js').Request['answer']>>} answered Answers given here, which a slower poll may not know yet.
 * @property {Set<string>} complete Conversations loaded back to their start.
 * @property {() => number} age Seconds since the relay last answered. Avoids comparing its clock with ours.
 *
 * @typedef {object} Ctx
 * @property {State} state
 * @property {(method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<any>} call
 * @property {() => void} refresh Asks the relay for news now.
 * @property {() => void} render
 */

const SESSION = 'mesh.session'
const HANDLE = 'mesh.handle'
const BEFORE_EVERYTHING = `msg_${'0'.repeat(26)}`
const POLL_MS = { visible: 3_000, hidden: 15_000 }

const signInErrors = { invalid_code: 'That sign-in link was already used or is more than two minutes old.' }

/** @param {string} id Shows one of the page's screens. */
function screen(id) {
  for (const name of ['signin', 'join', 'join-broken', 'app']) $(name).hidden = name !== id
}

/** @param {HTMLElement} link @param {boolean} current */
function markCurrent(link, current) {
  if (current) link.setAttribute('aria-current', 'page')
  else link.removeAttribute('aria-current')
}

/** @param {string} [reason] */
function askToSignIn(reason) {
  $('signin-reason').hidden = !reason
  setText($('signin-reason'), reason ?? '')
  document.title = 'Sign in · claude-mesh'
  screen('signin')
}

function showInvite() {
  const code = location.hash.slice(1)
  document.title = 'Join a team · claude-mesh'
  if (!INVITE_CODE.test(code)) return screen('join-broken')
  $('join-commands').replaceChildren(copyable(joinCommands(location.origin, code)))
  screen('join')
}

/** Swaps the one-time code that `mesh dashboard` put in the address for a session. */
async function signIn() {
  const code = /^#login=([\w-]+)$/.exec(location.hash)?.[1]
  if (!code) return
  history.replaceState(null, '', '/')
  const { token, handle } = await call(null, 'POST', '/v1/web/session', { code })
  const last = localStorage.getItem(HANDLE)
  // Anyone on the team can make a link to their own account, and you would then write as them.
  if (last !== handle && !await confirmAction({
    title: `Sign in as ${handle}?`, text: `${last ? `This browser was last signed in as ${last}. ` : ''}Only continue if you opened this link yourself, with mesh dashboard.`, action: 'Sign in',
  })) return void call(token, 'DELETE', '/v1/web/session').catch(() => {})
  localStorage.setItem(SESSION, token)
}

/** Returns a function that stops everything. */
export function start() {
  /** @type {(() => void) | undefined} */
  let stop
  let ended = false
  async function enter() {
    if (location.pathname === '/join') return showInvite()
    let problem
    try { await signIn() } catch (err) { problem = explain(err, signInErrors) }
    if (ended) return
    stop?.()
    stop = undefined
    // An old link is no reason to end a session that still works.
    const token = localStorage.getItem(SESSION)
    if (token) stop = run(token)
    else askToSignIn(problem)
  }
  // `mesh dashboard` may reuse this tab, which only changes the part after "#".
  const onHash = () => { if (location.pathname === '/join' || location.hash.startsWith('#login=')) void enter() }
  addEventListener('hashchange', onHash)
  $('skip').onclick = (/** @type {Event} */ e) => { e.preventDefault(); $('main').focus() }
  void enter()
  return () => { ended = true; removeEventListener('hashchange', onHash); stop?.() }
}

/** @param {string} token */
function run(token) {
  const off = new AbortController()
  let answeredAt = 0
  /** @type {string | undefined} */
  let cursor
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  let polling = false
  let again = false

  /** @type {State} */
  const state = {
    me: { handle: '', display_name: '', admin: false }, team: '', peers: [], messages: new Map(), waiting: new Set(),
    requests: [], answered: new Map(), complete: new Set(), age: () => (performance.now() - answeredAt) / 1000,
  }
  /** @type {Record<string, string>} The last message read in each conversation. */
  let seen = {}
  const seenKey = () => `mesh.seen.${state.team}.${state.me.handle}`

  /** @type {Ctx} */
  const ctx = {
    state,
    render,
    refresh: () => { void poll() },
    call: async (method, path, body, headers) => {
      try {
        return await call(token, method, path, body, headers)
      } catch (err) {
        if (err instanceof ApiError && err.status === 401 && !off.signal.aborted) {
          leave('Your session has ended.')
        }
        throw err
      }
    },
  }

  /** @type {{ el: HTMLElement, update: () => void, title: string, focus: (() => void) | null } | undefined} */
  let view
  let viewKey = ''

  function stop() {
    off.abort()
    clearTimeout(timer)
    clearInterval(ticker)
    $('notice').hidden = true
    $('main').replaceChildren()
  }

  /** @param {string} reason */
  function leave(reason) {
    // Another tab may have signed in again since.
    if (localStorage.getItem(SESSION) === token) localStorage.removeItem(SESSION)
    stop()
    askToSignIn(reason)
  }

  async function poll() {
    if (polling) { again = true; return }
    polling = true
    clearTimeout(timer)
    try {
      const news = await ctx.call('GET', `/v1/web/state${cursor ? `?since=${cursor}` : ''}`)
      if (off.signal.aborted) return
      take(news)
      $('notice').hidden = true
    } catch {
      if (off.signal.aborted) return
      setText($('notice'), "Can't reach the relay. Trying again…")
      $('notice').hidden = false
    } finally {
      polling = false
    }
    if (again) { again = false; return poll() }
    timer = setTimeout(poll, document.hidden ? POLL_MS.hidden : POLL_MS.visible)
  }

  /** @param {any} news */
  function take(news) {
    const first = answeredAt === 0
    const known = new Set(state.requests.map(r => r.id))
    answeredAt = performance.now()
    Object.assign(state, { me: news.me, team: news.team.name, peers: news.peers, waiting: new Set(news.waiting), requests: news.requests })
    for (const r of state.requests) r.answer ??= state.answered.get(r.id) ?? null
    const fresh = news.messages.filter((/** @type {{ id: string }} */ m) => !state.messages.has(m.id))
    for (const m of news.messages) state.messages.set(m.id, m)
    // Only the relay's own list moves the cursor: a message I just sent may be newer than one I haven't been told about.
    cursor = news.messages.at(-1)?.id ?? cursor ?? BEFORE_EVERYTHING

    if (first) {
      seen = JSON.parse(localStorage.getItem(seenKey()) ?? 'null') ?? everythingRead()
      localStorage.setItem(seenKey(), JSON.stringify(seen))
      localStorage.setItem(HANDLE, state.me.handle)
      screen('app')
    } else {
      const from = new Set(fresh.filter((/** @type {{ from: string }} */ m) => m.from !== state.me.handle).map((/** @type {{ from: string }} */ m) => `Message from ${m.from}.`))
      for (const r of state.requests) if (!known.has(r.id) && isOpen(r, 0)) from.add(`${r.from}'s Claude is waiting for your approval.`)
      if (from.size) setText($('announcer'), [...from].join(' '))
    }
    render()
  }

  const everythingRead = () => {
    /** @type {Record<string, string>} */
    const all = {}
    for (const m of state.messages.values()) all[peerOf(m, state.me.handle)] = m.id
    return all
  }

  /** @param {string} peer */
  function markRead(peer) {
    const last = conversations({ me: state.me.handle, peers: [], messages: [...state.messages.values()], seen }).find(c => c.peer === peer)?.last
    if (!last || last === seen[peer] || document.hidden) return
    seen = { ...seen, [peer]: last }
    localStorage.setItem(seenKey(), JSON.stringify(seen))
  }

  function render() {
    if (off.signal.aborted || answeredAt === 0) return
    const at = route(location.hash)
    const wanted = at.view === 'team' && !state.me.admin ? 'chat' : at.view
    const key = `${wanted}/${at.peer}`
    document.body.classList.toggle('home', at.home)
    if (key !== viewKey) {
      viewKey = key
      view = wanted === 'approvals' ? approvalsView(ctx) : wanted === 'team' ? teamView(ctx) : chatView(ctx, at.peer || EVERYONE)
      $('main').replaceChildren(view.el)
    }
    view?.update()
    // On a phone the start page shows only the list, so nothing has been read yet.
    if (wanted === 'chat' && !(at.home && matchMedia('(max-width: 45rem)').matches)) markRead(at.peer || EVERYONE)
    renderSide(wanted, at.peer)
  }

  /** @param {string} current @param {string} peer */
  function renderSide(current, peer) {
    const waiting = state.requests.filter(r => isOpen(r, state.age())).length
    const list = conversations({ me: state.me.handle, peers: state.peers, messages: [...state.messages.values()], seen })
    const unread = list.reduce((n, c) => n + c.unread, 0)
    const count = waiting + unread
    document.title = `${count ? `(${count}) ` : ''}${view?.title ?? ''} · ${state.team}`
    setText($('team'), state.team)
    setText($('me'), `You are ${state.me.handle}`)

    const approvals = $('nav-approvals')
    const badge = approvals.querySelector('.count')
    badge.hidden = waiting === 0
    setText(badge, waiting === 1 ? '1 waiting' : `${waiting} waiting`)
    markCurrent(approvals, current === 'approvals')
    $('nav-team-item').hidden = !state.me.admin
    markCurrent($('nav-team'), current === 'team')

    const nav = $('conversations')
    const key = JSON.stringify([current, peer, list.map(c => [c.peer, c.unread, c.online])])
    if (nav.dataset.key === key) return
    nav.dataset.key = key
    const focused = document.activeElement?.getAttribute('href')
    nav.replaceChildren(...list.map(c => h('li', {},
      h('a', { href: `#/chat/${c.peer}`, 'aria-current': current === 'chat' && c.peer === (peer || EVERYONE) && 'page' },
        c.peer !== EVERYONE && h('span', { class: c.online ? 'dot online' : 'dot' }, h('span', { class: 'visually-hidden' }, c.online ? 'Online: ' : 'Offline: ')),
        h('span', { class: 'name' }, c.peer === EVERYONE ? 'Everyone' : c.peer),
        c.unread > 0 && h('span', { class: 'count' }, String(c.unread), h('span', { class: 'visually-hidden' }, ' unread'))))))
    if (focused) /** @type {HTMLElement | null} */ (nav.querySelector(`[href="${focused}"]`))?.focus()
  }

  // Countdowns, and requests that expire between two polls.
  const ticker = setInterval(() => { if (state.requests.some(r => isOpen(r, state.age() - 2))) render() }, 1000)

  addEventListener('hashchange', () => {
    render()
    if (view?.focus && matchMedia('(pointer: fine)').matches) view.focus()
    else $('main').focus()
  }, { signal: off.signal })
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void poll() }, { signal: off.signal })
  $('signout').addEventListener('click', async () => {
    try { await call(token, 'DELETE', '/v1/web/session') } catch { /* it still ends within 24 hours */ }
    leave('You are signed out.')
  }, { signal: off.signal })

  void poll()
  return stop
}
