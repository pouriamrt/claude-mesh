import { beforeEach, describe, expect, it } from 'vitest'
import { MessageStore } from '../../src/messages/store.ts'
import { team } from './team.ts'

describe('answering one particular request', () => {
  let t: ReturnType<typeof team>
  beforeEach(() => { t = team() })
  const ask = async (from: 'alice' | 'carol', to = 'bob') => (await t.call(t.tokens[from], 'POST', '/v1/messages', {
    to, kind: 'permission_request', content: 'x', meta: { request_id: 'abcde', expires_at: new Date(Date.now() + 60_000).toISOString() },
  })).body.id as string
  const answer = (who: 'bob' | 'carol', body: object) => t.call(t.tokens[who], 'POST', '/v1/permission/respond', { request_id: 'abcde', verdict: 'allow', ...body })

  it('message_id picks between requests that share a request_id', async () => {
    const first = await ask('alice')
    await ask('carol')
    expect((await answer('bob', { message_id: first })).status).toBe(200)
    expect(t.db.prepare("SELECT to_handle, in_reply_to FROM message WHERE kind='permission_verdict'").all())
      .toEqual([{ to_handle: 'alice', in_reply_to: first }])
  })
  it('message_id cannot reach a request sent to someone else', async () => {
    const id = await ask('alice', 'bob')
    expect((await answer('carol', { message_id: id })).status).toBe(404)
  })
  it('one answer settles a request that was sent to several people', async () => {
    const meta = { request_id: 'abcde', expires_at: new Date(Date.now() + 60_000).toISOString() }
    const ids: Record<string, string> = {}
    for (const to of ['alice', 'carol']) ids[to] = (await t.call(t.tokens.bob, 'POST', '/v1/messages', { to, kind: 'permission_request', content: 'x', meta })).body.id
    await t.call(t.tokens.alice, 'POST', '/v1/permission/respond', { request_id: 'abcde', message_id: ids.alice, verdict: 'deny' })
    expect((await t.call(t.tokens.carol, 'GET', '/v1/web/state')).body.requests[0].answer).toMatchObject({ by: 'alice', behavior: 'deny' })
    expect(await answer('carol', { message_id: ids.carol })).toEqual({ status: 409, body: { error: 'already_answered', by: 'alice' } })
  })
  it('an answer given before the last copy was sent still counts', async () => {
    const meta = { request_id: 'abcde', expires_at: new Date(Date.now() + 60_000).toISOString() }
    const send = (to: string) => t.call(t.tokens.bob, 'POST', '/v1/messages', { to, kind: 'permission_request', content: 'x', meta })
    await send('alice')
    await t.call(t.tokens.alice, 'POST', '/v1/permission/respond', { request_id: 'abcde', verdict: 'deny' })
    await new Promise(r => setTimeout(r, 2))
    await send('carol')
    expect(await answer('carol', {})).toEqual({ status: 409, body: { error: 'already_answered', by: 'alice' } })
  })
  it('the first answer also wins when the second comes from a Claude', async () => {
    const id = (await t.call(t.tokens.bob, 'POST', '/v1/messages', { to: '@team', kind: 'permission_request', content: 'x', meta: { request_id: 'abcde' } })).body.id
    await t.call(t.tokens.alice, 'POST', '/v1/permission/respond', { request_id: 'abcde', verdict: 'deny' })
    const late = await t.call(t.tokens.carol, 'POST', '/v1/messages', {
      to: 'bob', kind: 'permission_verdict', content: '', in_reply_to: id, meta: { request_id: 'abcde', behavior: 'allow' },
    })
    expect(late.status).toBe(400)
    expect(JSON.stringify(late.body)).toContain('already answered by alice')
  })
  it('tells the second person that it was already answered', async () => {
    const id = await ask('alice', '@team')
    expect((await answer('carol', { verdict: 'deny' })).status).toBe(200)
    expect(await answer('bob', { message_id: id })).toEqual({ status: 409, body: { error: 'already_answered', by: 'carol' } })
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM message WHERE kind='permission_verdict'").get()).toEqual({ n: 1 })
  })
})

describe('managing people', () => {
  let t: ReturnType<typeof team>
  beforeEach(() => { t = team() })
  const admin = (method: string, path: string, body?: unknown) => t.call(t.tokens.alice, method, `/v1/admin${path}`, body)

  it('anyone can add a device of their own, and only their own', async () => {
    const r = await t.call(t.tokens.bob, 'POST', '/v1/auth/device-code')
    expect(r).toMatchObject({ status: 200, body: { handle: 'bob', pair_code: expect.stringMatching(/^MESH-/) } })
    const paired = await t.call(null, 'POST', '/v1/auth/pair', { pair_code: r.body.pair_code, device_label: 'desktop' })
    expect(paired.body.human.handle).toBe('bob')
    for (const token of [t.tokens.bob, paired.body.token]) expect((await t.call(token, 'GET', '/v1/peers')).status).toBe(200)
    expect((await t.call(null, 'POST', '/v1/auth/device-code')).status).toBe(401)
  })
  it('a device added by an admin has no admin rights', async () => {
    const { body } = await t.call(t.tokens.alice, 'POST', '/v1/auth/device-code')
    const paired = await t.call(null, 'POST', '/v1/auth/pair', { pair_code: body.pair_code, device_label: 'desktop' })
    expect((await t.call(paired.body.token, 'GET', '/v1/admin/tokens')).status).toBe(401)
  })
  it('an admin cannot quietly add themselves to someone', async () => {
    expect((await admin('POST', '/users', { handle: 'bob', display_name: 'bob', add_device: true })).status).toBe(409)
  })
  const say = (content: string) => t.call(t.tokens.carol, 'POST', '/v1/messages', { to: 'bob', kind: 'chat', content })
  const readable = () => {
    const store = new MessageStore(t.db)
    return [...store.fetchSince('t1', 'bob', 'msg_00000000000000000000000000'), ...store.fetchPendingFor('t1', 'bob')].map(m => m.content)
  }
  it.each(['reset', 'delete and create'])('whoever pairs after a %s gets none of the earlier messages', async how => {
    await say('delivered')
    t.db.prepare('UPDATE message SET delivered_at=sent_at').run()
    await say('still waiting')
    await new Promise(r => setTimeout(r, 2))
    if (how !== 'reset') await admin('DELETE', '/users/bob?hard=true')
    const { body } = await admin('POST', '/users', { handle: 'bob', display_name: 'bob', force: how === 'reset' })
    const { body: { token } } = await t.call(null, 'POST', '/v1/auth/pair', { pair_code: body.pair_code, device_label: 'new' })
    expect((await t.call(token, 'GET', '/v1/web/state')).body.messages).toEqual([])
    expect(readable()).toEqual([])
    await say('new')
    expect(readable()).toContain('new')
  })
  it('a new invite for someone who never joined keeps what is waiting for them', async () => {
    t.db.prepare("DELETE FROM token WHERE id='tk_bob'").run()
    await say('welcome')
    await new Promise(r => setTimeout(r, 2))
    await admin('POST', '/users', { handle: 'bob', display_name: 'bob', force: true })
    expect(readable()).toContain('welcome')
  })
  it.each(['admin', 'self'])('disconnecting a device (%s) also cancels the invites it made', async who => {
    const { body: { pair_code } } = await t.call(t.tokens.bob, 'POST', '/v1/auth/device-code')
    if (who === 'admin') await admin('DELETE', '/tokens/tk_bob')
    else await t.call(t.tokens.bob, 'POST', '/v1/auth/revoke')
    expect((await t.call(null, 'POST', '/v1/auth/pair', { pair_code, device_label: 'thief' })).status).toBe(400)
  })
  it('someone new is on the roster at once', async () => {
    const handles = async () => (await t.call(t.tokens.bob, 'GET', '/v1/peers')).body.map((p: { handle: string }) => p.handle)
    expect(await handles()).not.toContain('dave')
    await admin('POST', '/users', { handle: 'dave', display_name: 'dave' })
    expect(await handles()).toContain('dave')
  })
  it('lists everyone, removed people included', async () => {
    await admin('POST', '/users', { handle: 'dave', display_name: 'dave' })
    await admin('DELETE', '/users/dave')
    expect((await admin('GET', '/users')).body).toEqual([
      { handle: 'alice', removed: false }, { handle: 'bob', removed: false }, { handle: 'carol', removed: false }, { handle: 'dave', removed: true },
    ])
    expect((await t.call(t.tokens.bob, 'GET', '/v1/admin/users')).status).toBe(401)
  })
  it.each(['/users/alice', '/users/alice?hard=true', '/tokens/tk_alice'])('refuses to lock yourself out with DELETE %s', async path => {
    expect((await admin('DELETE', path)).status).toBe(409)
    expect((await admin('GET', '/tokens')).status).toBe(200)
  })
})
