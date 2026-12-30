import { beforeEach, describe, expect, it } from 'vitest'
import { team } from './team.ts'

const MINUTE = 60_000

describe('signing in to the dashboard', () => {
  let clock: number
  let t: ReturnType<typeof team>
  beforeEach(() => { clock = Date.now(); t = team(() => new Date(clock)) })

  it('swaps a login code for a session that acts as that person', async () => {
    const session = await t.signIn(t.tokens.bob)
    expect(session).not.toBe(t.tokens.bob)
    expect((await t.call(session, 'GET', '/v1/peers')).status).toBe(200)
    expect((await t.call(session, 'GET', '/v1/admin/tokens')).status).toBe(401)
    const sent = await t.call(session, 'POST', '/v1/messages', { to: 'carol', kind: 'chat', content: 'hi' })
    expect(sent.body.from).toBe('bob')
  })

  it('gives an admin token an admin session', async () => {
    expect((await t.call(await t.signIn(t.tokens.alice), 'GET', '/v1/admin/tokens')).status).toBe(200)
  })

  it('accepts a login code once', async () => {
    const { body: { code } } = await t.call(t.tokens.bob, 'POST', '/v1/web/login')
    expect((await t.call(null, 'POST', '/v1/web/session', { code })).status).toBe(200)
    expect(await t.call(null, 'POST', '/v1/web/session', { code })).toEqual({ status: 400, body: { error: 'invalid_code' } })
  })

  it('refuses a login code after two minutes', async () => {
    const { body: { code } } = await t.call(t.tokens.bob, 'POST', '/v1/web/login')
    clock += 2 * MINUTE + 1
    expect((await t.call(null, 'POST', '/v1/web/session', { code })).status).toBe(400)
  })

  it('does not accept a login code as a session', async () => {
    const { body: { code } } = await t.call(t.tokens.bob, 'POST', '/v1/web/login')
    expect((await t.call(code, 'GET', '/v1/peers')).status).toBe(401)
  })

  it('ends a session after 24 hours', async () => {
    const session = await t.signIn(t.tokens.bob)
    t.db.prepare('UPDATE web_session SET expires_at=?').run(new Date(Date.now() - 1).toISOString())
    expect((await t.call(session, 'GET', '/v1/peers')).status).toBe(401)
  })

  it('does not let a session start another one', async () => {
    const session = await t.signIn(t.tokens.bob)
    expect(await t.call(session, 'POST', '/v1/web/login')).toEqual({ status: 403, body: { error: 'device_token_required' } })
  })

  it('signing out ends the session and leaves the device paired', async () => {
    const session = await t.signIn(t.tokens.bob)
    expect((await t.call(session, 'DELETE', '/v1/web/session')).status).toBe(200)
    expect((await t.call(session, 'GET', '/v1/peers')).status).toBe(401)
    expect((await t.call(t.tokens.bob, 'GET', '/v1/peers')).status).toBe(200)
  })

  it.each([
    ['revoking the device', 'DELETE', '/v1/admin/tokens/tk_bob'],
    ['disabling the person', 'DELETE', '/v1/admin/users/bob'],
    ['deleting the person', 'DELETE', '/v1/admin/users/bob?hard=true'],
  ])('%s ends its sessions and unused codes', async (_name, method, path) => {
    const session = await t.signIn(t.tokens.bob)
    const { body: { code } } = await t.call(t.tokens.bob, 'POST', '/v1/web/login')
    expect((await t.call(t.tokens.alice, method, path)).status).toBe(200)
    expect((await t.call(session, 'GET', '/v1/peers')).status).toBe(401)
    expect((await t.call(null, 'POST', '/v1/web/session', { code })).status).toBe(400)
  })

  it('stores neither the code nor the session', async () => {
    const { body: { code } } = await t.call(t.tokens.bob, 'POST', '/v1/web/login')
    const session = await t.signIn(t.tokens.bob)
    const stored = JSON.stringify(t.db.prepare("SELECT hex(secret_hash) AS h, token_id, kind FROM web_session").all())
    expect(stored).not.toContain(code)
    expect(stored).not.toContain(session)
    expect(stored).not.toContain(Buffer.from(session).toString('hex').toUpperCase())
  })

  it('limits guesses', async () => {
    for (let i = 0; i < 20; i++) await t.call(null, 'POST', '/v1/web/session', { code: 'x' })
    expect((await t.call(null, 'POST', '/v1/web/session', { code: 'x' })).status).toBe(429)
  })

  it('clears out expired rows', async () => {
    await t.signIn(t.tokens.bob)
    clock += 25 * 60 * MINUTE
    await t.call(t.tokens.bob, 'POST', '/v1/web/login')
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM web_session').get()).toEqual({ n: 1 })
  })
  it('cannot outlive itself or end the device it came from', async () => {
    const t = team()
    const session = await t.signIn(t.tokens.alice)
    const refused = { status: 403, body: { error: 'device_token_required' } }
    expect(await t.call(session, 'POST', '/v1/auth/revoke')).toEqual(refused)
    expect(await t.call(session, 'POST', '/v1/auth/device-code')).toEqual(refused)
    expect(await t.call(session, 'POST', '/v1/admin/users', { handle: 'dave', display_name: 'd', tier: 'admin' })).toEqual(refused)
    expect(await t.call(session, 'POST', '/v1/admin/users', { handle: 'alice', display_name: 'a', force: true })).toEqual(refused)
    expect((await t.call(session, 'POST', '/v1/admin/users', { handle: 'dave', display_name: 'd' })).status).toBe(201)
    expect((await t.call(t.tokens.alice, 'GET', '/v1/admin/tokens')).status).toBe(200)
  })
  it('login says who it is for', async () => {
    const t = team()
    expect((await t.call(t.tokens.bob, 'POST', '/v1/web/login')).body.handle).toBe('bob')
  })
})
