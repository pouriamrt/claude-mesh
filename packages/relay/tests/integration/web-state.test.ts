import { beforeEach, describe, expect, it } from 'vitest'
import { team } from './team.ts'

describe('dashboard state', () => {
  let t: ReturnType<typeof team>
  beforeEach(() => { t = team() })

  type Who = keyof ReturnType<typeof team>['tokens']
  const say = async (from: Who, to: string, content: string): Promise<string> =>
    (await t.call(t.tokens[from], 'POST', '/v1/messages', { to, kind: 'chat', content })).body.id
  const ask = async (from: Who, to: string, meta: Record<string, string> = {}): Promise<string> =>
    (await t.call(t.tokens[from], 'POST', '/v1/messages', {
      to, kind: 'permission_request', content: 'Delete the build output',
      meta: { request_id: 'abcde', tool_name: 'Bash', input_preview: 'rm -rf dist', expires_at: new Date(Date.now() + 60_000).toISOString(), ...meta },
    })).body.id
  const state = async (who: Who, since = '') =>
    (await t.call(t.tokens[who], 'GET', `/v1/web/state${since && `?since=${since}`}`)).body
  const texts = (s: { messages: Array<{ content: string }> }) => s.messages.map(m => m.content)

  it('says who you are and who is on the team', async () => {
    const s = await state('bob')
    expect(s.me).toEqual({ handle: 'bob', display_name: 'bob', admin: false })
    expect(s.team).toEqual({ name: 'acme' })
    expect(s.peers.map((p: { handle: string }) => p.handle)).toEqual(['alice', 'bob', 'carol'])
    expect((await state('alice')).me.admin).toBe(true)
  })

  it('shows your messages and the team\'s, and nobody else\'s, admin or not', async () => {
    await say('bob', 'carol', 'private')
    await say('bob', 'alice', 'to alice')
    await say('alice', 'bob', 'from alice')
    await say('carol', '@team', 'to all')
    expect(texts(await state('alice'))).toEqual(['to alice', 'from alice', 'to all'])
    expect(texts(await state('carol'))).toEqual(['private', 'to all'])
  })

  it('neither takes messages from Claude nor looks online', async () => {
    const id = await say('alice', 'bob', 'hi')
    const s = await state('bob')
    expect(texts(s)).toEqual(['hi'])
    expect(s.peers.find((p: { handle: string }) => p.handle === 'bob').online).toBe(false)
    expect(t.db.prepare('SELECT delivered_at FROM message WHERE id=?').get(id)).toEqual({ delivered_at: null })
    expect((await state('alice')).waiting).toEqual([id])
  })

  it('returns only what is new after a cursor', async () => {
    const first = await say('alice', 'bob', 'one')
    await say('alice', 'bob', 'two')
    expect(texts(await state('bob', first))).toEqual(['two'])
    expect((await t.call(t.tokens.bob, 'GET', '/v1/web/state?since=nope')).status).toBe(400)
  })

  it('starts with the last 50 of each conversation, then pages back', async () => {
    await say('carol', 'bob', 'quiet')
    for (let i = 0; i < 60; i++) await say('alice', 'bob', `m${i}`)
    const s = await state('bob')
    expect(texts(s)).toHaveLength(51)
    expect(texts(s)[0]).toBe('quiet')
    expect(texts(s)[1]).toBe('m10')
    const older = await t.call(t.tokens.bob, 'GET', `/v1/web/messages?with=alice&before=${s.messages[1].id}`)
    expect(texts(older.body)).toEqual(Array.from({ length: 10 }, (_, i) => `m${i}`))
    const others = await t.call(t.tokens.carol, 'GET', `/v1/web/messages?with=alice&before=${s.messages[1].id}`)
    expect(others.body.messages).toEqual([])
    expect((await t.call(t.tokens.bob, 'GET', '/v1/web/messages?with=alice')).status).toBe(400)
  })

  it('hides what an earlier owner of the handle was sent', async () => {
    const old = await say('alice', 'bob', 'for the old bob')
    t.db.prepare("UPDATE message SET sent_at='2020-01-01T00:00:00.000Z'").run()
    expect(texts(await state('bob'))).toEqual([])
    const next = await say('alice', 'bob', 'for the new bob')
    expect((await t.call(t.tokens.bob, 'GET', `/v1/web/messages?with=alice&before=${next}`)).body.messages).toEqual([])
    expect(old).toBeTruthy()
  })

  it('lists permission requests you can answer, with who answered', async () => {
    const mine = await ask('alice', 'bob')
    await ask('alice', '@team', { request_id: 'fghjk' })
    await ask('bob', '@team', { request_id: 'mnpqr' })
    const open = (await state('bob')).requests
    expect(open).toHaveLength(2)
    expect(open.find((r: { id: string }) => r.id === mine)).toMatchObject({
      from: 'alice', to: 'bob', tool: 'Bash', input: 'rm -rf dist', description: 'Delete the build output', answer: null,
    })
    expect(open[0].seconds_left).toBeGreaterThan(50)
    expect((await state('carol')).requests).toHaveLength(2)

    await t.call(t.tokens.carol, 'POST', '/v1/permission/respond', { request_id: 'fghjk', verdict: 'deny' })
    const answered = (await state('bob')).requests.find((r: { request_id: string }) => r.request_id === 'fghjk')
    expect(answered.answer).toMatchObject({ by: 'carol', behavior: 'deny' })
  })

  it('counts down to zero, and copes with a missing or broken expiry', async () => {
    await ask('alice', 'bob', { expires_at: new Date(Date.now() - 1000).toISOString() })
    await ask('alice', 'bob', { expires_at: 'soon' })
    expect((await state('bob')).requests.map((r: { seconds_left: number | null }) => r.seconds_left).sort()).toEqual([0, null])
  })

  it('does not let a dashboard session read the stream meant for Claude', async () => {
    const session = await t.signIn(t.tokens.bob)
    expect(await t.call(session, 'GET', '/v1/stream')).toEqual({ status: 403, body: { error: 'device_token_required' } })
  })
  it('stays small however much a teammate sends', async () => {
    const junk = '\u0001'.repeat(60_000)
    for (let i = 0; i < 50; i++) {
      t.db.prepare(`INSERT INTO message(id,v,team_id,from_handle,to_handle,kind,content,meta_json,sent_at) VALUES (?,1,'t1','carol','@team','permission_request',?,?,?)`)
        .run(`msg_${String(i).padStart(26, '0')}`, junk, JSON.stringify({ request_id: 'abcde', tool_name: junk, input_preview: junk }), new Date().toISOString())
    }
    const { requests } = await state('bob')
    expect(requests).toHaveLength(50)
    expect(JSON.stringify(requests).length).toBeLessThan(2_000_000)
    expect(requests[0].input).toMatch(/ … \[cut off here\]$/)
  })
  it('looks things up by index, not by reading every message', () => {
    const plan = (sql: string) => (t.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map(r => r.detail).join('\n')
    expect(plan("SELECT id FROM message WHERE team_id='t' AND from_handle='a' AND kind='chat' AND to_handle<>'@team' AND delivered_at IS NULL")).toContain('idx_message_undelivered')
    expect(plan("SELECT id FROM message WHERE team_id='t' AND kind='permission_request' AND sent_at>='x'")).toContain('idx_message_kind')
  })
})
