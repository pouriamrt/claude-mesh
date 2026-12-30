import { beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../../src/db/db.ts'
import { MessageStore } from '../../src/messages/store.ts'
import { Fanout } from '../../src/fanout.ts'
import { PresenceRegistry } from '../../src/presence/registry.ts'
import { buildApp } from '../../src/app.ts'
import { hashToken, generateRawToken } from '../../src/auth/hash.ts'

const LONG_AGO = '2020-01-01T00:00:00.000Z'

describe('revocation reaches open streams', () => {
  let db: Db
  let fanout: Fanout
  let app: ReturnType<typeof buildApp>
  let admin: string
  let bob: string
  beforeEach(() => {
    db = openDatabase(':memory:')
    const now = new Date().toISOString()
    db.prepare('INSERT INTO team(id,name,retention_days,created_at) VALUES (?,?,?,?)').run('t1', 'acme', 7, now)
    const add = (handle: string, tier: string): string => {
      const raw = generateRawToken()
      db.prepare('INSERT INTO human(id,team_id,handle,display_name,created_at) VALUES (?,?,?,?,?)').run(`h_${handle}`, 't1', handle, handle, now)
      db.prepare('INSERT INTO token(id,human_id,token_hash,label,tier,created_at) VALUES (?,?,?,?,?,?)').run(`tk_${handle}`, `h_${handle}`, hashToken(raw), 'x', tier, now)
      return raw
    }
    admin = add('alice', 'admin')
    bob = add('bob', 'human')
    fanout = new Fanout()
    app = buildApp({ db, store: new MessageStore(db), fanout, presence: new PresenceRegistry(), now: () => new Date() })
  })

  const call = (token: string, method: string, path: string, body?: unknown) => app.request(path, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const openStream = async (token: string, handle: string) => {
    const reader = (await call(token, 'GET', '/v1/stream')).body!.getReader()
    await expect.poll(() => fanout.isOnline('t1', handle)).toBe(true)
    return reader
  }

  it.each<[string, () => Promise<Response> | Response]>([
    ['reset', () => call(admin, 'POST', '/v1/admin/users', { handle: 'bob', display_name: 'bob', force: true })],
    ['disable', () => call(admin, 'DELETE', '/v1/admin/users/bob')],
    ['delete', () => call(admin, 'DELETE', '/v1/admin/users/bob?hard=true')],
    ['token revoke', () => call(admin, 'DELETE', '/v1/admin/tokens/tk_bob')],
    ['self revoke', () => call(bob, 'POST', '/v1/auth/revoke')],
    ['purge', () => {
      db.prepare('UPDATE human SET last_active_at=? WHERE id=?').run(LONG_AGO, 'h_bob')
      return call(admin, 'POST', '/v1/admin/purge-inactive', { days: 30 })
    }],
  ])('%s ends the stream before the next message', async (_name, revoke) => {
    const reader = await openStream(bob, 'bob')
    expect((await revoke()).status).toBe(200)
    expect(fanout.isOnline('t1', 'bob')).toBe(false)
    await call(admin, 'POST', '/v1/messages', { to: '@team', kind: 'chat', content: 'secret' })
    let seen = ''
    for (let r = await reader.read(); !r.done; r = await reader.read()) seen += new TextDecoder().decode(r.value)
    expect(seen).not.toContain('secret')
  })

  const undelivered = () => (db.prepare("SELECT COUNT(*) AS n FROM message WHERE to_handle='bob' AND delivered_at IS NULL").get() as { n: number }).n

  it.each<[string, (r: ReadableStreamDefaultReader<Uint8Array>) => unknown]>([
    ['revoked', () => call(admin, 'DELETE', '/v1/admin/users/bob')],
    ['disconnected', r => r.cancel()],
  ])('keeps the backlog of a device %s while receiving it', async (_name, stop) => {
    for (let i = 0; i < 30; i++) await call(admin, 'POST', '/v1/messages', { to: 'bob', kind: 'chat', content: `m${i}` })
    const reader = (await call(bob, 'GET', '/v1/stream')).body!.getReader()
    await reader.read()
    await stop(reader)
    let received = 1
    for (let r = await reader.read(); !r.done; r = await reader.read()) received++
    await new Promise(r => setTimeout(r, 20))
    expect(received).toBeLessThan(5)
    expect(undelivered()).toBeGreaterThan(25)
    expect(fanout.isOnline('t1', 'bob')).toBe(false)
  })

  it.each<[string, () => string, string, unknown, string]>([
    ['an admin request', () => admin, '/v1/admin/users', { handle: 'mallory', display_name: 'm', tier: 'admin' }, "SELECT 1 FROM human WHERE handle='mallory'"],
    ['a message', () => bob, '/v1/messages', { to: 'alice', kind: 'chat', content: 'late' }, 'SELECT 1 FROM message'],
  ])('refuses %s whose body arrives after the token was revoked', async (_name, token, path, body, trace) => {
    let send!: () => void
    const held = new ReadableStream<Uint8Array>({
      start(c) { send = () => { c.enqueue(new TextEncoder().encode(JSON.stringify(body))); c.close() } },
    })
    const pending = app.request(path, {
      method: 'POST', body: held, duplex: 'half',
      headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json', 'content-length': String(JSON.stringify(body).length) },
    } as RequestInit)
    await new Promise(r => setTimeout(r, 20))
    db.prepare('UPDATE token SET revoked_at=?').run(new Date().toISOString())
    send()
    expect((await pending).status).toBe(401)
    expect(db.prepare(trace).get()).toBeUndefined()
  })

  it('leaves other people connected', async () => {
    const reader = await openStream(admin, 'alice')
    await call(admin, 'DELETE', '/v1/admin/users/bob')
    expect(fanout.isOnline('t1', 'alice')).toBe(true)
    await reader.cancel()
  })
})
