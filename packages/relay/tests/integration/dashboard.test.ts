// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { start } from '../../src/web/assets/app.js'
import { team } from './team.ts'

const page = readFileSync(join(__dirname, '../../src/web/assets/index.html'), 'utf8')
const body = /<body>(.*)<\/body>/s.exec(page)![1]!

describe('dashboard', () => {
  let t: ReturnType<typeof team>
  let stop = () => {}
  const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)
  const text = (sel: string) => $(sel)?.textContent ?? ''
  const button = (name: string | RegExp, within = 'body') => [...document.querySelectorAll<HTMLButtonElement>(`${within} button`)]
    .find(b => typeof name === 'string' ? (b.getAttribute('aria-label') ?? b.textContent) === name : name.test(b.getAttribute('aria-label') ?? b.textContent!))!
  const see = (sel: string, want: string | RegExp) => vi.waitFor(() => { vi.advanceTimersByTime(500); expect(text(sel)).toMatch(want) }, { timeout: 2000, interval: 5 })
  const go = (hash: string) => { location.hash = hash; window.dispatchEvent(new Event('hashchange')) }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'performance'] })
    t = team()
    document.body.innerHTML = body
    // Node 26 has a localStorage of its own that hides the simulated browser's.
    const saved = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v), removeItem: (k: string) => saved.delete(k),
    })
    history.replaceState(null, '', '/')
    vi.stubGlobal('fetch', (path: string, init: RequestInit) => t.app.request(path, { ...init, signal: null }))
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
  })
  afterEach(() => { stop(); stop = () => {}; vi.useRealTimers(); vi.unstubAllGlobals() })

  const open = async (who: keyof typeof t.tokens, hash = '') => {
    localStorage.setItem('mesh.session', await t.signIn(t.tokens[who]))
    history.replaceState(null, '', `/${hash}`)
    stop = start()
    await see('#me', `You are ${who}`)
  }
  const say = (from: keyof typeof t.tokens, to: string, content: string) => t.call(t.tokens[from], 'POST', '/v1/messages', { to, kind: 'chat', content })
  const ask = (from: 'alice' | 'carol', to: string, meta: object = {}) => t.call(t.tokens[from], 'POST', '/v1/messages', {
    to, kind: 'permission_request', content: 'Clean up',
    meta: { request_id: 'abcde', tool_name: 'Bash', input_preview: 'rm -rf dist', expires_at: new Date(Date.now() + 60_000).toISOString(), ...meta },
  })

  it('signs in with a one-time link and takes the code out of the address', async () => {
    const { body: { code } } = await t.call(t.tokens.bob, 'POST', '/v1/web/login')
    history.replaceState(null, '', `/#login=${code}`)
    stop = start()
    await see('#me', 'You are bob')
    expect(location.href).not.toContain(code)
  })
  it('says how to sign in, and why a link failed', async () => {
    history.replaceState(null, '', '/#login=used')
    stop = start()
    await see('#signin-reason', 'already used')
    expect($('#signin')!.hidden).toBe(false)
    expect(text('#signin')).toContain('mesh dashboard')
  })
  it('an old link does not end a session that works', async () => {
    await open('bob')
    history.replaceState(null, '', '/#login=used')
    window.dispatchEvent(new Event('hashchange'))
    await see('#me', 'You are bob')
    expect($('#app')!.hidden).toBe(false)
  })
  it('returns to sign-in when the device is revoked', async () => {
    await open('bob')
    await t.call(t.tokens.alice, 'DELETE', '/v1/admin/tokens/tk_bob')
    await see('#signin-reason', 'session has ended')
    expect(localStorage.getItem('mesh.session')).toBeNull()
  })
  it('signing out ends the session on the relay', async () => {
    await open('bob')
    button('Sign out').click()
    await see('#signin-reason', 'signed out')
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM web_session').get()).toEqual({ n: 0 })
  })

  it('shows messages as text, never as markup', async () => {
    await say('alice', 'bob', '<img src=x onerror=alert(1)>')
    await open('bob', '#/chat/alice')
    expect(text('.message .body')).toBe('<img src=x onerror=alert(1)>')
    expect($('.message img')).toBeNull()
  })
  it('sends a message and says when it is still waiting', async () => {
    await open('bob', '#/chat/alice')
    $<HTMLTextAreaElement>('#compose')!.value = '  hello alice\n'
    button('Send').click()
    await see('.message .body', 'hello alice')
    expect(text('.message .delivery')).toContain("Waiting for alice's Claude")
    expect($<HTMLTextAreaElement>('#compose')!.value).toBe('')
    t.db.prepare('UPDATE message SET delivered_at=sent_at').run()
    await see('.message .delivery', /^$/)
    expect(t.db.prepare('SELECT from_handle, content FROM message').all()).toEqual([{ from_handle: 'bob', content: 'hello alice' }])
  })
  it('keeps the text when sending fails, and never sends it twice', async () => {
    await open('bob', '#/chat/alice')
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      const res = await real(path, init)
      if (path === '/v1/messages') throw new TypeError('connection lost')
      return res
    })
    const box = $<HTMLTextAreaElement>('#compose')!
    box.value = 'once'
    button('Send').click()
    await see('.composer .error', "Can't reach the relay")
    expect(box.value).toBe('once')
    vi.stubGlobal('fetch', real)
    button('Send').click()
    await vi.waitFor(() => expect(box.value).toBe(''))
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM message').get()).toEqual({ n: 1 })
  })
  it('counts unread messages until the conversation is opened', async () => {
    await say('alice', 'bob', 'old')
    await open('bob')
    expect($('#conversations [href="#/chat/alice"] .count')).toBeNull()
    await say('alice', 'bob', 'new')
    await see('#conversations [href="#/chat/alice"] .count', '1')
    expect(document.title).toContain('(1)')
    expect(text('#announcer')).toContain('Message from alice')
    go('#/chat/alice')
    await vi.waitFor(() => expect($('#conversations [href="#/chat/alice"] .count')).toBeNull())
  })
  it('says when the relay is out of reach, then recovers', async () => {
    await open('bob')
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async () => { throw new TypeError('down') })
    await see('#notice', "Can't reach the relay")
    vi.stubGlobal('fetch', real)
    await vi.waitFor(() => { vi.advanceTimersByTime(500); expect($('#notice')!.hidden).toBe(true) })
  })

  it('allows a request from its card, and leaves the card in place', async () => {
    await ask('alice', 'bob')
    await ask('carol', 'bob')
    await open('bob', '#/approvals')
    const cards = () => [...document.querySelectorAll<HTMLElement>('.request')]
    expect(cards().map(c => c.querySelector('h2')!.textContent)).toEqual(["alice's Claude wants to use Bash", "carol's Claude wants to use Bash"])
    expect(text('#nav-approvals')).toContain('2 waiting')
    cards()[0]!.querySelector<HTMLButtonElement>('button.primary')!.click()
    await see('.request .outcome', 'Allowed by you')
    expect(cards()).toHaveLength(2)
    expect(t.db.prepare("SELECT to_handle, meta_json FROM message WHERE kind='permission_verdict'").all())
      .toEqual([{ to_handle: 'alice', meta_json: '{"request_id":"abcde","behavior":"allow"}' }])
    await see('#nav-approvals', '1 waiting')
  })
  it('tells you when someone else was faster', async () => {
    const { body: { id } } = await ask('alice', '@team')
    await open('bob', '#/approvals')
    vi.stubGlobal('fetch', ((real: typeof fetch) => async (path: string, init: RequestInit) => {
      if (path === '/v1/permission/respond') await t.call(t.tokens.carol, 'POST', path, { request_id: 'abcde', message_id: id, verdict: 'deny' })
      return real(path, init)
    })(globalThis.fetch))
    button('Allow').click()
    await see('.request .error', 'Someone else answered first')
    await see('.request .outcome', 'Denied by carol')
  })
  it('reveals characters that disguise a command', async () => {
    await ask('alice', 'bob', { input_preview: 'rm \u202egpj' })
    await open('bob', '#/approvals')
    expect(text('.request pre')).toBe('rm \\u{202e}gpj')
  })
  it('takes the buttons away when a request expires', async () => {
    await ask('alice', 'bob', { expires_at: new Date(Date.now() + 2000).toISOString() })
    await open('bob', '#/approvals')
    vi.advanceTimersByTime(2500)
    expect(text('.request .outcome')).toBe('Expired without an answer')
    expect($('.request .actions')!.hidden).toBe(true)
  })

  it('hides team management from everyone but admins', async () => {
    await open('bob', '#/team')
    expect($('#nav-team-item')!.hidden).toBe(true)
    expect($('.people')).toBeNull()
  })
  it('creates an invite with the command to run', async () => {
    await open('alice', '#/team')
    await see('.people', 'bob')
    $<HTMLInputElement>('#invite-handle')!.value = 'dave'
    button('Create invite').click()
    await see('.result pre', /mesh join 'http:\/\/localhost:3000\/join#MESH-[0-9A-Z-]+'$/)
    await see('.people', /dave.*Hasn't joined yet/)
  })
  it('explains a bad handle and a taken one', async () => {
    await open('alice', '#/team')
    const invite = async (handle: string, want: string) => {
      $<HTMLInputElement>('#invite-handle')!.value = handle
      $('.invite')!.dispatchEvent(new Event('submit', { cancelable: true }))
      await see('.page > .error', want)
    }
    await invite('Dave S', 'lowercase')
    await invite('bob', 'already on the team')
  })
  it('asks before removing someone, and offers to bring them back', async () => {
    await open('alice', '#/team')
    await see('.people', 'bob')
    button('Remove: bob').click()
    expect(text('#confirm-title')).toBe('Remove bob?')
    const dialog = $<HTMLDialogElement>('#confirm')!
    dialog.close('')
    await Promise.resolve()
    expect((await t.call(t.tokens.bob, 'GET', '/v1/peers')).status).toBe(200)
    button('Remove: bob').click()
    dialog.close('yes')
    await see('.people', /bob.*Removed/)
    expect((await t.call(t.tokens.bob, 'GET', '/v1/peers')).status).toBe(401)
    button('New invite: bob').click()
    await see('.result', 'Invite for bob')
  })
  it('does not offer to lock yourself out', async () => {
    await open('alice', '#/team')
    await see('.people', 'alice')
    expect(button('Remove: alice')).toBeUndefined()
    expect(text('.people li')).toContain('In use here')
  })

  it('an invite link shows the command that uses it', async () => {
    history.replaceState(null, '', '/join#MESH-AAAA-BBBB-CCCC')
    stop = start()
    await see('#join pre', "mesh join 'http://localhost:3000/join#MESH-AAAA-BBBB-CCCC'")
    expect($('#signin')!.hidden).toBe(true)
  })
  it('an invite link without its code says so', async () => {
    history.replaceState(null, '', '/join')
    stop = start()
    await vi.waitFor(() => expect($('#join-broken')!.hidden).toBe(false))
  })
})
