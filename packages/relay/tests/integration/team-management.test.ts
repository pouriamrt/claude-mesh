import { beforeEach, describe, expect, it } from 'vitest'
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
  const addDevice = (handle: string) => admin('POST', '/users', { handle, display_name: 'ignored', add_device: true })

  it('add_device pairs another device and keeps the first one', async () => {
    const r = await addDevice('bob')
    expect(r).toMatchObject({ status: 200, body: { handle: 'bob', reset: false, pair_code: expect.stringMatching(/^MESH-/) } })
    const paired = await t.call(null, 'POST', '/v1/auth/pair', { pair_code: r.body.pair_code, device_label: 'desktop' })
    expect(paired.body.human).toEqual({ handle: 'bob', display_name: 'bob' })
    for (const token of [t.tokens.bob, paired.body.token]) expect((await t.call(token, 'GET', '/v1/peers')).status).toBe(200)
  })
  it('add_device needs someone who is there', async () => {
    expect(await addDevice('dave')).toEqual({ status: 404, body: { error: 'not_found' } })
    await admin('DELETE', '/users/bob')
    expect((await addDevice('bob')).status).toBe(404)
  })
  it.each(['/users/alice', '/users/alice?hard=true', '/tokens/tk_alice'])('refuses to lock yourself out with DELETE %s', async path => {
    expect((await admin('DELETE', path)).status).toBe(409)
    expect((await admin('GET', '/tokens')).status).toBe(200)
  })
})
