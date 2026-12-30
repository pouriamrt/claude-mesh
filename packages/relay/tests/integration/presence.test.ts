import { describe, it, expect, beforeEach } from 'vitest'
import { openDatabase, type Db } from '../../src/db/db.ts'
import { MessageStore } from '../../src/messages/store.ts'
import { Fanout } from '../../src/fanout.ts'
import { PresenceRegistry } from '../../src/presence/registry.ts'
import { buildApp } from '../../src/app.ts'
import { hashToken, generateRawToken } from '../../src/auth/hash.ts'

function seed(db: Db) {
  const now = new Date().toISOString()
  db.prepare("INSERT INTO team(id,name,retention_days,created_at) VALUES (?,?,?,?)").run('t1','acme',7,now)
  for (const h of ['alice','bob']) {
    db.prepare("INSERT INTO human(id,team_id,handle,display_name,created_at) VALUES (?,?,?,?,?)")
      .run(`h_${h}`, 't1', h, h, now)
  }
  const raw = generateRawToken()
  db.prepare("INSERT INTO token(id,human_id,token_hash,label,tier,created_at) VALUES (?,?,?,?,?,?)")
    .run('tk', 'h_alice', hashToken(raw), 'laptop', 'human', now)
  return raw
}

describe('presence + peers', () => {
  let db: Db
  let app: ReturnType<typeof buildApp>
  let token: string
  let fanout: Fanout
  beforeEach(() => {
    db = openDatabase(':memory:')
    token = seed(db)
    fanout = new Fanout()
    app = buildApp({
      db,
      store: new MessageStore(db),
      fanout,
      presence: new PresenceRegistry(),
      now: () => new Date(),
    })
  })

  const connect = (handle: string) => fanout.subscribe({ handle, team_id: 't1', token_id: 'tk', deliver: () => {}, close: () => {} })
  const postPresence = (body: object) => app.request('/v1/presence', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  const peers = async () =>
    await (await app.request('/v1/peers', { headers: { authorization: `Bearer ${token}` } })).json() as any[]

  it('shows a connected peer as online without set_summary', async () => {
    connect('bob')
    const bob = (await peers()).find(p => p.handle === 'bob')
    expect(bob).toMatchObject({ online: true, summary: '' })
  })

  it('shows a peer with a summary but no connection as offline', async () => {
    await postPresence({ summary: 'grinding auth' })
    const alice = (await peers()).find(p => p.handle === 'alice')
    expect(alice).toMatchObject({ online: false, summary: 'grinding auth' })
  })

  it('POST /v1/presence stores summary, GET /v1/peers reflects it', async () => {
    connect('alice')
    await app.request('/v1/presence', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ summary: 'grinding auth', branch: 'auth-refactor' })
    })
    const res = await app.request('/v1/peers', { headers: { authorization: `Bearer ${token}` } })
    expect(res.status).toBe(200)
    const list = await res.json() as any[]
    const alice = list.find(p => p.handle === 'alice')
    expect(alice.online).toBe(true)
    expect(alice.summary).toBe('grinding auth')
    expect(alice.sessions[0].branch).toBe('auth-refactor')
  })
})
